import {
  ALLOWED_CRYPTO_SYMBOLS,
  AllowedCryptoSymbol,
  ExecutionReceipt,
  OrderProposal,
  PlaybookConfig,
  RiskCheck,
} from '@tapeear/shared';

export interface RiskEvaluationInput {
  symbol: string;
  side: 'BUY' | 'SELL';
  notionalUsd: number;
  estimatedPrice: number;
  playbook: PlaybookConfig;
  venue: 'BINANCE_SPOT_TESTNET' | 'LIVE_PAPER';
  availableUsdt: number;
  availableBaseQty: number;
  lastFilledReceipt: ExecutionReceipt | null;
  catalystId?: string;
}

const STEP_DECIMALS: Record<AllowedCryptoSymbol, number> = {
  BTCUSDT: 5,
  ETHUSDT: 4,
  SOLUSDT: 2,
  BNBUSDT: 2,
};

export function roundOrderQuantity(symbol: AllowedCryptoSymbol, rawQty: number): number {
  const decimals = STEP_DECIMALS[symbol] ?? 4;
  const factor = 10 ** decimals;
  return Math.floor(rawQty * factor) / factor;
}

/**
 * Pure deterministic risk guard (never delegates safety decisions to an LLM).
 */
export function evaluateOrderRisk(input: RiskEvaluationInput): OrderProposal {
  const now = Date.now();
  const warnings: string[] = [];
  let allowed = true;
  let reason = 'Risk Guard PASS (Testnet Lock)';

  const isValidSymbol = (ALLOWED_CRYPTO_SYMBOLS as readonly string[]).includes(input.symbol);
  const safeSymbol: AllowedCryptoSymbol = isValidSymbol
    ? (input.symbol as AllowedCryptoSymbol)
    : 'BTCUSDT';

  const price = input.estimatedPrice > 0 ? input.estimatedPrice : 1;
  const quantity = roundOrderQuantity(safeSymbol, input.notionalUsd / price);

  if (input.playbook.killSwitchActive) {
    allowed = false;
    reason = 'Blocked: Emergency Kill-Switch is active';
  } else if (!isValidSymbol) {
    allowed = false;
    reason = `Blocked: Unsupported symbol ${input.symbol}`;
  } else if (!Number.isFinite(input.notionalUsd) || input.notionalUsd < 10) {
    allowed = false;
    reason = 'Blocked: Minimum order notional is $10';
  } else if (input.notionalUsd > input.playbook.maxOrderUsd || input.notionalUsd > 2500) {
    allowed = false;
    reason = `Blocked: Exceeds Max Risk Cap ($${Math.min(input.playbook.maxOrderUsd, 2500)})`;
  } else if (
    input.lastFilledReceipt &&
    input.playbook.cooldownSeconds > 0 &&
    now - input.lastFilledReceipt.timestamp < input.playbook.cooldownSeconds * 1000
  ) {
    const remaining = Math.ceil(
      (input.playbook.cooldownSeconds * 1000 - (now - input.lastFilledReceipt.timestamp)) / 1000
    );
    allowed = false;
    reason = `Blocked: Cooldown active (${remaining}s left)`;
  } else if (input.side === 'BUY' && input.availableUsdt < input.notionalUsd) {
    allowed = false;
    reason = `Blocked: Insufficient USDT ($${input.availableUsdt.toFixed(2)})`;
  } else if (input.side === 'SELL' && input.availableBaseQty < quantity * 0.99) {
    allowed = false;
    const baseAsset = safeSymbol.replace('USDT', '');
    reason = `Blocked: Insufficient ${baseAsset} (${input.availableBaseQty.toFixed(4)})`;
  } else if (quantity <= 0) {
    allowed = false;
    reason = 'Blocked: Order quantity rounded to zero';
  }

  if (allowed && input.notionalUsd >= input.playbook.maxOrderUsd * 0.8) {
    warnings.push(`Near max cap ($${input.playbook.maxOrderUsd})`);
  }

  const riskCheck: RiskCheck = { allowed, reason, warnings };

  return {
    id: `prop_${now}_${Math.random().toString(36).slice(2, 7)}`,
    catalystId: input.catalystId,
    symbol: safeSymbol,
    side: input.side,
    notionalUsd: Number(input.notionalUsd.toFixed(2)),
    quantity,
    estimatedPrice: Number(price.toFixed(2)),
    venue: input.venue,
    riskCheck,
    createdAt: now,
    expiresAt: now + 90_000,
  };
}
