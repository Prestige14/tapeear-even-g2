import { ExecutionReceipt, HudSnapshot, OrderProposal } from '@tapeear/shared';
import { TapeEarApiClient } from '../api/client';
import {
  BrowserMicCapture,
  computeRmsInt16,
  concatUint8Arrays,
  encodePcm16LeToWavBlob,
} from '../audio/wavEncoder';
import { EvenG2BridgeAdapter, HardwareGesture } from '../sdk/evenBridge';

export type HudScreen =
  | 'PAIRING'
  | 'RADAR'
  | 'POSITIONS'
  | 'SILENT_MENU'
  | 'CATALYST_ALERT'
  | 'COUNTDOWN_GUARD'
  | 'RECEIPT';

interface SilentPreset {
  label: string;
  run: () => Promise<void>;
}

const MAX_LINE_LEN = 46;

function fitLine(text: string, max = MAX_LINE_LEN): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 3)}...`;
}

function wrapToTwoLines(text: string, max = MAX_LINE_LEN): [string, string] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return [clean, ''];
  const cut = clean.lastIndexOf(' ', max);
  const idx = cut > 12 ? cut : max;
  const line1 = clean.slice(0, idx).trim();
  const line2 = fitLine(clean.slice(idx).trim(), max);
  return [line1, line2];
}

function fmtUsd(val: number): string {
  if (val >= 1000) return `$${Math.round(val).toLocaleString('en-US')}`;
  return `$${val.toFixed(2)}`;
}

export class HudController {
  private bridge: EvenG2BridgeAdapter;
  private api: TapeEarApiClient;
  private browserMic = new BrowserMicCapture();

  private snapshot: HudSnapshot | null = null;
  private screen: HudScreen = 'PAIRING';
  private menuIndex = 0;
  private stockTickerIndex = 0;
  private lastCatalystId: string | null = null;
  private lastReceipt: ExecutionReceipt | null = null;
  private activeCountdownProposal: OrderProposal | null = null;
  private countdownRemainingMs = 0;
  private countdownTimer: number | null = null;

  private pttRecording = false;
  private pttChunks: Uint8Array[] = [];

  private radarChunks: Uint8Array[] = [];
  private radarSpeechMs = 0;
  private radarSilenceMs = 0;
  private radarUploadBusy = false;

  private transientStatus = '';
  private transientTimer: number | null = null;
  private stateListeners = new Set<() => void>();

  constructor(bridge: EvenG2BridgeAdapter, api: TapeEarApiClient) {
    this.bridge = bridge;
    this.api = api;

    this.bridge.onGesture((g) => {
      void this.handleGesture(g);
    });
    this.bridge.onAudioPcm((pcm) => {
      this.handlePcmChunk(pcm);
    });
  }

  public onStateChange(cb: () => void): () => void {
    this.stateListeners.add(cb);
    return () => this.stateListeners.delete(cb);
  }

  private emitStateChange(): void {
    for (const cb of this.stateListeners) cb();
  }

  public getScreen(): HudScreen {
    return this.screen;
  }

  public isPttRecording(): boolean {
    return this.pttRecording;
  }

  public isBrowserMicActive(): boolean {
    return this.browserMic.isRunning();
  }

  public getSnapshot(): HudSnapshot | null {
    return this.snapshot;
  }

  public setSnapshot(snap: HudSnapshot): void {
    const wasPaired = this.snapshot?.paired ?? false;
    this.snapshot = snap;

    if (!snap.paired) {
      this.screen = 'PAIRING';
    } else if (this.screen === 'PAIRING' || !wasPaired) {
      this.screen = 'RADAR';
    }

    if (
      snap.activeCatalyst &&
      snap.activeCatalyst.id !== this.lastCatalystId &&
      this.screen !== 'COUNTDOWN_GUARD'
    ) {
      this.lastCatalystId = snap.activeCatalyst.id;
      this.screen = 'CATALYST_ALERT';
    }

    this.render();
    this.emitStateChange();
  }

  private setTransientStatus(msg: string, ms = 2500): void {
    this.transientStatus = msg;
    if (this.transientTimer !== null) window.clearTimeout(this.transientTimer);
    this.transientTimer = window.setTimeout(() => {
      this.transientStatus = '';
      this.render();
      this.emitStateChange();
    }, ms);
    this.render();
    this.emitStateChange();
  }

  public async toggleBrowserMic(): Promise<boolean> {
    if (this.browserMic.isRunning()) {
      this.browserMic.stop();
      this.emitStateChange();
      return false;
    }
    await this.browserMic.start((pcm) => this.handlePcmChunk(pcm));
    this.setTransientStatus('LIVE MIC RADAR ON (16kHz)', 2200);
    this.emitStateChange();
    return true;
  }

  public async startPtt(): Promise<void> {
    if (this.pttRecording) return;
    this.pttRecording = true;
    this.pttChunks = [];
    await this.bridge.setMicEnabled(true);
    this.render();
    this.emitStateChange();
  }

  public async stopPtt(): Promise<void> {
    if (!this.pttRecording) return;
    this.pttRecording = false;
    if (!this.snapshot?.radarActive) {
      await this.bridge.setMicEnabled(false);
    }

    const chunks = this.pttChunks;
    this.pttChunks = [];
    this.render();
    this.emitStateChange();

    if (chunks.length === 0) {
      this.setTransientStatus('PTT released (no audio)', 1800);
      return;
    }

    const merged = concatUint8Arrays(chunks);
    const wav = encodePcm16LeToWavBlob(merged, 16000);
    try {
      this.setTransientStatus('Transcribing voice...', 3000);
      const res = await this.api.uploadWavChunk(wav, 'command');
      if (res.proposal) {
        this.beginCountdown(res.proposal);
      } else if (res.summary) {
        this.setTransientStatus(res.summary, 2800);
      }
    } catch (err) {
      this.setTransientStatus(err instanceof Error ? err.message : 'Voice failed', 2500);
    }
  }

  private handlePcmChunk(pcm: Uint8Array): void {
    if (this.pttRecording) {
      this.pttChunks.push(pcm);
      return;
    }

    if (!this.snapshot?.radarActive || this.radarUploadBusy) return;

    const rms = computeRmsInt16(pcm);
    const durationMs = Math.max(50, Math.round((pcm.byteLength / 2 / 16000) * 1000));

    if (rms >= 320) {
      this.radarChunks.push(pcm);
      this.radarSpeechMs += durationMs;
      this.radarSilenceMs = 0;
    } else if (this.radarChunks.length > 0) {
      this.radarChunks.push(pcm);
      this.radarSilenceMs += durationMs;
    }

    const shouldFlush =
      (this.radarSpeechMs >= 1100 && this.radarSilenceMs >= 700) ||
      this.radarSpeechMs >= 4500;

    if (shouldFlush) {
      const toSend = concatUint8Arrays(this.radarChunks);
      this.radarChunks = [];
      this.radarSpeechMs = 0;
      this.radarSilenceMs = 0;
      void this.flushRadarAudio(toSend);
    }
  }

  private async flushRadarAudio(pcm: Uint8Array): Promise<void> {
    this.radarUploadBusy = true;
    try {
      const wav = encodePcm16LeToWavBlob(pcm, 16000);
      await this.api.uploadWavChunk(wav, 'radar');
    } catch {
      // ignore transient radar chunk error
    } finally {
      this.radarUploadBusy = false;
    }
  }

  public beginCountdown(proposal: OrderProposal): void {
    if (!proposal.riskCheck.allowed) {
      this.setTransientStatus(proposal.riskCheck.reason, 3200);
      return;
    }

    this.cancelCountdownTimer();
    this.activeCountdownProposal = proposal;
    this.countdownRemainingMs = 3000;
    this.screen = 'COUNTDOWN_GUARD';
    this.render();
    this.emitStateChange();

    this.countdownTimer = window.setInterval(() => {
      this.countdownRemainingMs -= 250;
      if (this.countdownRemainingMs <= 0) {
        this.cancelCountdownTimer();
        void this.commitCountdownExecution();
      } else {
        this.render();
        this.emitStateChange();
      }
    }, 250);
  }

  private cancelCountdownTimer(): void {
    if (this.countdownTimer !== null) {
      window.clearInterval(this.countdownTimer);
      this.countdownTimer = null;
    }
  }

  private async commitCountdownExecution(): Promise<void> {
    const proposal = this.activeCountdownProposal;
    this.activeCountdownProposal = null;
    if (!proposal) return;

    try {
      const res = await this.api.executeOrder(proposal.id);
      this.lastReceipt = res.receipt;
      this.screen = 'RECEIPT';
    } catch (err) {
      this.setTransientStatus(err instanceof Error ? err.message : 'Execution failed', 3000);
      this.screen = 'RADAR';
    }
    this.render();
    this.emitStateChange();
  }

  private async abortCountdown(): Promise<void> {
    this.cancelCountdownTimer();
    const proposal = this.activeCountdownProposal;
    this.activeCountdownProposal = null;
    try {
      const res = await this.api.abortOrder(proposal?.id);
      if (res.receipt) {
        this.lastReceipt = res.receipt;
        this.screen = 'RECEIPT';
      } else {
        this.screen = 'RADAR';
      }
    } catch {
      this.screen = 'RADAR';
    }
    this.render();
    this.emitStateChange();
  }

  private getSilentPresets(): SilentPreset[] {
    const size = this.snapshot?.playbook.defaultOrderUsd ?? 500;
    return [
      {
        label: `BUY $${size} BTC (Testnet/Paper)`,
        run: async () => {
          const { proposal } = await this.api.createProposal({
            symbol: 'BTCUSDT',
            side: 'BUY',
            notionalUsd: size,
          });
          this.beginCountdown(proposal);
        },
      },
      {
        label: 'SELL 50% BTC Position',
        run: async () => {
          const { proposal } = await this.api.createProposal({
            symbol: 'BTCUSDT',
            side: 'SELL',
            closeFraction: 0.5,
          });
          this.beginCountdown(proposal);
        },
      },
      {
        label: `BUY $${size} SOL (NVDA Proxy)`,
        run: async () => {
          const { proposal } = await this.api.createProposal({
            symbol: 'SOLUSDT',
            side: 'BUY',
            notionalUsd: size,
          });
          this.beginCountdown(proposal);
        },
      },
      {
        label: 'FLATTEN ALL Open Positions',
        run: async () => {
          const res = await this.api.flattenAll();
          if (res.receipts[0]) {
            this.lastReceipt = res.receipts[0];
            this.screen = 'RECEIPT';
          } else {
            this.setTransientStatus('No open positions to flatten', 2000);
            this.screen = 'RADAR';
          }
        },
      },
      {
        label: this.snapshot?.radarActive ? 'PAUSE Live Audio Radar' : 'RESUME Live Audio Radar',
        run: async () => {
          await this.api.toggleRadar();
          this.screen = 'RADAR';
        },
      },
      {
        label: 'BACK to Live Radar',
        run: async () => {
          this.screen = 'RADAR';
        },
      },
    ];
  }

  public async handleGesture(gesture: HardwareGesture): Promise<void> {
    if (gesture === 'LONG_PRESS_START') {
      await this.startPtt();
      return;
    }
    if (gesture === 'LONG_PRESS_END') {
      await this.stopPtt();
      return;
    }

    // Safety first: ANY click or double-click during 3s countdown ABORTS immediately
    if (this.screen === 'COUNTDOWN_GUARD') {
      if (gesture === 'CLICK' || gesture === 'DOUBLE_CLICK') {
        await this.abortCountdown();
      }
      return;
    }

    if (this.screen === 'PAIRING') {
      if (gesture === 'CLICK') {
        await this.api.demoPair();
        this.screen = 'RADAR';
      }
      this.render();
      return;
    }

    if (this.screen === 'CATALYST_ALERT') {
      if (gesture === 'CLICK') {
        const prop = this.snapshot?.pendingProposal;
        if (prop) {
          this.beginCountdown(prop);
        } else if (this.snapshot?.activeCatalyst) {
          const cat = this.snapshot.activeCatalyst;
          const { proposal } = await this.api.createProposal({
            symbol: cat.primarySymbol,
            side: cat.suggestedSide,
            notionalUsd: cat.suggestedNotionalUsd,
            catalystId: cat.id,
          });
          this.beginCountdown(proposal);
        }
      } else if (gesture === 'DOUBLE_CLICK') {
        await this.api.dismissCatalyst();
        this.screen = 'RADAR';
      }
      this.render();
      this.emitStateChange();
      return;
    }

    if (this.screen === 'RECEIPT') {
      if (gesture === 'CLICK' || gesture === 'DOUBLE_CLICK') {
        this.screen = 'RADAR';
      } else if (gesture === 'SCROLL_DOWN') {
        this.screen = 'POSITIONS';
      }
      this.render();
      this.emitStateChange();
      return;
    }

    if (this.screen === 'SILENT_MENU') {
      const presets = this.getSilentPresets();
      if (gesture === 'SCROLL_UP') {
        this.menuIndex = (this.menuIndex - 1 + presets.length) % presets.length;
      } else if (gesture === 'SCROLL_DOWN') {
        this.menuIndex = (this.menuIndex + 1) % presets.length;
      } else if (gesture === 'CLICK') {
        await presets[this.menuIndex]?.run();
      } else if (gesture === 'DOUBLE_CLICK') {
        this.screen = 'RADAR';
      }
      this.render();
      this.emitStateChange();
      return;
    }

    if (this.screen === 'POSITIONS') {
      if (gesture === 'SCROLL_UP') {
        this.screen = 'RADAR';
      } else if (gesture === 'SCROLL_DOWN') {
        this.menuIndex = 0;
        this.screen = 'SILENT_MENU';
      } else if (gesture === 'CLICK') {
        this.menuIndex = 0;
        this.screen = 'SILENT_MENU';
      } else if (gesture === 'DOUBLE_CLICK') {
        this.screen = 'RADAR';
      }
      this.render();
      this.emitStateChange();
      return;
    }

    // RADAR screen gestures
    if (gesture === 'SCROLL_DOWN') {
      this.screen = 'POSITIONS';
    } else if (gesture === 'SCROLL_UP') {
      const stockLen = this.snapshot?.stockTicks.length || 1;
      this.stockTickerIndex = (this.stockTickerIndex + 1) % stockLen;
    } else if (gesture === 'CLICK') {
      this.menuIndex = 0;
      this.screen = 'SILENT_MENU';
    } else if (gesture === 'DOUBLE_CLICK') {
      await this.api.toggleRadar();
    }

    this.render();
    this.emitStateChange();
  }

  public render(): void {
    const s = this.snapshot;
    if (!s) {
      this.bridge.renderFrame({
        header: 'TAPEEAR  |  CONNECTING...',
        body: 'Waiting for TapeEar backend on :8787\nLive binance.vision + Yahoo stocks ready',
        footer: '[TAP: RETRY]  [NO AUDIO STORED]',
        bodyBrightness: 3,
      });
      return;
    }

    const venueTag = s.executionVenue === 'BINANCE_SPOT_TESTNET' ? 'TESTNET' : 'PAPER';
    const tgTag = s.telegramConnected ? 'TG:ON' : 'TG:--';

    if (this.pttRecording) {
      this.bridge.renderFrame({
        header: fitLine(`● PTT VOICE COMMAND  |  ${venueTag}  ${tgTag}`),
        body:
          'LISTENING FOR COMMAND...\n' +
          'Try: "Buy 500 dollars BTC"\n' +
          'Or:  "Sell half BTC" / "Flatten all"',
        footer: '[RELEASE TO PARSE]  [RISK GUARD ACTIVE]',
        bodyBrightness: 4,
      });
      return;
    }

    if (this.screen === 'PAIRING') {
      this.bridge.renderFrame({
        header: fitLine(`TAPEEAR G2  |  PAIRING  |  ${venueTag}`),
        body:
          `PAIR CODE: ${s.pairCode}\n` +
          `Telegram: Send /pair ${s.pairCode}\n` +
          `Or tap glasses to enter Demo HUD now.`,
        footer: '[TAP: ENTER DEMO HUD]  [NO GOOGLE OAUTH]',
        bodyBrightness: 4,
      });
      return;
    }

    if (this.screen === 'COUNTDOWN_GUARD' && this.activeCountdownProposal) {
      const p = this.activeCountdownProposal;
      const secs = Math.max(0.1, this.countdownRemainingMs / 1000).toFixed(1);
      const filledBlocks = Math.max(0, Math.min(10, Math.round((this.countdownRemainingMs / 3000) * 10)));
      const bar = '#'.repeat(filledBlocks) + '-'.repeat(10 - filledBlocks);

      this.bridge.renderFrame({
        header: fitLine(`! HARDWARE 3s GUARD  |  ${venueTag}`),
        body: [
          fitLine(`EXECUTING IN ${secs}s [${bar}]`),
          fitLine(`${p.side} ${p.quantity} ${p.symbol} (~${fmtUsd(p.notionalUsd)})`),
          fitLine(p.riskCheck.reason),
        ].join('\n'),
        footer: '[TAP / 2xTAP ANYWHERE: ABORT ORDER NOW]',
        bodyBrightness: 4,
      });
      return;
    }

    if (this.screen === 'CATALYST_ALERT' && s.activeCatalyst) {
      const c = s.activeCatalyst;
      const [q1, q2] = wrapToTwoLines(`"${c.quote}"`);
      const stockBench = c.stockBenchmarkSymbol
        ? s.stockTicks.find((t) => t.symbol === c.stockBenchmarkSymbol)
        : undefined;
      const benchStr = stockBench
        ? `${stockBench.symbol} ${fmtUsd(stockBench.price)} | `
        : '';
      const propOk = s.pendingProposal?.riskCheck.allowed ?? true;
      const actionLine = propOk
        ? `${benchStr}${c.suggestedSide} ${fmtUsd(c.suggestedNotionalUsd)} ${c.primarySymbol}`
        : s.pendingProposal?.riskCheck.reason || 'Blocked by Risk Guard';

      this.bridge.renderFrame({
        header: fitLine(`! ${c.sourceLabel} [${c.timing} ${c.movePctAtDetection >= 0 ? '+' : ''}${c.movePctAtDetection}%]`),
        body: [q1, q2 || fitLine(c.summary), fitLine(actionLine)].join('\n'),
        footer: propOk
          ? '[TAP: 3s GUARD EXECUTE]  [2xTAP: DISMISS]'
          : '[2xTAP: DISMISS]  [CHECK RISK CAP]',
        bodyBrightness: 4,
      });
      return;
    }

    if (this.screen === 'RECEIPT' && this.lastReceipt) {
      const r = this.lastReceipt;
      const icon = r.status === 'FILLED' ? 'OK' : r.status === 'ABORTED' ? 'ABORTED' : 'REJ';
      this.bridge.renderFrame({
        header: fitLine(`${icon} ORDER ${r.status}  |  ${r.venue}`),
        body: [
          fitLine(`${r.side} ${r.executedQty} ${r.symbol} @ ${fmtUsd(r.avgPrice)}`),
          fitLine(`Notional: ${fmtUsd(r.notionalUsd)} | ID: ${r.orderId}`),
          fitLine(r.message),
        ].join('\n'),
        footer: '[TAP: BACK TO RADAR]  [SCROLL v: POSITIONS]',
        bodyBrightness: 4,
      });
      return;
    }

    if (this.screen === 'POSITIONS') {
      const posLines = s.positions.slice(0, 3).map((p) => {
        const sign = p.unrealizedPnlUsd >= 0 ? '+' : '';
        return fitLine(
          `${p.symbol.replace('USDT', '')} ${p.quantity} | ${fmtUsd(p.currentPrice)} | ${sign}${fmtUsd(p.unrealizedPnlUsd)} (${sign}${p.unrealizedPnlPct.toFixed(1)}%)`
        );
      });
      if (posLines.length === 0) {
        posLines.push('No open positions. USDT Cash: ' + fmtUsd(s.usdtBalance));
      }
      this.bridge.renderFrame({
        header: fitLine(`POSITIONS (${s.positions.length})  |  CASH ${fmtUsd(s.usdtBalance)}`),
        body: posLines.join('\n'),
        footer: '[TAP: ACTIONS]  [SCROLL ^: RADAR]',
        bodyBrightness: 4,
      });
      return;
    }

    if (this.screen === 'SILENT_MENU') {
      const presets = this.getSilentPresets();
      const start = Math.max(0, Math.min(this.menuIndex - 1, presets.length - 4));
      const visible = presets.slice(start, start + 4);
      const body = visible
        .map((item, idx) => {
          const realIdx = start + idx;
          const prefix = realIdx === this.menuIndex ? '> ' : '  ';
          return fitLine(`${prefix}${realIdx + 1}. ${item.label}`);
        })
        .join('\n');

      this.bridge.renderFrame({
        header: fitLine(`SILENT RING MENU  |  CAP ${fmtUsd(s.playbook.maxOrderUsd)}`),
        body,
        footer: '[SCROLL: MOVE]  [TAP: SELECT]  [2xTAP: BACK]',
        bodyBrightness: 4,
      });
      return;
    }

    // Default: RADAR Screen
    const btc = s.cryptoTicks.find((t) => t.symbol === 'BTCUSDT');
    const eth = s.cryptoTicks.find((t) => t.symbol === 'ETHUSDT');
    const stock = s.stockTicks[this.stockTickerIndex % Math.max(1, s.stockTicks.length)];

    const radarBadge = s.playbook.killSwitchActive
      ? 'KILL-SWITCH ON'
      : s.radarActive
      ? '● RADAR ON'
      : '○ RADAR PAUSED';

    const line1 = btc && eth
      ? fitLine(
          `BTC ${fmtUsd(btc.price)} (${btc.changePct24h >= 0 ? '+' : ''}${btc.changePct24h.toFixed(1)}%) | ETH ${fmtUsd(eth.price)}`
        )
      : 'Loading live crypto feed...';

    const line2 = stock
      ? fitLine(
          `STOCK ${stock.symbol} ${fmtUsd(stock.price)} (${stock.changePct24h >= 0 ? '+' : ''}${stock.changePct24h.toFixed(1)}%)`
        )
      : 'Loading US stocks...';

    const line3 = this.transientStatus
      ? fitLine(this.transientStatus)
      : s.lastTranscript
      ? fitLine(`HEARD: "${s.lastTranscript}"`)
      : fitLine(`ARMED: ${s.playbook.dovishAsset} ${fmtUsd(s.playbook.defaultOrderUsd)} (Cap ${fmtUsd(s.playbook.maxOrderUsd)})`);

    this.bridge.renderFrame({
      header: fitLine(`${radarBadge}  |  ${venueTag}  |  ${tgTag}`),
      body: [line1, line2, line3].join('\n'),
      footer: '[HOLD: VOICE]  [TAP: MENU]  [SWIPE: POS/STOCK]',
      bodyBrightness: s.playbook.killSwitchActive ? 2 : 4,
    });
  }
}
