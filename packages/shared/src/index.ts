import { z } from 'zod';

export const ALLOWED_CRYPTO_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'] as const;
export type AllowedCryptoSymbol = (typeof ALLOWED_CRYPTO_SYMBOLS)[number];

export const TRACKED_STOCK_SYMBOLS = ['NVDA', 'AAPL', 'TSLA', 'COIN', 'MSTR'] as const;
export type TrackedStockSymbol = (typeof TRACKED_STOCK_SYMBOLS)[number];

export const MarketTickSchema = z.object({
  symbol: z.string(),
  assetClass: z.enum(['crypto', 'stock']),
  price: z.number(),
  changePct24h: z.number(),
  moveWindowPct60s: z.number(),
  updatedAt: z.number(),
  source: z.string(),
  epsEstimate: z.number().optional(),
  epsActual: z.number().optional(),
});
export type MarketTick = z.infer<typeof MarketTickSchema>;

export const CatalystDirectionSchema = z.enum([
  'DOVISH_BULL',
  'HAWKISH_BEAR',
  'EARNINGS_BEAT',
  'EARNINGS_MISS',
  'NEUTRAL',
]);
export type CatalystDirection = z.infer<typeof CatalystDirectionSchema>;

export const ReactionTimingSchema = z.enum(['EARLY', 'MOVING', 'PRICED_IN']);
export type ReactionTiming = z.infer<typeof ReactionTimingSchema>;

export function classifyReactionTiming(moveWindowPct60s: number): ReactionTiming {
  const absMove = Math.abs(moveWindowPct60s);
  if (absMove < 0.6) return 'EARLY';
  if (absMove <= 1.8) return 'MOVING';
  return 'PRICED_IN';
}

export const CatalystCardSchema = z.object({
  id: z.string(),
  sourceLabel: z.string(),
  quote: z.string(),
  summary: z.string(),
  direction: CatalystDirectionSchema,
  confidence: z.number().min(0).max(1),
  primarySymbol: z.enum(ALLOWED_CRYPTO_SYMBOLS),
  stockBenchmarkSymbol: z.string().optional(),
  timing: ReactionTimingSchema,
  movePctAtDetection: z.number(),
  suggestedSide: z.enum(['BUY', 'SELL']),
  suggestedNotionalUsd: z.number(),
  createdAt: z.number(),
});
export type CatalystCard = z.infer<typeof CatalystCardSchema>;

export const PlaybookConfigSchema = z.object({
  maxOrderUsd: z.number().min(10).max(2500).default(1000),
  defaultOrderUsd: z.number().min(10).max(2500).default(500),
  dovishAsset: z.enum(ALLOWED_CRYPTO_SYMBOLS).default('BTCUSDT'),
  hawkishAction: z.enum(['SELL_BTC', 'HOLD']).default('SELL_BTC'),
  earningsProxyAsset: z.enum(ALLOWED_CRYPTO_SYMBOLS).default('SOLUSDT'),
  cooldownSeconds: z.number().min(0).max(120).default(5),
  autoBroadcastTelegram: z.boolean().default(true),
  killSwitchActive: z.boolean().default(false),
});
export type PlaybookConfig = z.infer<typeof PlaybookConfigSchema>;

export const RiskCheckSchema = z.object({
  allowed: z.boolean(),
  reason: z.string(),
  warnings: z.array(z.string()),
});
export type RiskCheck = z.infer<typeof RiskCheckSchema>;

export const OrderProposalSchema = z.object({
  id: z.string(),
  catalystId: z.string().optional(),
  symbol: z.enum(ALLOWED_CRYPTO_SYMBOLS),
  side: z.enum(['BUY', 'SELL']),
  notionalUsd: z.number(),
  quantity: z.number(),
  estimatedPrice: z.number(),
  venue: z.enum(['BINANCE_SPOT_TESTNET', 'LIVE_PAPER']),
  riskCheck: RiskCheckSchema,
  createdAt: z.number(),
  expiresAt: z.number(),
});
export type OrderProposal = z.infer<typeof OrderProposalSchema>;

export const ExecutionReceiptSchema = z.object({
  id: z.string(),
  orderId: z.string(),
  proposalId: z.string(),
  symbol: z.string(),
  side: z.enum(['BUY', 'SELL']),
  executedQty: z.number(),
  avgPrice: z.number(),
  notionalUsd: z.number(),
  venue: z.enum(['BINANCE_SPOT_TESTNET', 'LIVE_PAPER']),
  status: z.enum(['FILLED', 'REJECTED', 'ABORTED']),
  message: z.string(),
  quoteContext: z.string().optional(),
  timestamp: z.number(),
  telegramSent: z.boolean(),
});
export type ExecutionReceipt = z.infer<typeof ExecutionReceiptSchema>;

export const PositionSummarySchema = z.object({
  symbol: z.string(),
  quantity: z.number(),
  avgEntryPrice: z.number(),
  currentPrice: z.number(),
  unrealizedPnlUsd: z.number(),
  unrealizedPnlPct: z.number(),
  stopLossPrice: z.number(),
  takeProfitPrice: z.number(),
});
export type PositionSummary = z.infer<typeof PositionSummarySchema>;

export const ConfigFlagsSchema = z.object({
  hasGroqKey: z.boolean(),
  hasOpenRouterKey: z.boolean(),
  hasBinanceTestnetKey: z.boolean(),
  hasFinnhubKey: z.boolean(),
  hasTelegramToken: z.boolean(),
});
export type ConfigFlags = z.infer<typeof ConfigFlagsSchema>;

export const HudSnapshotSchema = z.object({
  paired: z.boolean(),
  pairCode: z.string(),
  radarActive: z.boolean(),
  executionVenue: z.enum(['BINANCE_SPOT_TESTNET', 'LIVE_PAPER']),
  aiProvider: z.string(),
  telegramConnected: z.boolean(),
  telegramBotUsername: z.string().optional(),
  usdtBalance: z.number(),
  playbook: PlaybookConfigSchema,
  configFlags: ConfigFlagsSchema,
  cryptoTicks: z.array(MarketTickSchema),
  stockTicks: z.array(MarketTickSchema),
  positions: z.array(PositionSummarySchema),
  activeCatalyst: CatalystCardSchema.nullable(),
  pendingProposal: OrderProposalSchema.nullable(),
  recentReceipts: z.array(ExecutionReceiptSchema),
  lastTranscript: z.string().optional(),
  serverTime: z.number(),
});
export type HudSnapshot = z.infer<typeof HudSnapshotSchema>;

export interface ReplayScenarioMeta {
  id: string;
  title: string;
  sourceLabel: string;
  spokenTranscript: string;
  expectedAsset: AllowedCryptoSymbol;
  stockBenchmarkSymbol?: TrackedStockSymbol;
}
