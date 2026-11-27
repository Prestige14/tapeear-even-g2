import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  ALLOWED_CRYPTO_SYMBOLS,
  CatalystCard,
  ConfigFlags,
  ExecutionReceipt,
  OrderProposal,
  PlaybookConfig,
  PlaybookConfigSchema,
} from '@tapeear/shared';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface StoredPaperPosition {
  symbol: string;
  quantity: number;
  avgEntryPrice: number;
  stopLossPrice: number;
  takeProfitPrice: number;
  updatedAt: number;
}

export interface RuntimeSecrets {
  groqApiKey: string;
  openRouterApiKey: string;
  binanceTestnetKey: string;
  binanceTestnetSecret: string;
  finnhubApiKey: string;
  telegramBotToken: string;
}

export class TapeEarStore {
  private db: DatabaseSync;

  constructor(dbPath?: string) {
    const resolvedPath =
      dbPath ||
      process.env.TAPEEAR_DB_PATH ||
      path.resolve(__dirname, '../../data/tapeear.sqlite');

    if (resolvedPath !== ':memory:') {
      fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
    }

    this.db = new DatabaseSync(resolvedPath);
    this.initSchema();
    this.seedDefaults();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS kv_config (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS paper_balances (
        asset TEXT PRIMARY KEY,
        amount REAL NOT NULL
      );

      CREATE TABLE IF NOT EXISTS paper_positions (
        symbol TEXT PRIMARY KEY,
        quantity REAL NOT NULL,
        avg_entry_price REAL NOT NULL,
        stop_loss_price REAL NOT NULL,
        take_profit_price REAL NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS catalysts (
        id TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS proposals (
        id TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS receipts (
        id TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        timestamp INTEGER NOT NULL
      );
    `);
  }

  private seedDefaults(): void {
    if (this.getKv('pair_code') === null) {
      const code = String(Math.floor(100000 + Math.random() * 900000));
      this.setKv('pair_code', code);
    }
    if (this.getKv('paired') === null) {
      this.setKv('paired', 'false');
    }
    if (this.getKv('radar_active') === null) {
      this.setKv('radar_active', 'true');
    }
    if (this.getKv('playbook') === null) {
      this.setKv('playbook', JSON.stringify(PlaybookConfigSchema.parse({})));
    }

    const usdtRow = this.db
      .prepare('SELECT amount FROM paper_balances WHERE asset = ?')
      .get('USDT') as { amount: number } | undefined;

    if (!usdtRow) {
      this.seedStarterPortfolio();
    }
  }

  public seedStarterPortfolio(prices?: Record<string, number>): void {
    const btcPrice = prices?.BTCUSDT ?? 95000;
    const ethPrice = prices?.ETHUSDT ?? 3400;
    const solPrice = prices?.SOLUSDT ?? 215;

    this.db.exec('DELETE FROM paper_balances; DELETE FROM paper_positions;');

    const insertBal = this.db.prepare(
      'INSERT INTO paper_balances (asset, amount) VALUES (?, ?)'
    );
    insertBal.run('USDT', 10000);
    insertBal.run('BTC', 0.05);
    insertBal.run('ETH', 0.5);
    insertBal.run('SOL', 5);
    insertBal.run('BNB', 2);

    const now = Date.now();
    const insertPos = this.db.prepare(`
      INSERT INTO paper_positions (symbol, quantity, avg_entry_price, stop_loss_price, take_profit_price, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    insertPos.run('BTCUSDT', 0.05, btcPrice * 0.992, btcPrice * 0.972, btcPrice * 1.04, now);
    insertPos.run('ETHUSDT', 0.5, ethPrice * 0.995, ethPrice * 0.975, ethPrice * 1.045, now);
    insertPos.run('SOLUSDT', 5, solPrice * 0.99, solPrice * 0.97, solPrice * 1.05, now);
  }

  public resetDemoState(prices?: Record<string, number>): void {
    this.db.exec('DELETE FROM catalysts; DELETE FROM proposals; DELETE FROM receipts;');
    this.setKv('last_transcript', '');
    this.setKv('active_catalyst_id', '');
    this.setKv('pending_proposal_id', '');
    const playbook = this.getPlaybook();
    this.setPlaybook({ ...playbook, killSwitchActive: false });
    this.seedStarterPortfolio(prices);
  }

  public getKv(key: string): string | null {
    const row = this.db
      .prepare('SELECT value FROM kv_config WHERE key = ?')
      .get(key) as { value: string } | undefined;
    return row ? row.value : null;
  }

  public setKv(key: string, value: string): void {
    this.db
      .prepare(
        'INSERT INTO kv_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      )
      .run(key, value);
  }

  public getPairCode(): string {
    return this.getKv('pair_code') || '482910';
  }

  public regeneratePairCode(): string {
    const code = String(Math.floor(100000 + Math.random() * 900000));
    this.setKv('pair_code', code);
    return code;
  }

  public isPaired(): boolean {
    return this.getKv('paired') === 'true';
  }

  public setPaired(paired: boolean): void {
    this.setKv('paired', paired ? 'true' : 'false');
  }

  public isRadarActive(): boolean {
    return this.getKv('radar_active') !== 'false';
  }

  public setRadarActive(active: boolean): void {
    this.setKv('radar_active', active ? 'true' : 'false');
  }

  public getTelegramChatId(): string | null {
    const val = this.getKv('telegram_chat_id');
    return val && val.trim() ? val.trim() : null;
  }

  public setTelegramChatId(chatId: string): void {
    this.setKv('telegram_chat_id', chatId);
  }

  public getLastTranscript(): string | undefined {
    const val = this.getKv('last_transcript');
    return val && val.trim() ? val : undefined;
  }

  public setLastTranscript(text: string): void {
    this.setKv('last_transcript', text);
  }

  public getPlaybook(): PlaybookConfig {
    const raw = this.getKv('playbook');
    if (!raw) return PlaybookConfigSchema.parse({});
    try {
      return PlaybookConfigSchema.parse(JSON.parse(raw));
    } catch {
      return PlaybookConfigSchema.parse({});
    }
  }

  public setPlaybook(partial: Partial<PlaybookConfig>): PlaybookConfig {
    const merged = PlaybookConfigSchema.parse({
      ...this.getPlaybook(),
      ...partial,
    });
    this.setKv('playbook', JSON.stringify(merged));
    return merged;
  }

  public getSecrets(): RuntimeSecrets {
    return {
      groqApiKey: (this.getKv('secret_groq') || process.env.GROQ_API_KEY || '').trim(),
      openRouterApiKey: (this.getKv('secret_openrouter') || process.env.OPENROUTER_API_KEY || '').trim(),
      binanceTestnetKey: (this.getKv('secret_binance_key') || process.env.BINANCE_TESTNET_API_KEY || '').trim(),
      binanceTestnetSecret: (this.getKv('secret_binance_secret') || process.env.BINANCE_TESTNET_API_SECRET || '').trim(),
      finnhubApiKey: (this.getKv('secret_finnhub') || process.env.FINNHUB_API_KEY || '').trim(),
      telegramBotToken: (this.getKv('secret_telegram') || process.env.TELEGRAM_BOT_TOKEN || '').trim(),
    };
  }

  public updateSecrets(partial: Partial<RuntimeSecrets>): void {
    if (partial.groqApiKey !== undefined) this.setKv('secret_groq', partial.groqApiKey.trim());
    if (partial.openRouterApiKey !== undefined) this.setKv('secret_openrouter', partial.openRouterApiKey.trim());
    if (partial.binanceTestnetKey !== undefined) this.setKv('secret_binance_key', partial.binanceTestnetKey.trim());
    if (partial.binanceTestnetSecret !== undefined) this.setKv('secret_binance_secret', partial.binanceTestnetSecret.trim());
    if (partial.finnhubApiKey !== undefined) this.setKv('secret_finnhub', partial.finnhubApiKey.trim());
    if (partial.telegramBotToken !== undefined) this.setKv('secret_telegram', partial.telegramBotToken.trim());
  }

  public getConfigFlags(): ConfigFlags {
    const s = this.getSecrets();
    return {
      hasGroqKey: Boolean(s.groqApiKey),
      hasOpenRouterKey: Boolean(s.openRouterApiKey),
      hasBinanceTestnetKey: Boolean(s.binanceTestnetKey && s.binanceTestnetSecret),
      hasFinnhubKey: Boolean(s.finnhubApiKey),
      hasTelegramToken: Boolean(s.telegramBotToken),
    };
  }

  public getPaperBalance(asset: string): number {
    const row = this.db
      .prepare('SELECT amount FROM paper_balances WHERE asset = ?')
      .get(asset.toUpperCase()) as { amount: number } | undefined;
    return row ? row.amount : 0;
  }

  public setPaperBalance(asset: string, amount: number): void {
    this.db
      .prepare(
        'INSERT INTO paper_balances (asset, amount) VALUES (?, ?) ON CONFLICT(asset) DO UPDATE SET amount = excluded.amount'
      )
      .run(asset.toUpperCase(), Math.max(0, amount));
  }

  public getPaperPositions(): StoredPaperPosition[] {
    const rows = this.db
      .prepare(
        'SELECT symbol, quantity, avg_entry_price, stop_loss_price, take_profit_price, updated_at FROM paper_positions WHERE quantity > 0.000001 ORDER BY updated_at DESC'
      )
      .all() as Array<{
      symbol: string;
      quantity: number;
      avg_entry_price: number;
      stop_loss_price: number;
      take_profit_price: number;
      updated_at: number;
    }>;

    return rows.map((r) => ({
      symbol: r.symbol,
      quantity: r.quantity,
      avgEntryPrice: r.avg_entry_price,
      stopLossPrice: r.stop_loss_price,
      takeProfitPrice: r.take_profit_price,
      updatedAt: r.updated_at,
    }));
  }

  public getPaperPosition(symbol: string): StoredPaperPosition | null {
    const row = this.db
      .prepare(
        'SELECT symbol, quantity, avg_entry_price, stop_loss_price, take_profit_price, updated_at FROM paper_positions WHERE symbol = ?'
      )
      .get(symbol) as
      | {
          symbol: string;
          quantity: number;
          avg_entry_price: number;
          stop_loss_price: number;
          take_profit_price: number;
          updated_at: number;
        }
      | undefined;

    if (!row || row.quantity <= 0.000001) return null;
    return {
      symbol: row.symbol,
      quantity: row.quantity,
      avgEntryPrice: row.avg_entry_price,
      stopLossPrice: row.stop_loss_price,
      takeProfitPrice: row.take_profit_price,
      updatedAt: row.updated_at,
    };
  }

  public upsertPaperPosition(pos: StoredPaperPosition): void {
    if (pos.quantity <= 0.000001) {
      this.db.prepare('DELETE FROM paper_positions WHERE symbol = ?').run(pos.symbol);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO paper_positions (symbol, quantity, avg_entry_price, stop_loss_price, take_profit_price, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(symbol) DO UPDATE SET
           quantity = excluded.quantity,
           avg_entry_price = excluded.avg_entry_price,
           stop_loss_price = excluded.stop_loss_price,
           take_profit_price = excluded.take_profit_price,
           updated_at = excluded.updated_at`
      )
      .run(
        pos.symbol,
        pos.quantity,
        pos.avgEntryPrice,
        pos.stopLossPrice,
        pos.takeProfitPrice,
        pos.updatedAt
      );
  }

  public clearAllPaperPositions(): void {
    this.db.exec('DELETE FROM paper_positions');
    for (const sym of ALLOWED_CRYPTO_SYMBOLS) {
      this.setPaperBalance(sym.replace('USDT', ''), 0);
    }
  }

  public saveCatalyst(card: CatalystCard): void {
    this.db
      .prepare('INSERT OR REPLACE INTO catalysts (id, data, created_at) VALUES (?, ?, ?)')
      .run(card.id, JSON.stringify(card), card.createdAt);
    this.setKv('active_catalyst_id', card.id);
  }

  public getActiveCatalyst(): CatalystCard | null {
    const id = this.getKv('active_catalyst_id');
    if (!id) return null;
    const row = this.db.prepare('SELECT data FROM catalysts WHERE id = ?').get(id) as
      | { data: string }
      | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.data) as CatalystCard;
    } catch {
      return null;
    }
  }

  public clearActiveCatalyst(): void {
    this.setKv('active_catalyst_id', '');
  }

  public saveProposal(proposal: OrderProposal): void {
    this.db
      .prepare('INSERT OR REPLACE INTO proposals (id, data, created_at) VALUES (?, ?, ?)')
      .run(proposal.id, JSON.stringify(proposal), proposal.createdAt);
    this.setKv('pending_proposal_id', proposal.id);
  }

  public getProposal(id: string): OrderProposal | null {
    const row = this.db.prepare('SELECT data FROM proposals WHERE id = ?').get(id) as
      | { data: string }
      | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.data) as OrderProposal;
    } catch {
      return null;
    }
  }

  public getPendingProposal(): OrderProposal | null {
    const id = this.getKv('pending_proposal_id');
    if (!id) return null;
    const prop = this.getProposal(id);
    if (!prop || Date.now() > prop.expiresAt) {
      this.setKv('pending_proposal_id', '');
      return null;
    }
    return prop;
  }

  public clearPendingProposal(): void {
    this.setKv('pending_proposal_id', '');
  }

  public saveReceipt(receipt: ExecutionReceipt): void {
    this.db
      .prepare('INSERT OR REPLACE INTO receipts (id, data, timestamp) VALUES (?, ?, ?)')
      .run(receipt.id, JSON.stringify(receipt), receipt.timestamp);
  }

  public getRecentReceipts(limit = 15): ExecutionReceipt[] {
    const rows = this.db
      .prepare('SELECT data FROM receipts ORDER BY timestamp DESC LIMIT ?')
      .all(limit) as Array<{ data: string }>;
    return rows
      .map((r) => {
        try {
          return JSON.parse(r.data) as ExecutionReceipt;
        } catch {
          return null;
        }
      })
      .filter((x): x is ExecutionReceipt => x !== null);
  }

  public getLastFilledReceipt(): ExecutionReceipt | null {
    const recent = this.getRecentReceipts(20);
    return recent.find((r) => r.status === 'FILLED') ?? null;
  }

  public close(): void {
    this.db.close();
  }
}
