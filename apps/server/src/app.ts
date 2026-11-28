import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import {
  ALLOWED_CRYPTO_SYMBOLS,
  CatalystCard,
  ExecutionReceipt,
  HudSnapshot,
  OrderProposal,
  PlaybookConfig,
  PlaybookConfigSchema,
} from '@tapeear/shared';
import { TapeEarStore } from './db/store.js';
import { MarketFeedService } from './services/marketFeed.js';
import { ExecutionEngine } from './services/executionEngine.js';
import { TelegramService } from './services/telegramService.js';
import { ensureWavBuffer } from './services/wavUtils.js';
import { transcribeAudioBuffer } from './services/sttService.js';
import { analyzeBroadcastTranscript, parseVoiceCommand } from './services/catalystEngine.js';
import { evaluateOrderRisk } from './services/riskGuard.js';
import { REPLAY_SCENARIOS, findReplayScenario } from './services/replayScenarios.js';
import { renderSetupPage } from './ui/setupPage.js';

export interface TapeEarAppOptions {
  dbPath?: string;
  enableExternalNetwork?: boolean;
}

export interface TapeEarRuntime {
  app: Hono;
  store: TapeEarStore;
  marketFeed: MarketFeedService;
  execution: ExecutionEngine;
  telegram: TelegramService;
  getSnapshot: () => Promise<HudSnapshot>;
  stop: () => void;
}

export function createTapeEarApp(options: TapeEarAppOptions = {}): TapeEarRuntime {
  const enableExternalNetwork = options.enableExternalNetwork ?? true;
  const store = new TapeEarStore(options.dbPath);
  const execution = new ExecutionEngine(store);
  const sseListeners = new Set<() => void>();
  let currentAiProvider = 'Deterministic Engine';

  const notifyListeners = () => {
    for (const fn of sseListeners) {
      fn();
    }
  };

  const marketFeed = new MarketFeedService(
    () => store.getSecrets().finnhubApiKey,
    () => notifyListeners()
  );

  const handleBroadcastText = async (
    text: string,
    sourceLabel: string
  ): Promise<{ catalyst: CatalystCard | null; proposal: OrderProposal | null; provider: string }> => {
    store.setLastTranscript(text);
    const secrets = store.getSecrets();
    const playbook = store.getPlaybook();
    const ticks = marketFeed.getAllTicks();

    const { catalyst, provider } = await analyzeBroadcastTranscript(
      text,
      sourceLabel,
      ticks,
      playbook,
      {
        groqApiKey: enableExternalNetwork ? secrets.groqApiKey : '',
        openRouterApiKey: enableExternalNetwork ? secrets.openRouterApiKey : '',
      }
    );
    currentAiProvider = provider;

    if (!catalyst) {
      notifyListeners();
      return { catalyst: null, proposal: null, provider };
    }

    store.saveCatalyst(catalyst);

    const prices = marketFeed.getPriceMap();
    const acct = await execution.getAccountSnapshot(prices);
    const baseAsset = catalyst.primarySymbol.replace('USDT', '');

    const proposal = evaluateOrderRisk({
      symbol: catalyst.primarySymbol,
      side: catalyst.suggestedSide,
      notionalUsd: catalyst.suggestedNotionalUsd,
      estimatedPrice: prices[catalyst.primarySymbol] || 1,
      playbook,
      venue: execution.getVenue(),
      availableUsdt: acct.usdtBalance,
      availableBaseQty: acct.assetBalances[baseAsset] ?? 0,
      lastFilledReceipt: store.getLastFilledReceipt(),
      catalystId: catalyst.id,
    });

    store.saveProposal(proposal);
    notifyListeners();

    if (enableExternalNetwork) {
      void telegram.sendCatalystAlert(catalyst);
    }

    return { catalyst, proposal, provider };
  };

  const telegram = new TelegramService(store, {
    onStatusChanged: () => notifyListeners(),
    onPairSuccess: () => notifyListeners(),
    onPlaybookUpdated: () => notifyListeners(),
    onTriggerReplay: async (scenarioArg) => {
      const scenario = findReplayScenario(scenarioArg);
      if (!scenario) return null;
      const res = await handleBroadcastText(scenario.spokenTranscript, scenario.sourceLabel);
      return res.catalyst;
    },
    onForwardedNews: async (text, sourceLabel) => {
      const res = await handleBroadcastText(text, sourceLabel);
      return res.catalyst;
    },
    onFlattenAll: async () => {
      const receipts = await execution.flattenAll(marketFeed.getPriceMap());
      notifyListeners();
      return receipts;
    },
    getPositions: async () => {
      const acct = await execution.getAccountSnapshot(marketFeed.getPriceMap());
      return acct.positions;
    },
    getStatusSummary: async () => {
      const acct = await execution.getAccountSnapshot(marketFeed.getPriceMap());
      const pb = store.getPlaybook();
      return (
        `🎧 <b>TapeEar Status</b>\n` +
        `• Radar: ${store.isRadarActive() ? 'ACTIVE' : 'PAUSED'}\n` +
        `• Venue: ${execution.getVenue()}\n` +
        `• USDT Balance: $${acct.usdtBalance.toFixed(2)}\n` +
        `• Open Positions: ${acct.positions.length}\n` +
        `• Max Order Cap: $${pb.maxOrderUsd}\n` +
        `• Kill Switch: ${pb.killSwitchActive ? '🛑 ON' : '🟢 OFF'}`
      );
    },
  });

  if (enableExternalNetwork) {
    marketFeed.start();
    void telegram.start();
  }

  const getSnapshot = async (): Promise<HudSnapshot> => {
    const prices = marketFeed.getPriceMap();
    const acct = await execution.getAccountSnapshot(prices);
    const flags = store.getConfigFlags();
    const secrets = store.getSecrets();
    const aiProviderLabel = secrets.groqApiKey
      ? 'Groq Whisper + Llama-3.3'
      : secrets.openRouterApiKey
      ? 'OpenRouter Free'
      : currentAiProvider;

    return {
      paired: store.isPaired(),
      pairCode: store.getPairCode(),
      radarActive: store.isRadarActive(),
      executionVenue: execution.getVenue(),
      aiProvider: aiProviderLabel,
      telegramConnected: telegram.isConnected(),
      telegramBotUsername: telegram.getBotUsername(),
      usdtBalance: acct.usdtBalance,
      playbook: store.getPlaybook(),
      configFlags: flags,
      cryptoTicks: marketFeed.getCryptoTicks(),
      stockTicks: marketFeed.getStockTicks(),
      positions: acct.positions,
      activeCatalyst: store.getActiveCatalyst(),
      pendingProposal: store.getPendingProposal(),
      recentReceipts: store.getRecentReceipts(12),
      lastTranscript: store.getLastTranscript(),
      serverTime: Date.now(),
    };
  };

  const handleVoiceCommandText = async (text: string) => {
    store.setLastTranscript(text);
    const prices = marketFeed.getPriceMap();
    const acct = await execution.getAccountSnapshot(prices);
    const playbook = store.getPlaybook();
    const secrets = store.getSecrets();

    const { parsed, provider } = await parseVoiceCommand(text, acct.positions, playbook, {
      groqApiKey: enableExternalNetwork ? secrets.groqApiKey : '',
      openRouterApiKey: enableExternalNetwork ? secrets.openRouterApiKey : '',
    });
    currentAiProvider = provider;

    if (parsed.action === 'TOGGLE_RADAR') {
      const next = !store.isRadarActive();
      store.setRadarActive(next);
      notifyListeners();
      return { kind: 'RADAR_TOGGLED', radarActive: next, summary: parsed.summary };
    }

    if (parsed.action === 'FLATTEN_ALL') {
      const receipts = await execution.flattenAll(prices);
      notifyListeners();
      if (enableExternalNetwork) {
        for (const r of receipts) void telegram.sendExecutionReceipt(r);
      }
      return { kind: 'FLATTENED', receipts, summary: parsed.summary };
    }

    if (parsed.action === 'ORDER' && parsed.symbol && parsed.side) {
      const price = prices[parsed.symbol] || 1;
      let notionalUsd = parsed.notionalUsd ?? playbook.defaultOrderUsd;
      if (parsed.closeFraction) {
        const pos = acct.positions.find((p) => p.symbol === parsed.symbol);
        if (pos && pos.quantity > 0) {
          notionalUsd = Math.max(10, pos.quantity * parsed.closeFraction * price);
        } else {
          notionalUsd = Math.max(10, playbook.defaultOrderUsd * parsed.closeFraction);
        }
      }

      const baseAsset = parsed.symbol.replace('USDT', '');
      const proposal = evaluateOrderRisk({
        symbol: parsed.symbol,
        side: parsed.side,
        notionalUsd,
        estimatedPrice: price,
        playbook,
        venue: execution.getVenue(),
        availableUsdt: acct.usdtBalance,
        availableBaseQty: acct.assetBalances[baseAsset] ?? 0,
        lastFilledReceipt: store.getLastFilledReceipt(),
      });
      store.saveProposal(proposal);
      notifyListeners();
      return { kind: 'PROPOSAL', proposal, summary: parsed.summary };
    }

    notifyListeners();
    return { kind: 'UNKNOWN', summary: parsed.summary };
  };

  const app = new Hono();
  app.use('*', cors());

  app.get('/api/health', (c) => {
    return c.json({
      ok: true,
      service: 'tapeear-server',
      venue: execution.getVenue(),
      flags: store.getConfigFlags(),
      time: Date.now(),
    });
  });

  app.get('/setup', (c) => {
    return c.html(
      renderSetupPage(
        store.getPairCode(),
        store.isPaired(),
        store.getConfigFlags(),
        store.getPlaybook()
      )
    );
  });

  app.post('/api/session/init', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { regenerate?: boolean };
    const pairCode = body.regenerate ? store.regeneratePairCode() : store.getPairCode();
    return c.json({
      pairCode,
      paired: store.isPaired(),
      telegramBotUsername: telegram.getBotUsername(),
    });
  });

  app.post('/api/session/demo-pair', async (c) => {
    store.setPaired(true);
    notifyListeners();
    return c.json({ ok: true, paired: true, snapshot: await getSnapshot() });
  });

  app.get('/api/state', async (c) => {
    return c.json(await getSnapshot());
  });

  app.get('/api/scenarios', (c) => {
    return c.json({ scenarios: REPLAY_SCENARIOS });
  });

  app.get('/api/stream', (c) => {
    return streamSSE(c, async (stream) => {
      let active = true;
      let dirty = true;

      const trigger = () => {
        dirty = true;
      };
      sseListeners.add(trigger);

      stream.onAbort(() => {
        active = false;
        sseListeners.delete(trigger);
      });

      let lastHeartbeat = 0;
      while (active) {
        const now = Date.now();
        if (dirty || now - lastHeartbeat > 1500) {
          dirty = false;
          lastHeartbeat = now;
          const snap = await getSnapshot();
          await stream.writeSSE({
            event: 'snapshot',
            data: JSON.stringify(snap),
          });
        }
        await stream.sleep(250);
      }
    });
  });

  app.post('/api/radar/toggle', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { active?: boolean };
    const next = typeof body.active === 'boolean' ? body.active : !store.isRadarActive();
    store.setRadarActive(next);
    notifyListeners();
    return c.json({ ok: true, radarActive: next });
  });

  app.post('/api/audio/chunk', async (c) => {
    const contentType = c.req.header('content-type') || '';
    let mode: 'radar' | 'command' = 'radar';
    let rawAudio: Buffer | null = null;
    let transcriptOverride = '';

    if (contentType.includes('multipart/form-data')) {
      const form = await c.req.parseBody();
      mode = form.mode === 'command' ? 'command' : 'radar';
      if (typeof form.transcript === 'string') transcriptOverride = form.transcript;
      const file = form.audio;
      if (file instanceof File) {
        rawAudio = Buffer.from(await file.arrayBuffer());
      }
    } else if (contentType.includes('application/json')) {
      const body = (await c.req.json().catch(() => ({}))) as {
        pcmBase64?: string;
        mode?: string;
        transcript?: string;
      };
      mode = body.mode === 'command' ? 'command' : 'radar';
      transcriptOverride = body.transcript || '';
      if (body.pcmBase64) {
        rawAudio = Buffer.from(body.pcmBase64, 'base64');
      }
    } else {
      const ab = await c.req.arrayBuffer();
      rawAudio = Buffer.from(ab);
      mode = c.req.query('mode') === 'command' ? 'command' : 'radar';
    }

    let text = transcriptOverride.trim();
    let sttProvider: string = 'CLIENT_TEXT';

    if (!text && rawAudio && rawAudio.byteLength > 0) {
      const wav = ensureWavBuffer(rawAudio, 16000);
      const secrets = store.getSecrets();
      if (enableExternalNetwork && secrets.groqApiKey) {
        try {
          const stt = await transcribeAudioBuffer(wav, secrets.groqApiKey);
          text = stt.text;
          sttProvider = stt.provider;
        } catch (err) {
          return c.json(
            {
              ok: false,
              error: err instanceof Error ? err.message : 'STT failed',
              bytesReceived: rawAudio.byteLength,
            },
            502
          );
        }
      } else {
        sttProvider = 'NO_GROQ_KEY_USE_REPLAY_OR_TEXT';
      }
    }

    if (!text) {
      return c.json({
        ok: true,
        sttProvider,
        bytesReceived: rawAudio?.byteLength ?? 0,
        transcript: '',
        catalyst: null,
      });
    }

    if (mode === 'command') {
      const cmdRes = await handleVoiceCommandText(text);
      return c.json({ ok: true, sttProvider, transcript: text, ...cmdRes });
    }

    const res = await handleBroadcastText(text, 'G2 MIC RADAR');
    return c.json({ ok: true, sttProvider, transcript: text, ...res });
  });

  app.post('/api/voice/text', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      text?: string;
      mode?: 'radar' | 'command';
      sourceLabel?: string;
    };
    const text = (body.text || '').trim();
    if (!text) {
      return c.json({ ok: false, error: 'text is required' }, 400);
    }

    if (body.mode === 'command') {
      const res = await handleVoiceCommandText(text);
      return c.json({ ok: true, transcript: text, ...res });
    }

    const res = await handleBroadcastText(text, body.sourceLabel || 'LIVE SPEECH');
    return c.json({ ok: true, transcript: text, ...res });
  });

  app.post('/api/proposal/create', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      symbol?: string;
      side?: 'BUY' | 'SELL';
      notionalUsd?: number;
      closeFraction?: number;
      catalystId?: string;
    };

    const symbol = (body.symbol || store.getPlaybook().dovishAsset).toUpperCase();
    const side = body.side === 'SELL' ? 'SELL' : 'BUY';
    const prices = marketFeed.getPriceMap();
    const acct = await execution.getAccountSnapshot(prices);
    const playbook = store.getPlaybook();
    const price = prices[symbol] || 1;

    let notionalUsd = Number(body.notionalUsd ?? playbook.defaultOrderUsd);
    if (body.closeFraction && body.closeFraction > 0) {
      const pos = acct.positions.find((p) => p.symbol === symbol);
      if (pos && pos.quantity > 0) {
        notionalUsd = pos.quantity * body.closeFraction * price;
      }
    }

    const baseAsset = symbol.replace('USDT', '');
    const proposal = evaluateOrderRisk({
      symbol,
      side,
      notionalUsd,
      estimatedPrice: price,
      playbook,
      venue: execution.getVenue(),
      availableUsdt: acct.usdtBalance,
      availableBaseQty: acct.assetBalances[baseAsset] ?? 0,
      lastFilledReceipt: store.getLastFilledReceipt(),
      catalystId: body.catalystId,
    });

    store.saveProposal(proposal);
    notifyListeners();
    return c.json({ ok: true, proposal });
  });

  app.post('/api/order/execute', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { proposalId?: string };
    const proposal = body.proposalId
      ? store.getProposal(body.proposalId)
      : store.getPendingProposal();

    if (!proposal) {
      return c.json({ ok: false, error: 'No pending or valid proposal found' }, 404);
    }

    const prices = marketFeed.getPriceMap();
    const playbook = store.getPlaybook();
    const acct = await execution.getAccountSnapshot(prices);
    const baseAsset = proposal.symbol.replace('USDT', '');

    // Re-run deterministic risk guard right before execution (prevents stale bypass)
    const rechecked = evaluateOrderRisk({
      symbol: proposal.symbol,
      side: proposal.side,
      notionalUsd: proposal.notionalUsd,
      estimatedPrice: prices[proposal.symbol] || proposal.estimatedPrice,
      playbook,
      venue: execution.getVenue(),
      availableUsdt: acct.usdtBalance,
      availableBaseQty: acct.assetBalances[baseAsset] ?? 0,
      lastFilledReceipt: store.getLastFilledReceipt(),
      catalystId: proposal.catalystId,
    });

    const activeCat = store.getActiveCatalyst();
    const receipt = await execution.executeProposal(
      rechecked,
      prices[proposal.symbol] || proposal.estimatedPrice,
      activeCat?.quote
    );

    if (enableExternalNetwork && store.getTelegramChatId()) {
      const sent = await telegram.sendExecutionReceipt(receipt);
      if (sent) {
        receipt.telegramSent = true;
        store.saveReceipt(receipt);
      }
    }

    notifyListeners();
    return c.json({ ok: true, receipt, snapshot: await getSnapshot() });
  });

  app.post('/api/order/abort', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { proposalId?: string };
    const proposal = body.proposalId
      ? store.getProposal(body.proposalId)
      : store.getPendingProposal();

    if (!proposal) {
      store.clearPendingProposal();
      notifyListeners();
      return c.json({ ok: true, receipt: null });
    }

    const receipt = execution.abortProposal(proposal);
    if (enableExternalNetwork && store.getTelegramChatId()) {
      const sent = await telegram.sendExecutionReceipt(receipt);
      if (sent) {
        receipt.telegramSent = true;
        store.saveReceipt(receipt);
      }
    }
    notifyListeners();
    return c.json({ ok: true, receipt, snapshot: await getSnapshot() });
  });

  app.post('/api/positions/flatten', async (c) => {
    const receipts = await execution.flattenAll(marketFeed.getPriceMap());
    if (enableExternalNetwork && store.getTelegramChatId()) {
      for (const r of receipts) {
        await telegram.sendExecutionReceipt(r);
      }
    }
    notifyListeners();
    return c.json({ ok: true, receipts, snapshot: await getSnapshot() });
  });

  app.post('/api/catalyst/dismiss', (c) => {
    store.clearActiveCatalyst();
    store.clearPendingProposal();
    notifyListeners();
    return c.json({ ok: true });
  });

  app.post('/api/replay/:scenarioId', async (c) => {
    const scenarioId = c.req.param('scenarioId');
    const scenario = findReplayScenario(scenarioId);
    if (!scenario) {
      return c.json({ ok: false, error: `Unknown scenario: ${scenarioId}` }, 404);
    }
    const res = await handleBroadcastText(scenario.spokenTranscript, scenario.sourceLabel);
    return c.json({ ok: true, scenario, ...res });
  });

  app.post('/api/playbook', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Partial<PlaybookConfig>;
    const parsed = PlaybookConfigSchema.partial().safeParse(body);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }
    const updated = store.setPlaybook(parsed.data);
    notifyListeners();
    return c.json({ ok: true, playbook: updated });
  });

  app.post('/api/setup/config', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const prevToken = store.getSecrets().telegramBotToken;

    store.updateSecrets({
      groqApiKey: typeof body.groqApiKey === 'string' ? body.groqApiKey : undefined,
      openRouterApiKey:
        typeof body.openRouterApiKey === 'string' ? body.openRouterApiKey : undefined,
      binanceTestnetKey:
        typeof body.binanceTestnetKey === 'string' ? body.binanceTestnetKey : undefined,
      binanceTestnetSecret:
        typeof body.binanceTestnetSecret === 'string' ? body.binanceTestnetSecret : undefined,
      finnhubApiKey: typeof body.finnhubApiKey === 'string' ? body.finnhubApiKey : undefined,
      telegramBotToken:
        typeof body.telegramBotToken === 'string' ? body.telegramBotToken : undefined,
    });

    const pbUpdate: Partial<PlaybookConfig> = {};
    if (typeof body.maxOrderUsd === 'number') pbUpdate.maxOrderUsd = body.maxOrderUsd;
    if (typeof body.defaultOrderUsd === 'number') pbUpdate.defaultOrderUsd = body.defaultOrderUsd;
    if (typeof body.killSwitchActive === 'boolean') pbUpdate.killSwitchActive = body.killSwitchActive;
    if (
      typeof body.dovishAsset === 'string' &&
      (ALLOWED_CRYPTO_SYMBOLS as readonly string[]).includes(body.dovishAsset)
    ) {
      pbUpdate.dovishAsset = body.dovishAsset as PlaybookConfig['dovishAsset'];
    }
    const playbook = store.setPlaybook(pbUpdate);

    const nextToken = store.getSecrets().telegramBotToken;
    if (enableExternalNetwork && nextToken !== prevToken) {
      await telegram.restart();
    }

    notifyListeners();
    return c.json({
      ok: true,
      flags: store.getConfigFlags(),
      playbook,
      venue: execution.getVenue(),
    });
  });

  app.post('/api/demo/reset', async (c) => {
    store.resetDemoState(marketFeed.getPriceMap());
    notifyListeners();
    return c.json({ ok: true, snapshot: await getSnapshot() });
  });

  const stop = () => {
    marketFeed.stop();
    telegram.stop();
    store.close();
  };

  return { app, store, marketFeed, execution, telegram, getSnapshot, stop };
}
