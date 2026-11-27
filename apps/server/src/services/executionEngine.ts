import crypto from 'node:crypto';
import {
  ALLOWED_CRYPTO_SYMBOLS,
  AllowedCryptoSymbol,
  ExecutionReceipt,
  OrderProposal,
  PositionSummary,
} from '@tapeear/shared';
import { TapeEarStore } from '../db/store.js';
import { roundOrderQuantity } from './riskGuard.js';

export const BINANCE_SPOT_TESTNET_BASE = 'https://testnet.binance.vision';

interface BinanceAccountResponse {
  balances: Array<{ asset: string; free: string; locked: string }>;
}

interface BinanceOrderResponse {
  orderId: number;
  status: string;
  executedQty: string;
  cummulativeQuoteQty: string;
  fills?: Array<{ price: string; qty: string }>;
}

function signQuery(params: Record<string, string | number>, secret: string): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    qs.append(k, String(v));
  }
  const queryString = qs.toString();
  const signature = crypto.createHmac('sha256', secret).update(queryString).digest('hex');
  return `${queryString}&signature=${signature}`;
}

export async function fetchBinanceTestnetBalances(
  apiKey: string,
  apiSecret: string
): Promise<Record<string, number> | null> {
  if (!apiKey || !apiSecret) return null;
  if (BINANCE_SPOT_TESTNET_BASE !== 'https://testnet.binance.vision') {
    throw new Error('Safety lock violated: non-testnet URL rejected');
  }

  try {
    const signed = signQuery({ timestamp: Date.now(), recvWindow: 5000 }, apiSecret);
    const res = await fetch(`${BINANCE_SPOT_TESTNET_BASE}/api/v3/account?${signed}`, {
      headers: { 'X-MBX-APIKEY': apiKey },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as BinanceAccountResponse;
    const map: Record<string, number> = {};
    for (const b of data.balances || []) {
      map[b.asset] = Number(b.free) || 0;
    }
    return map;
  } catch {
    return null;
  }
}

export class ExecutionEngine {
  private store: TapeEarStore;

  constructor(store: TapeEarStore) {
    this.store = store;
  }

  public getVenue(): 'BINANCE_SPOT_TESTNET' | 'LIVE_PAPER' {
    const flags = this.store.getConfigFlags();
    return flags.hasBinanceTestnetKey ? 'BINANCE_SPOT_TESTNET' : 'LIVE_PAPER';
  }

  public async getAccountSnapshot(
    prices: Record<string, number>
  ): Promise<{ usdtBalance: number; assetBalances: Record<string, number>; positions: PositionSummary[] }> {
    const secrets = this.store.getSecrets();
    if (secrets.binanceTestnetKey && secrets.binanceTestnetSecret) {
      const liveBalances = await fetchBinanceTestnetBalances(
        secrets.binanceTestnetKey,
        secrets.binanceTestnetSecret
      );
      if (liveBalances) {
        const paperMap = new Map(this.store.getPaperPositions().map((p) => [p.symbol, p]));
        const positions: PositionSummary[] = [];
        for (const sym of ALLOWED_CRYPTO_SYMBOLS) {
          const base = sym.replace('USDT', '');
          const qty = liveBalances[base] ?? 0;
          if (qty <= 0.00001) continue;
          const currentPrice = prices[sym] || 1;
          const ref = paperMap.get(sym);
          const avgEntry = ref?.avgEntryPrice ?? currentPrice;
          const pnlUsd = (currentPrice - avgEntry) * qty;
          const pnlPct = avgEntry > 0 ? ((currentPrice - avgEntry) / avgEntry) * 100 : 0;
          positions.push({
            symbol: sym,
            quantity: Number(qty.toFixed(5)),
            avgEntryPrice: Number(avgEntry.toFixed(2)),
            currentPrice: Number(currentPrice.toFixed(2)),
            unrealizedPnlUsd: Number(pnlUsd.toFixed(2)),
            unrealizedPnlPct: Number(pnlPct.toFixed(2)),
            stopLossPrice: Number((avgEntry * 0.98).toFixed(2)),
            takeProfitPrice: Number((avgEntry * 1.045).toFixed(2)),
          });
        }
        return {
          usdtBalance: Number((liveBalances.USDT ?? 0).toFixed(2)),
          assetBalances: liveBalances,
          positions,
        };
      }
    }

    const usdtBalance = this.store.getPaperBalance('USDT');
    const assetBalances: Record<string, number> = { USDT: usdtBalance };
    for (const sym of ALLOWED_CRYPTO_SYMBOLS) {
      const base = sym.replace('USDT', '');
      assetBalances[base] = this.store.getPaperBalance(base);
    }

    const positions: PositionSummary[] = this.store.getPaperPositions().map((p) => {
      const currentPrice = prices[p.symbol] || p.avgEntryPrice;
      const pnlUsd = (currentPrice - p.avgEntryPrice) * p.quantity;
      const pnlPct =
        p.avgEntryPrice > 0 ? ((currentPrice - p.avgEntryPrice) / p.avgEntryPrice) * 100 : 0;
      return {
        symbol: p.symbol,
        quantity: Number(p.quantity.toFixed(5)),
        avgEntryPrice: Number(p.avgEntryPrice.toFixed(2)),
        currentPrice: Number(currentPrice.toFixed(2)),
        unrealizedPnlUsd: Number(pnlUsd.toFixed(2)),
        unrealizedPnlPct: Number(pnlPct.toFixed(2)),
        stopLossPrice: Number(p.stopLossPrice.toFixed(2)),
        takeProfitPrice: Number(p.takeProfitPrice.toFixed(2)),
      };
    });

    return {
      usdtBalance: Number(usdtBalance.toFixed(2)),
      assetBalances,
      positions,
    };
  }

  public async executeProposal(
    proposal: OrderProposal,
    livePrice: number,
    quoteContext?: string
  ): Promise<ExecutionReceipt> {
    const now = Date.now();
    if (!proposal.riskCheck.allowed) {
      const rejected: ExecutionReceipt = {
        id: `rcpt_${now}`,
        orderId: `REJ-${now}`,
        proposalId: proposal.id,
        symbol: proposal.symbol,
        side: proposal.side,
        executedQty: 0,
        avgPrice: livePrice,
        notionalUsd: proposal.notionalUsd,
        venue: proposal.venue,
        status: 'REJECTED',
        message: proposal.riskCheck.reason,
        quoteContext,
        timestamp: now,
        telegramSent: false,
      };
      this.store.saveReceipt(rejected);
      this.store.clearPendingProposal();
      return rejected;
    }

    const secrets = this.store.getSecrets();
    if (
      proposal.venue === 'BINANCE_SPOT_TESTNET' &&
      secrets.binanceTestnetKey &&
      secrets.binanceTestnetSecret
    ) {
      return this.executeOnBinanceTestnet(
        proposal,
        secrets.binanceTestnetKey,
        secrets.binanceTestnetSecret,
        livePrice,
        quoteContext
      );
    }

    return this.executePaperOrder(proposal, livePrice, quoteContext);
  }

  private async executeOnBinanceTestnet(
    proposal: OrderProposal,
    apiKey: string,
    apiSecret: string,
    fallbackPrice: number,
    quoteContext?: string
  ): Promise<ExecutionReceipt> {
    if (BINANCE_SPOT_TESTNET_BASE !== 'https://testnet.binance.vision') {
      throw new Error('Safety lock violated: non-testnet URL rejected');
    }

    const now = Date.now();
    const params: Record<string, string | number> = {
      symbol: proposal.symbol,
      side: proposal.side,
      type: 'MARKET',
      timestamp: now,
      recvWindow: 5000,
    };
    if (proposal.side === 'BUY') {
      params.quoteOrderQty = proposal.notionalUsd.toFixed(2);
    } else {
      params.quantity = roundOrderQuantity(proposal.symbol, proposal.quantity);
    }

    try {
      const signed = signQuery(params, apiSecret);
      const res = await fetch(`${BINANCE_SPOT_TESTNET_BASE}/api/v3/order?${signed}`, {
        method: 'POST',
        headers: { 'X-MBX-APIKEY': apiKey },
        signal: AbortSignal.timeout(7000),
      });
      const bodyText = await res.text();
      if (!res.ok) {
        const rejected: ExecutionReceipt = {
          id: `rcpt_${now}`,
          orderId: `TESTNET-ERR-${now}`,
          proposalId: proposal.id,
          symbol: proposal.symbol,
          side: proposal.side,
          executedQty: 0,
          avgPrice: fallbackPrice,
          notionalUsd: proposal.notionalUsd,
          venue: 'BINANCE_SPOT_TESTNET',
          status: 'REJECTED',
          message: `Testnet rejected: ${bodyText.slice(0, 120)}`,
          quoteContext,
          timestamp: now,
          telegramSent: false,
        };
        this.store.saveReceipt(rejected);
        this.store.clearPendingProposal();
        return rejected;
      }

      const data = JSON.parse(bodyText) as BinanceOrderResponse;
      const qty = Number(data.executedQty) || proposal.quantity;
      const quoteQty = Number(data.cummulativeQuoteQty) || proposal.notionalUsd;
      const avgPrice = qty > 0 ? quoteQty / qty : fallbackPrice;

      // Mirror entry reference for PnL tracking
      const existing = this.store.getPaperPosition(proposal.symbol);
      if (proposal.side === 'BUY') {
        const totalQty = (existing?.quantity ?? 0) + qty;
        const avg = existing
          ? (existing.avgEntryPrice * existing.quantity + quoteQty) / totalQty
          : avgPrice;
        this.store.upsertPaperPosition({
          symbol: proposal.symbol,
          quantity: totalQty,
          avgEntryPrice: avg,
          stopLossPrice: avg * 0.98,
          takeProfitPrice: avg * 1.045,
          updatedAt: now,
        });
      } else if (existing) {
        this.store.upsertPaperPosition({
          ...existing,
          quantity: Math.max(0, existing.quantity - qty),
          updatedAt: now,
        });
      }

      const receipt: ExecutionReceipt = {
        id: `rcpt_${now}`,
        orderId: String(data.orderId),
        proposalId: proposal.id,
        symbol: proposal.symbol,
        side: proposal.side,
        executedQty: Number(qty.toFixed(5)),
        avgPrice: Number(avgPrice.toFixed(2)),
        notionalUsd: Number(quoteQty.toFixed(2)),
        venue: 'BINANCE_SPOT_TESTNET',
        status: 'FILLED',
        message: `FILLED on Binance Spot Testnet (#${data.orderId})`,
        quoteContext,
        timestamp: now,
        telegramSent: false,
      };
      this.store.saveReceipt(receipt);
      this.store.clearPendingProposal();
      this.store.clearActiveCatalyst();
      return receipt;
    } catch (err) {
      const rejected: ExecutionReceipt = {
        id: `rcpt_${now}`,
        orderId: `NET-ERR-${now}`,
        proposalId: proposal.id,
        symbol: proposal.symbol,
        side: proposal.side,
        executedQty: 0,
        avgPrice: fallbackPrice,
        notionalUsd: proposal.notionalUsd,
        venue: 'BINANCE_SPOT_TESTNET',
        status: 'REJECTED',
        message: `Testnet network error: ${err instanceof Error ? err.message : 'unknown'}`,
        quoteContext,
        timestamp: now,
        telegramSent: false,
      };
      this.store.saveReceipt(rejected);
      this.store.clearPendingProposal();
      return rejected;
    }
  }

  private executePaperOrder(
    proposal: OrderProposal,
    livePrice: number,
    quoteContext?: string
  ): ExecutionReceipt {
    const now = Date.now();
    const slippageFactor = proposal.side === 'BUY' ? 1.0004 : 0.9996;
    const fillPrice = Number((livePrice * slippageFactor).toFixed(2));
    const baseAsset = proposal.symbol.replace('USDT', '');

    let usdtBal = this.store.getPaperBalance('USDT');
    let baseBal = this.store.getPaperBalance(baseAsset);
    const existingPos = this.store.getPaperPosition(proposal.symbol);

    let executedQty = roundOrderQuantity(
      proposal.symbol as AllowedCryptoSymbol,
      proposal.notionalUsd / fillPrice
    );

    if (proposal.side === 'BUY') {
      const cost = executedQty * fillPrice;
      usdtBal = Math.max(0, usdtBal - cost);
      baseBal += executedQty;
      const newQty = (existingPos?.quantity ?? 0) + executedQty;
      const newAvg = existingPos
        ? (existingPos.avgEntryPrice * existingPos.quantity + cost) / newQty
        : fillPrice;
      this.store.setPaperBalance('USDT', usdtBal);
      this.store.setPaperBalance(baseAsset, baseBal);
      this.store.upsertPaperPosition({
        symbol: proposal.symbol,
        quantity: newQty,
        avgEntryPrice: newAvg,
        stopLossPrice: newAvg * 0.98,
        takeProfitPrice: newAvg * 1.045,
        updatedAt: now,
      });
    } else {
      executedQty = Math.min(executedQty, baseBal > 0 ? baseBal : executedQty);
      const proceeds = executedQty * fillPrice;
      usdtBal += proceeds;
      baseBal = Math.max(0, baseBal - executedQty);
      this.store.setPaperBalance('USDT', usdtBal);
      this.store.setPaperBalance(baseAsset, baseBal);
      if (existingPos) {
        this.store.upsertPaperPosition({
          ...existingPos,
          quantity: Math.max(0, existingPos.quantity - executedQty),
          updatedAt: now,
        });
      }
    }

    const receipt: ExecutionReceipt = {
      id: `rcpt_${now}`,
      orderId: `PAPER-${String(now).slice(-6)}`,
      proposalId: proposal.id,
      symbol: proposal.symbol,
      side: proposal.side,
      executedQty: Number(executedQty.toFixed(5)),
      avgPrice: fillPrice,
      notionalUsd: Number((executedQty * fillPrice).toFixed(2)),
      venue: 'LIVE_PAPER',
      status: 'FILLED',
      message: `FILLED at live market price $${fillPrice.toLocaleString('en-US')}`,
      quoteContext,
      timestamp: now,
      telegramSent: false,
    };

    this.store.saveReceipt(receipt);
    this.store.clearPendingProposal();
    this.store.clearActiveCatalyst();
    return receipt;
  }

  public abortProposal(proposal: OrderProposal): ExecutionReceipt {
    const now = Date.now();
    const receipt: ExecutionReceipt = {
      id: `rcpt_${now}`,
      orderId: `ABORT-${String(now).slice(-6)}`,
      proposalId: proposal.id,
      symbol: proposal.symbol,
      side: proposal.side,
      executedQty: 0,
      avgPrice: proposal.estimatedPrice,
      notionalUsd: proposal.notionalUsd,
      venue: proposal.venue,
      status: 'ABORTED',
      message: 'Aborted by user during 3s hardware safety countdown',
      timestamp: now,
      telegramSent: false,
    };
    this.store.saveReceipt(receipt);
    this.store.clearPendingProposal();
    return receipt;
  }

  public async flattenAll(prices: Record<string, number>): Promise<ExecutionReceipt[]> {
    const now = Date.now();
    const positions = this.store.getPaperPositions();
    const receipts: ExecutionReceipt[] = [];

    let usdtBal = this.store.getPaperBalance('USDT');
    for (const pos of positions) {
      const price = prices[pos.symbol] || pos.avgEntryPrice;
      const proceeds = pos.quantity * price;
      usdtBal += proceeds;
      const base = pos.symbol.replace('USDT', '');
      this.store.setPaperBalance(base, 0);

      const receipt: ExecutionReceipt = {
        id: `rcpt_${now}_${pos.symbol}`,
        orderId: `FLAT-${String(now).slice(-5)}-${base}`,
        proposalId: `flatten_${now}`,
        symbol: pos.symbol,
        side: 'SELL',
        executedQty: Number(pos.quantity.toFixed(5)),
        avgPrice: Number(price.toFixed(2)),
        notionalUsd: Number(proceeds.toFixed(2)),
        venue: this.getVenue(),
        status: 'FILLED',
        message: `Flattened ${pos.symbol} position`,
        timestamp: now,
        telegramSent: false,
      };
      this.store.saveReceipt(receipt);
      receipts.push(receipt);
    }

    this.store.setPaperBalance('USDT', usdtBal);
    this.store.clearAllPaperPositions();
    this.store.clearPendingProposal();
    return receipts;
  }
}
