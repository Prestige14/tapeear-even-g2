import './styles.css';
import { HudSnapshot, ReplayScenarioMeta } from '@tapeear/shared';
import { TapeEarApiClient } from './api/client';
import { EvenG2BridgeAdapter, HudRenderFrame } from './sdk/evenBridge';
import { HudController } from './state/hudController';

const api = new TapeEarApiClient();
const bridge = new EvenG2BridgeAdapter();
const hud = new HudController(bridge, api);

let scenarios: ReplayScenarioMeta[] = [];
let speakTts = true;

function speakAloud(text: string): void {
  if (!speakTts || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.rate = 1.05;
    window.speechSynthesis.speak(utter);
  } catch {
    // ignore speech synthesis errors
  }
}

function renderShell(): void {
  const root = document.getElementById('app')!;
  root.innerHTML = `
    <div class="shell">
      <div class="topbar">
        <div class="brand">
          <h1>TapeEar · Even G2 Audio-to-Action Copilot</h1>
          <p>Track 03: Exchanges &amp; Stocks + Best Telegram Integration · 100% Free Tier (Testnet/Paper Lock)</p>
        </div>
        <div class="badges" id="top-badges"></div>
      </div>

      <div class="grid-main">
        <div>
          <div class="card">
            <h2>Even G2 Micro-LED Lens Mirror (576 × 288 · 4-bit Green)</h2>
            <div class="g2-bezel">
              <div class="g2-lens">
                <div class="g2-header" id="lens-header"></div>
                <div class="g2-body" id="lens-body"></div>
                <div class="g2-footer" id="lens-footer"></div>
              </div>
            </div>

            <div class="hw-controls">
              <button class="primary" id="btn-tap">Tap (Click)</button>
              <button id="btn-2xtap">2× Tap (Back / Abort)</button>
              <button id="btn-up">Ring ▲</button>
              <button id="btn-down">Ring ▼</button>
              <button id="btn-ptt">Hold-to-Talk (PTT)</button>
              <button id="btn-mic">Browser Mic Radar</button>
            </div>
            <div class="hint">
              Shortcuts: <b>Space</b> = Tap / Abort · <b>Esc</b> = 2× Tap · <b>↑/↓</b> = Ring Scroll · <b>Hold V</b> = Voice PTT
            </div>

            <div class="row">
              <input id="voice-input" type="text" placeholder='Type voice command or quote (e.g. "Buy 400 dollars BTC" or "Sell half BTC")' />
              <button id="btn-send-cmd">Run Command</button>
              <button id="btn-send-quote">Test as Radar Quote</button>
            </div>
          </div>

          <div class="card">
            <h2>Live Broadcast Replay Studio (Zero-Waiting Demo Mode)</h2>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
              <label style="font-size:12px;color:var(--muted);display:flex;align-items:center;gap:6px;cursor:pointer;">
                <input type="checkbox" id="chk-tts" checked />
                Speak broadcast audio out loud (great for video recording)
              </label>
              <button id="btn-reset" class="danger">Reset Demo</button>
            </div>
            <div class="scenario-grid" id="scenario-grid"></div>
          </div>
        </div>

        <div>
          <div class="card">
            <h2>Live Market Tape (binance.vision + Yahoo/Finnhub Stocks)</h2>
            <div class="tape-grid" id="market-tape"></div>
          </div>

          <div class="card">
            <h2>Positions &amp; Risk Guard</h2>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
              <span id="cash-line" style="font-size:13px;font-weight:700;"></span>
              <div style="display:flex;gap:8px;">
                <button id="btn-kill" class="danger">Kill Switch</button>
                <button id="btn-flatten">Flatten All</button>
              </div>
            </div>
            <div id="positions-list"></div>
          </div>

          <div class="card">
            <h2>Recent Order Receipts</h2>
            <div id="receipts-list"></div>
          </div>

          <div class="card">
            <h2>Quick Setup &amp; Playbook (Optional Free Keys)</h2>
            <div class="form-grid">
              <label class="field">Max Risk Cap (USD)
                <input id="cfg-max" type="number" min="10" max="2500" value="1000" />
              </label>
              <label class="field">Default Order Size (USD)
                <input id="cfg-default" type="number" min="10" max="2500" value="500" />
              </label>
              <label class="field">Groq API Key (Whisper + Llama)
                <input id="cfg-groq" type="password" placeholder="Optional gsk_..." />
              </label>
              <label class="field">Telegram Bot Token
                <input id="cfg-tg" type="password" placeholder="Optional @BotFather token" />
              </label>
              <label class="field">Binance Testnet Key
                <input id="cfg-bkey" type="password" placeholder="Optional testnet.binance.vision" />
              </label>
              <label class="field">Binance Testnet Secret
                <input id="cfg-bsec" type="password" placeholder="Optional testnet secret" />
              </label>
            </div>
            <div class="row">
              <button class="primary" id="btn-save-cfg">Save Config &amp; Playbook</button>
              <button id="btn-open-setup">Open Full /setup Page</button>
            </div>
            <div id="cfg-status" class="hint"></div>
          </div>
        </div>
      </div>
    </div>
  `;
}

function updateLensMirror(frame: HudRenderFrame, connected: boolean): void {
  const h = document.getElementById('lens-header');
  const b = document.getElementById('lens-body');
  const f = document.getElementById('lens-footer');
  if (h) h.textContent = frame.header;
  if (b) {
    b.textContent = frame.body;
    b.className = `g2-body ${(frame.bodyBrightness ?? 4) <= 2 ? 'dim' : ''}`;
  }
  if (f) f.textContent = frame.footer;

  const badge = document.getElementById('badge-bridge');
  if (badge) {
    badge.textContent = connected ? 'EVEN HUB BRIDGE: CONNECTED' : 'SIMULATOR / COMPANION MIRROR';
    badge.className = `pill ${connected ? 'live' : ''}`;
  }
}

function updateDashboard(s: HudSnapshot): void {
  const badges = document.getElementById('top-badges');
  if (badges) {
    const bridgeOk = bridge.isBridgeConnected();
    badges.innerHTML = `
      <span id="badge-bridge" class="pill ${bridgeOk ? 'live' : ''}">${
      bridgeOk ? 'EVEN HUB BRIDGE: CONNECTED' : 'SIMULATOR / COMPANION MIRROR'
    }</span>
      <span class="pill ${s.executionVenue === 'BINANCE_SPOT_TESTNET' ? 'live' : ''}">VENUE: ${
      s.executionVenue
    }</span>
      <span class="pill ${s.telegramConnected ? 'live' : ''}">TELEGRAM: ${
      s.telegramConnected ? '@' + (s.telegramBotUsername || 'CONNECTED') : 'PAIR ' + s.pairCode
    }</span>
      <span class="pill ${s.playbook.killSwitchActive ? 'warn' : 'live'}">${
      s.playbook.killSwitchActive ? 'KILL-SWITCH ON' : 'RISK GUARD ARMED'
    }</span>
    `;
  }

  const tape = document.getElementById('market-tape');
  if (tape) {
    const all = [...s.cryptoTicks, ...s.stockTicks];
    tape.innerHTML = all
      .map((t) => {
        const cls = t.changePct24h >= 0 ? 'pos' : 'neg';
        const sign = t.changePct24h >= 0 ? '+' : '';
        return `
          <div class="tick-box">
            <div class="tick-sym">
              <span>${t.symbol.replace('USDT', '')}</span>
              <span class="${cls}">${sign}${t.changePct24h.toFixed(2)}%</span>
            </div>
            <div style="font-family:monospace;margin-top:3px;">$${t.price.toLocaleString('en-US')}</div>
            <div style="font-size:10px;color:var(--muted);margin-top:2px;">${t.assetClass.toUpperCase()} · ${t.source}</div>
          </div>
        `;
      })
      .join('');
  }

  const cashEl = document.getElementById('cash-line');
  if (cashEl) {
    cashEl.textContent = `Available Cash: $${s.usdtBalance.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })} USDT | Screen: ${hud.getScreen()}`;
  }

  const killBtn = document.getElementById('btn-kill');
  if (killBtn) {
    killBtn.textContent = s.playbook.killSwitchActive ? 'Resume Trading' : 'Kill Switch ON';
  }

  const posEl = document.getElementById('positions-list');
  if (posEl) {
    if (s.positions.length === 0) {
      posEl.innerHTML = '<div class="hint">No open positions.</div>';
    } else {
      posEl.innerHTML = s.positions
        .map((p) => {
          const cls = p.unrealizedPnlUsd >= 0 ? 'pos' : 'neg';
          const sign = p.unrealizedPnlUsd >= 0 ? '+' : '';
          return `
            <div class="list-item">
              <div><b>${p.symbol}</b> · Qty ${p.quantity} <span style="color:var(--muted)">(Entry $${p.avgEntryPrice})</span></div>
              <div class="${cls}">${sign}$${p.unrealizedPnlUsd.toFixed(2)} (${sign}${p.unrealizedPnlPct.toFixed(2)}%)</div>
            </div>
          `;
        })
        .join('');
    }
  }

  const rcptEl = document.getElementById('receipts-list');
  if (rcptEl) {
    if (s.recentReceipts.length === 0) {
      rcptEl.innerHTML = '<div class="hint">No orders yet. Trigger a replay or voice command!</div>';
    } else {
      rcptEl.innerHTML = s.recentReceipts
        .slice(0, 5)
        .map(
          (r) => `
            <div class="list-item">
              <div><b>${r.status}</b> · ${r.side} ${r.symbol} ($${r.notionalUsd.toFixed(0)} @ $${r.avgPrice})</div>
              <div style="color:var(--muted);font-family:monospace;">${r.orderId}</div>
            </div>
          `
        )
        .join('');
    }
  }

  const micBtn = document.getElementById('btn-mic');
  if (micBtn) {
    const active = hud.isBrowserMicActive();
    micBtn.textContent = active ? 'Stop Browser Mic' : 'Browser Mic Radar';
    micBtn.className = active ? 'active-rec' : '';
  }

  const pttBtn = document.getElementById('btn-ptt');
  if (pttBtn) {
    pttBtn.className = hud.isPttRecording() ? 'active-rec' : '';
  }
}

function renderScenarios(): void {
  const grid = document.getElementById('scenario-grid');
  if (!grid) return;
  grid.innerHTML = scenarios
    .map(
      (sc) => `
        <button class="scenario-btn" data-scenario="${sc.id}">
          <span>🎙 ${sc.title}</span>
          <small>${sc.sourceLabel} → ${sc.expectedAsset}${sc.stockBenchmarkSymbol ? ' / ' + sc.stockBenchmarkSymbol : ''}</small>
        </button>
      `
    )
    .join('');

  grid.querySelectorAll('button[data-scenario]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-scenario')!;
      const meta = scenarios.find((x) => x.id === id);
      if (meta) speakAloud(meta.spokenTranscript);
      await api.triggerReplay(id);
    });
  });
}

function bindEvents(): void {
  document.getElementById('btn-tap')?.addEventListener('click', () => hud.handleGesture('CLICK'));
  document
    .getElementById('btn-2xtap')
    ?.addEventListener('click', () => hud.handleGesture('DOUBLE_CLICK'));
  document.getElementById('btn-up')?.addEventListener('click', () => hud.handleGesture('SCROLL_UP'));
  document
    .getElementById('btn-down')
    ?.addEventListener('click', () => hud.handleGesture('SCROLL_DOWN'));

  const pttBtn = document.getElementById('btn-ptt');
  pttBtn?.addEventListener('mousedown', () => hud.handleGesture('LONG_PRESS_START'));
  pttBtn?.addEventListener('mouseup', () => hud.handleGesture('LONG_PRESS_END'));
  pttBtn?.addEventListener('mouseleave', () => {
    if (hud.isPttRecording()) void hud.handleGesture('LONG_PRESS_END');
  });

  document.getElementById('btn-mic')?.addEventListener('click', async () => {
    try {
      await hud.toggleBrowserMic();
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Mic unavailable');
    }
  });

  const runVoiceInput = async (mode: 'command' | 'radar') => {
    const input = document.getElementById('voice-input') as HTMLInputElement;
    const text = input.value.trim();
    if (!text) return;
    const res = await api.sendVoiceText(text, mode);
    if (res.proposal) {
      hud.beginCountdown(res.proposal);
    }
    input.value = '';
  };

  document.getElementById('btn-send-cmd')?.addEventListener('click', () => runVoiceInput('command'));
  document.getElementById('btn-send-quote')?.addEventListener('click', () => runVoiceInput('radar'));

  document.getElementById('chk-tts')?.addEventListener('change', (ev) => {
    speakTts = (ev.target as HTMLInputElement).checked;
  });

  document.getElementById('btn-reset')?.addEventListener('click', async () => {
    await api.resetDemo();
  });

  document.getElementById('btn-flatten')?.addEventListener('click', async () => {
    await api.flattenAll();
  });

  document.getElementById('btn-kill')?.addEventListener('click', async () => {
    const cur = hud.getSnapshot()?.playbook.killSwitchActive ?? false;
    await api.updatePlaybook({ killSwitchActive: !cur });
  });

  document.getElementById('btn-open-setup')?.addEventListener('click', () => {
    window.open(`${api.getBaseUrl()}/setup`, '_blank');
  });

  document.getElementById('btn-save-cfg')?.addEventListener('click', async () => {
    const maxOrderUsd = Number((document.getElementById('cfg-max') as HTMLInputElement).value);
    const defaultOrderUsd = Number(
      (document.getElementById('cfg-default') as HTMLInputElement).value
    );
    const payload: Record<string, unknown> = { maxOrderUsd, defaultOrderUsd };

    const map: Array<[string, string]> = [
      ['cfg-groq', 'groqApiKey'],
      ['cfg-tg', 'telegramBotToken'],
      ['cfg-bkey', 'binanceTestnetKey'],
      ['cfg-bsec', 'binanceTestnetSecret'],
    ];
    for (const [id, key] of map) {
      const val = (document.getElementById(id) as HTMLInputElement).value.trim();
      if (val) payload[key] = val;
    }

    await api.updateConfig(payload);
    const status = document.getElementById('cfg-status');
    if (status) status.textContent = 'Configuration saved & synced!';
  });

  window.addEventListener('keydown', (ev) => {
    if ((ev.target as HTMLElement)?.tagName === 'INPUT') return;
    if (ev.code === 'Space') {
      ev.preventDefault();
      void hud.handleGesture('CLICK');
    } else if (ev.code === 'Escape') {
      ev.preventDefault();
      void hud.handleGesture('DOUBLE_CLICK');
    } else if (ev.code === 'ArrowUp') {
      ev.preventDefault();
      void hud.handleGesture('SCROLL_UP');
    } else if (ev.code === 'ArrowDown') {
      ev.preventDefault();
      void hud.handleGesture('SCROLL_DOWN');
    } else if (ev.code === 'KeyV' && !ev.repeat) {
      void hud.handleGesture('LONG_PRESS_START');
    }
  });

  window.addEventListener('keyup', (ev) => {
    if (ev.code === 'KeyV' && hud.isPttRecording()) {
      void hud.handleGesture('LONG_PRESS_END');
    }
  });
}

async function boot(): Promise<void> {
  renderShell();
  bindEvents();

  bridge.onMirrorUpdate((frame, connected) => updateLensMirror(frame, connected));
  hud.onStateChange(() => {
    const s = hud.getSnapshot();
    if (s) updateDashboard(s);
  });

  await bridge.init();

  try {
    scenarios = await api.getScenarios();
    renderScenarios();
    const initial = await api.getState();
    hud.setSnapshot(initial);
    updateDashboard(initial);
  } catch {
    hud.render();
  }

  api.subscribeStream((snap) => {
    hud.setSnapshot(snap);
    updateDashboard(snap);
  });
}

void boot();
