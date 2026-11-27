import WebSocket from 'ws';
import {
  ALLOWED_CRYPTO_SYMBOLS,
  MarketTick,
  TRACKED_STOCK_SYMBOLS,
} from '@tapeear/shared';

interface PricePoint {
  ts: number;
  price: number;
}

const SEEDED_CRYPTO: Record<string, { price: number; changePct24h: number }> = {
  BTCUSDT: { price: 95120, changePct24h: 1.85 },
  ETHUSDT: { price: 3425, changePct24h: 2.12 },
  SOLUSDT: { price: 218.4, changePct24h: 3.4 },
  BNBUSDT: { price: 642.5, changePct24h: 0.95 },
};

const SEEDED_STOCKS: Record<string, { price: number; changePct24h: number; epsEstimate?: number }> = {
  NVDA: { price: 142.8, changePct24h: 1.15, epsEstimate: 0.75 },
  AAPL: { price: 234.5, changePct24h: 0.42, epsEstimate: 2.35 },
  TSLA: { price: 338.2, changePct24h: -0.65, epsEstimate: 0.72 },
  COIN: { price: 312.4, changePct24h: 2.85, epsEstimate: 1.65 },
  MSTR: { price: 389.1, changePct24h: 4.1, epsEstimate: -0.12 },
};

export class MarketFeedService {
  private ticks = new Map<string, MarketTick>();
  private history = new Map<string, PricePoint[]>();
  private ws: WebSocket | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private stockTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private onTickCallback?: () => void;
  private getFinnhubKey: () => string;

  constructor(getFinnhubKey: () => string, onTick?: () => void) {
    this.getFinnhubKey = getFinnhubKey;
    this.onTickCallback = onTick;
    this.seedInitialTicks();
  }

  private seedInitialTicks(): void {
    const now = Date.now();
    for (const sym of ALLOWED_CRYPTO_SYMBOLS) {
      const base = SEEDED_CRYPTO[sym];
      this.ticks.set(sym, {
        symbol: sym,
        assetClass: 'crypto',
        price: base.price,
        changePct24h: base.changePct24h,
        moveWindowPct60s: 0.08,
        updatedAt: now,
        source: 'seeded',
      });
      this.history.set(sym, [{ ts: now, price: base.price }]);
    }

    for (const sym of TRACKED_STOCK_SYMBOLS) {
      const base = SEEDED_STOCKS[sym];
      this.ticks.set(sym, {
        symbol: sym,
        assetClass: 'stock',
        price: base.price,
        changePct24h: base.changePct24h,
        moveWindowPct60s: 0.05,
        updatedAt: now,
        source: 'seeded',
        epsEstimate: base.epsEstimate,
      });
      this.history.set(sym, [{ ts: now, price: base.price }]);
    }
  }

  public start(): void {
    this.stopped = false;
    void this.fetchBinanceSnapshot();
    void this.fetchStocksSnapshot();
    this.connectBinanceWs();
    this.stockTimer = setInterval(() => {
      if (!this.stopped) {
        void this.fetchStocksSnapshot();
      }
    }, 25000);
    this.stockTimer.unref();
  }

  public stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.stockTimer) {
      clearInterval(this.stockTimer);
      this.stockTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.removeAllListeners();
        this.ws.terminate();
      } catch {
        // ignore close error
      }
      this.ws = null;
    }
  }

  private updateTick(
    symbol: string,
    assetClass: 'crypto' | 'stock',
    price: number,
    changePct24h: number,
    source: string,
    epsEstimate?: number
  ): void {
    if (!Number.isFinite(price) || price <= 0) return;
    const now = Date.now();
    const pts = this.history.get(symbol) ?? [];
    pts.push({ ts: now, price });
    const cutoff = now - 60_000;
    const pruned = pts.filter((p) => p.ts >= cutoff);
    this.history.set(symbol, pruned);

    const oldest = pruned[0]?.price ?? price;
    const moveWindowPct60s = oldest > 0 ? ((price - oldest) / oldest) * 100 : 0;

    const prev = this.ticks.get(symbol);
    this.ticks.set(symbol, {
      symbol,
      assetClass,
      price,
      changePct24h: Number(changePct24h.toFixed(2)),
      moveWindowPct60s: Number(moveWindowPct60s.toFixed(3)),
      updatedAt: now,
      source,
      epsEstimate: epsEstimate ?? prev?.epsEstimate,
      epsActual: prev?.epsActual,
    });
  }

  public async fetchBinanceSnapshot(): Promise<void> {
    try {
      const symbolsParam = encodeURIComponent(JSON.stringify([...ALLOWED_CRYPTO_SYMBOLS]));
      const url = `https://data-api.binance.vision/api/v3/ticker/24hr?symbols=${symbolsParam}`;
      const res = await fetch(url, {
        signal: AbortSignal.timeout(5000),
        headers: { 'User-Agent': 'TapeEar/1.0' },
      });
      if (!res.ok) return;
      const rows = (await res.json()) as Array<{
        symbol: string;
        lastPrice: string;
        priceChangePercent: string;
      }>;
      for (const row of rows) {
        const price = Number(row.lastPrice);
        const pct = Number(row.priceChangePercent);
        this.updateTick(row.symbol, 'crypto', price, pct, 'binance.vision');
      }
      this.onTickCallback?.();
    } catch {
      // keep seeded/last-known prices cleanly
    }
  }

  private connectBinanceWs(): void {
    if (this.stopped) return;
    const streams = ALLOWED_CRYPTO_SYMBOLS.map((s) => `${s.toLowerCase()}@miniTicker`).join('/');
    const wsUrl = `wss://data-stream.binance.vision/stream?streams=${streams}`;

    try {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      ws.on('message', (raw) => {
        try {
          const parsed = JSON.parse(raw.toString()) as {
            data?: { s?: string; c?: string; o?: string };
          };
          const d = parsed.data;
          if (!d?.s || !d.c) return;
          const closePrice = Number(d.c);
          const openPrice = Number(d.o);
          const pct = openPrice > 0 ? ((closePrice - openPrice) / openPrice) * 100 : 0;
          this.updateTick(d.s, 'crypto', closePrice, pct, 'binance.vision-ws');
          this.onTickCallback?.();
        } catch {
          // ignore malformed ticker frame
        }
      });

      ws.on('error', () => {
        // handled by close listener
      });

      ws.on('close', () => {
        if (!this.stopped) {
          this.reconnectTimer = setTimeout(() => this.connectBinanceWs(), 4000);
          this.reconnectTimer.unref();
        }
      });
    } catch {
      if (!this.stopped) {
        this.reconnectTimer = setTimeout(() => this.connectBinanceWs(), 5000);
        this.reconnectTimer.unref();
      }
    }
  }

  public async fetchStocksSnapshot(): Promise<void> {
    const finnhubKey = this.getFinnhubKey();
    await Promise.all(
      TRACKED_STOCK_SYMBOLS.map(async (sym) => {
        if (finnhubKey) {
          const ok = await this.fetchFinnhubStock(sym, finnhubKey);
          if (ok) return;
        }
        await this.fetchYahooStock(sym);
      })
    );
    this.onTickCallback?.();
  }

  private async fetchFinnhubStock(symbol: string, apiKey: string): Promise<boolean> {
    try {
      const res = await fetch(
        `https://finnhub.io/api/v1/quote?symbol=${symbol}&token=${encodeURIComponent(apiKey)}`,
        { signal: AbortSignal.timeout(4500) }
      );
      if (!res.ok) return false;
      const data = (await res.json()) as { c?: number; dp?: number };
      if (!data.c || data.c <= 0) return false;
      this.updateTick(symbol, 'stock', data.c, data.dp ?? 0, 'finnhub');
      return true;
    } catch {
      return false;
    }
  }

  private async fetchYahooStock(symbol: string): Promise<boolean> {
    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?interval=1m&range=1d`;
      const res = await fetch(url, {
        signal: AbortSignal.timeout(4500),
        headers: { 'User-Agent': 'TapeEar/1.0' },
      });
      if (!res.ok) return false;
      const json = (await res.json()) as {
        chart?: {
          result?: Array<{
            meta?: { regularMarketPrice?: number; chartPreviousClose?: number };
          }>;
        };
      };
      const meta = json.chart?.result?.[0]?.meta;
      const price = meta?.regularMarketPrice;
      const prevClose = meta?.chartPreviousClose;
      if (!price || price <= 0) return false;
      const pct = prevClose && prevClose > 0 ? ((price - prevClose) / prevClose) * 100 : 0;
      this.updateTick(symbol, 'stock', price, pct, 'yahoo-finance');
      return true;
    } catch {
      return false;
    }
  }

  public getCryptoTicks(): MarketTick[] {
    return ALLOWED_CRYPTO_SYMBOLS.map((s) => this.ticks.get(s)!).filter(Boolean);
  }

  public getStockTicks(): MarketTick[] {
    return TRACKED_STOCK_SYMBOLS.map((s) => this.ticks.get(s)!).filter(Boolean);
  }

  public getAllTicks(): MarketTick[] {
    return [...this.getCryptoTicks(), ...this.getStockTicks()];
  }

  public getTick(symbol: string): MarketTick | undefined {
    return this.ticks.get(symbol);
  }

  public getPriceMap(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [k, v] of this.ticks.entries()) {
      out[k] = v.price;
    }
    return out;
  }
}
