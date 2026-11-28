import { CatalystCard, ExecutionReceipt, PlaybookConfig, PositionSummary } from '@tapeear/shared';
import { TapeEarStore } from '../db/store.js';

export interface TelegramCallbacks {
  onStatusChanged?: () => void;
  onPairSuccess: () => void;
  onPlaybookUpdated: (playbook: PlaybookConfig) => void;
  onTriggerReplay: (scenarioIdOrAlias: string) => Promise<CatalystCard | null>;
  onForwardedNews: (text: string, sourceLabel: string) => Promise<CatalystCard | null>;
  onFlattenAll: () => Promise<ExecutionReceipt[]>;
  getPositions: () => Promise<PositionSummary[]>;
  getStatusSummary: () => Promise<string>;
}

interface TgUpdate {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number };
    text?: string;
    caption?: string;
    forward_from_chat?: { title?: string; username?: string };
  };
  callback_query?: {
    id: string;
    data?: string;
    message?: { chat: { id: number } };
  };
}

export class TelegramService {
  private store: TapeEarStore;
  private callbacks: TelegramCallbacks;
  private running = false;
  private offset = 0;
  private botUsername: string | undefined;
  private connected = false;
  private pollAbort: AbortController | null = null;

  constructor(store: TapeEarStore, callbacks: TelegramCallbacks) {
    this.store = store;
    this.callbacks = callbacks;
  }

  public isConnected(): boolean {
    return this.connected;
  }

  public getBotUsername(): string | undefined {
    return this.botUsername;
  }

  public async start(): Promise<void> {
    const token = this.store.getSecrets().telegramBotToken;
    if (!token) {
      this.connected = false;
      this.botUsername = undefined;
      return;
    }
    if (this.running) return;
    this.running = true;

    try {
      const meRes = await fetch(`https://api.telegram.org/bot${token}/getMe`, {
        signal: AbortSignal.timeout(8000),
      });
      if (meRes.ok) {
        const data = (await meRes.json()) as { ok: boolean; result?: { username?: string } };
        if (data.ok) {
          this.connected = true;
          this.botUsername = data.result?.username;
          this.callbacks.onStatusChanged?.();
        }
      }
    } catch {
      this.connected = false;
    }

    void this.pollLoop();
  }

  public stop(): void {
    this.running = false;
    if (this.pollAbort) {
      this.pollAbort.abort();
      this.pollAbort = null;
    }
  }

  public async restart(): Promise<void> {
    this.stop();
    this.connected = false;
    this.botUsername = undefined;
    await this.start();
  }

  private async pollLoop(): Promise<void> {
    while (this.running) {
      const token = this.store.getSecrets().telegramBotToken;
      if (!token) {
        this.running = false;
        this.connected = false;
        return;
      }

      try {
        this.pollAbort = new AbortController();
        const res = await fetch(
          `https://api.telegram.org/bot${token}/getUpdates?offset=${this.offset}&timeout=20`,
          { signal: this.pollAbort.signal }
        );
        if (!res.ok) {
          await new Promise((r) => setTimeout(r, 3000));
          continue;
        }
        const data = (await res.json()) as { ok: boolean; result?: TgUpdate[] };
        this.connected = true;
        for (const upd of data.result || []) {
          this.offset = upd.update_id + 1;
          await this.handleUpdate(upd);
        }
      } catch {
        if (!this.running) break;
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  }

  private async callBotApi(method: string, payload: Record<string, unknown>): Promise<boolean> {
    const token = this.store.getSecrets().telegramBotToken;
    if (!token) return false;
    try {
      const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  public async sendMessage(
    text: string,
    inlineKeyboard?: Array<Array<{ text: string; callback_data: string }>>
  ): Promise<boolean> {
    const chatId = this.store.getTelegramChatId();
    if (!chatId) return false;
    return this.callBotApi('sendMessage', {
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      reply_markup: inlineKeyboard ? { inline_keyboard: inlineKeyboard } : undefined,
    });
  }

  public async sendCatalystAlert(card: CatalystCard): Promise<boolean> {
    if (!this.store.getPlaybook().autoBroadcastTelegram) return false;
    const stockLine = card.stockBenchmarkSymbol
      ? `\n📈 <b>Stock Benchmark:</b> ${card.stockBenchmarkSymbol}`
      : '';
    const msg =
      `⚡ <b>TapeEar Catalyst Detected</b> [${card.timing}]\n` +
      `🎙 <b>Source:</b> ${card.sourceLabel}\n` +
      `💬 <i>"${card.quote}"</i>\n` +
      `🎯 <b>Signal:</b> ${card.suggestedSide} $${card.suggestedNotionalUsd} ${card.primarySymbol} (${card.direction})${stockLine}\n` +
      `📊 <b>60s Move:</b> ${card.movePctAtDetection >= 0 ? '+' : ''}${card.movePctAtDetection}%`;

    return this.sendMessage(msg, [
      [
        { text: '🛑 Kill Switch ON', callback_data: 'kill_switch_on' },
        { text: '⚡ Flatten All', callback_data: 'flatten_all' },
      ],
    ]);
  }

  public async sendExecutionReceipt(receipt: ExecutionReceipt): Promise<boolean> {
    const icon = receipt.status === 'FILLED' ? '✅' : receipt.status === 'ABORTED' ? '🛑' : '⚠️';
    const quotePart = receipt.quoteContext ? `\n💬 <b>Catalyst:</b> <i>"${receipt.quoteContext}"</i>` : '';
    const msg =
      `${icon} <b>TapeEar Order ${receipt.status}</b>\n` +
      `• <b>Action:</b> ${receipt.side} ${receipt.symbol}\n` +
      `• <b>Qty:</b> ${receipt.executedQty} @ $${receipt.avgPrice.toLocaleString('en-US')}\n` +
      `• <b>Notional:</b> $${receipt.notionalUsd.toFixed(2)} (${receipt.venue})\n` +
      `• <b>Order ID:</b> <code>${receipt.orderId}</code>${quotePart}`;

    return this.sendMessage(msg, [
      [
        { text: '⚡ Flatten All Positions', callback_data: 'flatten_all' },
        { text: '🛑 Toggle Kill Switch', callback_data: 'kill_switch_on' },
      ],
    ]);
  }

  private async handleUpdate(upd: TgUpdate): Promise<void> {
    if (upd.callback_query) {
      const cq = upd.callback_query;
      const chatId = cq.message?.chat?.id ? String(cq.message.chat.id) : this.store.getTelegramChatId();
      if (chatId) this.store.setTelegramChatId(chatId);

      await this.callBotApi('answerCallbackQuery', { callback_query_id: cq.id });

      if (cq.data === 'flatten_all') {
        const res = await this.callbacks.onFlattenAll();
        await this.sendMessage(
          res.length
            ? `⚡ Flattened ${res.length} position(s).`
            : 'ℹ️ No open positions to flatten.'
        );
      } else if (cq.data === 'kill_switch_on') {
        const pb = this.store.setPlaybook({ killSwitchActive: true });
        this.callbacks.onPlaybookUpdated(pb);
        await this.sendMessage('🛑 <b>Emergency Kill-Switch ACTIVATED.</b> All glass orders blocked.');
      } else if (cq.data === 'kill_switch_off') {
        const pb = this.store.setPlaybook({ killSwitchActive: false });
        this.callbacks.onPlaybookUpdated(pb);
        await this.sendMessage('🟢 <b>Kill-Switch RESUMED.</b> Orders allowed within risk caps.');
      } else if (cq.data === 'replay_fomc') {
        await this.callbacks.onTriggerReplay('fomc_dovish_cut');
      }
      return;
    }

    const msg = upd.message;
    if (!msg) return;
    const chatId = String(msg.chat.id);
    const text = (msg.text || msg.caption || '').trim();
    if (!text) return;

    if (text.startsWith('/start')) {
      this.store.setTelegramChatId(chatId);
      const code = this.store.getPairCode();
      await this.callBotApi('sendMessage', {
        chat_id: chatId,
        parse_mode: 'HTML',
        text:
          `👋 <b>Welcome to TapeEar G2 Copilot</b>\n\n` +
          `Pair your glasses with:\n<code>/pair ${code}</code>\n\n` +
          `<b>Commands:</b>\n` +
          `• <code>/playbook max=1000 size=500</code> — Set risk limits\n` +
          `• <code>/replay fomc</code> | <code>nvda</code> | <code>cpi</code> | <code>eth</code> — Push live catalyst\n` +
          `• <code>/positions</code> — View open positions & PnL\n` +
          `• <code>/flatten</code> — Close all positions\n` +
          `• <code>/kill</code> / <code>/resume</code> — Emergency risk switch\n\n` +
          `💡 <i>Forward any breaking financial news message here to analyze and push directly to your Even G2 HUD!</i>`,
      });
      return;
    }

    if (text.startsWith('/pair')) {
      const arg = text.split(/\s+/)[1]?.trim();
      const expected = this.store.getPairCode();
      if (arg === expected) {
        this.store.setTelegramChatId(chatId);
        this.store.setPaired(true);
        this.callbacks.onPairSuccess();
        await this.sendMessage(
          `✅ <b>Even G2 Paired!</b>\nYour HUD is now linked to this Telegram chat.`,
          [[{ text: '🎙 Trigger FOMC Demo', callback_data: 'replay_fomc' }]]
        );
      } else {
        await this.callBotApi('sendMessage', {
          chat_id: chatId,
          text: `❌ Invalid pair code. Check your G2 display or Companion Deck (expected 6 digits).`,
        });
      }
      return;
    }

    this.store.setTelegramChatId(chatId);

    if (text.startsWith('/status')) {
      const summary = await this.callbacks.getStatusSummary();
      await this.sendMessage(summary);
      return;
    }

    if (text.startsWith('/positions')) {
      const positions = await this.callbacks.getPositions();
      if (positions.length === 0) {
        await this.sendMessage('ℹ️ No open positions.');
      } else {
        const lines = positions.map(
          (p) =>
            `• <b>${p.symbol}</b>: ${p.quantity} @ $${p.avgEntryPrice} → $${p.currentPrice} (<b>${p.unrealizedPnlUsd >= 0 ? '+' : ''}$${p.unrealizedPnlUsd}</b>)`
        );
        await this.sendMessage(`📊 <b>Open Positions</b>\n${lines.join('\n')}`, [
          [{ text: '⚡ Flatten All', callback_data: 'flatten_all' }],
        ]);
      }
      return;
    }

    if (text.startsWith('/playbook')) {
      const maxMatch = text.match(/max=(\d+)/i);
      const sizeMatch = text.match(/size=(\d+)/i);
      const update: Partial<PlaybookConfig> = {};
      if (maxMatch) update.maxOrderUsd = Math.min(2500, Math.max(10, Number(maxMatch[1])));
      if (sizeMatch) update.defaultOrderUsd = Math.min(2500, Math.max(10, Number(sizeMatch[1])));
      const pb = this.store.setPlaybook(update);
      this.callbacks.onPlaybookUpdated(pb);
      await this.sendMessage(
        `🛡️ <b>Playbook Updated</b>\n• Max Risk Cap: $${pb.maxOrderUsd}\n• Default Order: $${pb.defaultOrderUsd}\n• Dovish Asset: ${pb.dovishAsset}`
      );
      return;
    }

    if (text.startsWith('/kill')) {
      const pb = this.store.setPlaybook({ killSwitchActive: true });
      this.callbacks.onPlaybookUpdated(pb);
      await this.sendMessage('🛑 <b>Emergency Kill-Switch ACTIVATED.</b>', [
        [{ text: '🟢 Resume Trading', callback_data: 'kill_switch_off' }],
      ]);
      return;
    }

    if (text.startsWith('/resume')) {
      const pb = this.store.setPlaybook({ killSwitchActive: false });
      this.callbacks.onPlaybookUpdated(pb);
      await this.sendMessage('🟢 <b>Kill-Switch RESUMED.</b>');
      return;
    }

    if (text.startsWith('/flatten')) {
      const res = await this.callbacks.onFlattenAll();
      await this.sendMessage(
        res.length ? `⚡ Flattened ${res.length} position(s).` : 'ℹ️ No open positions.'
      );
      return;
    }

    if (text.startsWith('/replay')) {
      const arg = text.split(/\s+/)[1] || 'fomc';
      const card = await this.callbacks.onTriggerReplay(arg);
      if (!card) {
        await this.sendMessage('❌ Unknown replay scenario. Try: fomc, nvda, cpi, eth');
      }
      return;
    }

    // Any forwarded/breaking financial news message sent directly to the bot
    if (!text.startsWith('/')) {
      const source = msg.forward_from_chat?.title
        ? `TG · ${msg.forward_from_chat.title.slice(0, 14)}`
        : 'TG BREAKING';
      const card = await this.callbacks.onForwardedNews(text, source);
      if (!card) {
        await this.sendMessage(
          'ℹ️ Message received, no strong market catalyst detected. Try forwarding a macro/earnings wire or run <code>/replay nvda</code>.'
        );
      }
    }
  }
}
