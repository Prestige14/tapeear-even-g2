import { z } from 'zod';
import {
  ALLOWED_CRYPTO_SYMBOLS,
  AllowedCryptoSymbol,
  CatalystCard,
  CatalystDirection,
  CatalystDirectionSchema,
  MarketTick,
  PlaybookConfig,
  PositionSummary,
  TRACKED_STOCK_SYMBOLS,
  classifyReactionTiming,
} from '@tapeear/shared';

const LlmCatalystOutputSchema = z.object({
  isMarketRelevant: z.boolean(),
  direction: CatalystDirectionSchema,
  confidence: z.number().min(0).max(1),
  quote: z.string(),
  summary: z.string(),
  primarySymbol: z.enum(ALLOWED_CRYPTO_SYMBOLS),
  stockBenchmarkSymbol: z.string().optional(),
  suggestedSide: z.enum(['BUY', 'SELL']),
});

const LlmVoiceCommandSchema = z.object({
  action: z.enum(['ORDER', 'FLATTEN_ALL', 'TOGGLE_RADAR', 'UNKNOWN']),
  symbol: z.enum(ALLOWED_CRYPTO_SYMBOLS).optional(),
  side: z.enum(['BUY', 'SELL']).optional(),
  notionalUsd: z.number().optional(),
  closeFraction: z.number().min(0.05).max(1).optional(),
  summary: z.string(),
});

export interface VoiceCommandParsed {
  action: 'ORDER' | 'FLATTEN_ALL' | 'TOGGLE_RADAR' | 'UNKNOWN';
  symbol?: AllowedCryptoSymbol;
  side?: 'BUY' | 'SELL';
  notionalUsd?: number;
  closeFraction?: number;
  summary: string;
}

async function callJsonLlm(
  systemPrompt: string,
  userPrompt: string,
  groqApiKey: string,
  openRouterApiKey: string
): Promise<{ json: unknown; provider: string } | null> {
  if (groqApiKey.trim()) {
    try {
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${groqApiKey.trim()}`,
        },
        body: JSON.stringify({
          model: 'llama-3.3-70b-versatile',
          temperature: 0.1,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
        signal: AbortSignal.timeout(7000),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const content = data.choices?.[0]?.message?.content;
        if (content) {
          return { json: JSON.parse(content), provider: 'Groq Llama-3.3-70B' };
        }
      }
    } catch {
      // fall through to OpenRouter or deterministic engine
    }
  }

  if (openRouterApiKey.trim()) {
    try {
      const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${openRouterApiKey.trim()}`,
        },
        body: JSON.stringify({
          model: 'openrouter/free',
          temperature: 0.1,
          messages: [
            { role: 'system', content: `${systemPrompt}\nReturn ONLY valid JSON.` },
            { role: 'user', content: userPrompt },
          ],
        }),
        signal: AbortSignal.timeout(9000),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const raw = data.choices?.[0]?.message?.content || '';
        const match = raw.match(/\{[\s\S]*\}/);
        if (match) {
          return { json: JSON.parse(match[0]), provider: 'OpenRouter Free' };
        }
      }
    } catch {
      // fall through to deterministic engine
    }
  }

  return null;
}

function deterministicCatalystExtract(
  text: string,
  playbook: PlaybookConfig
): z.infer<typeof LlmCatalystOutputSchema> {
  const lower = text.toLowerCase();

  let stockBenchmark: string | undefined;
  if (/(nvidia|nvda|blackwell|hopper|data center|gpu)/.test(lower)) stockBenchmark = 'NVDA';
  else if (/(coinbase|coin|etf|staking|sec)/.test(lower)) stockBenchmark = 'COIN';
  else if (/(tesla|tsla|deliveries|robotaxi)/.test(lower)) stockBenchmark = 'TSLA';
  else if (/(apple|aapl|iphone)/.test(lower)) stockBenchmark = 'AAPL';
  else if (/(microstrategy|mstr|strategy)/.test(lower)) stockBenchmark = 'MSTR';

  let explicitAsset: AllowedCryptoSymbol | undefined;
  if (/(ethereum|ether|\beth\b|staking)/.test(lower)) explicitAsset = 'ETHUSDT';
  else if (/(solana|\bsol\b)/.test(lower)) explicitAsset = 'SOLUSDT';
  else if (/(bnb|binance coin)/.test(lower)) explicitAsset = 'BNBUSDT';
  else if (/(bitcoin|\bbtc\b)/.test(lower)) explicitAsset = 'BTCUSDT';

  const dovishHits = [
    'rate cut',
    'cut rates',
    'lower the target',
    'fifty basis points',
    '50 basis points',
    '50bps',
    '25bps',
    'cooled',
    'cooling inflation',
    'dovish',
    'easing',
    'pivot',
    'liquidity',
  ].filter((k) => lower.includes(k)).length;

  const hawkishHits = [
    'rate hike',
    'sticky inflation',
    'elevated',
    'cuts are off',
    'off the table',
    'hawkish',
    'restrictive longer',
    'tightening',
    'higher for longer',
    'hot cpi',
  ].filter((k) => lower.includes(k)).length;

  const beatHits = [
    'beat consensus',
    'beat estimates',
    'raising guidance',
    'raising next quarter',
    'raised guidance',
    'record revenue',
    'extraordinary',
    'approved',
    'approval',
    'surged',
    'breakout',
  ].filter((k) => lower.includes(k)).length;

  const missHits = [
    'missed consensus',
    'miss estimates',
    'lowering guidance',
    'cut guidance',
    'lawsuit',
    'outflow',
    'hack',
    'sec charges',
    'layoffs',
  ].filter((k) => lower.includes(k)).length;

  let direction: CatalystDirection = 'NEUTRAL';
  let confidence = 0.4;
  let suggestedSide: 'BUY' | 'SELL' = 'BUY';
  let primarySymbol: AllowedCryptoSymbol = explicitAsset || playbook.dovishAsset;
  let summary = 'Neutral chatter';

  const maxScore = Math.max(dovishHits, hawkishHits, beatHits, missHits);
  if (maxScore === 0) {
    return {
      isMarketRelevant: false,
      direction: 'NEUTRAL',
      confidence: 0.25,
      quote: text.slice(0, 76),
      summary: 'No actionable market catalyst detected',
      primarySymbol,
      stockBenchmarkSymbol: stockBenchmark,
      suggestedSide: 'BUY',
    };
  }

  if (dovishHits >= hawkishHits && dovishHits >= beatHits && dovishHits >= missHits) {
    direction = 'DOVISH_BULL';
    confidence = Math.min(0.96, 0.72 + dovishHits * 0.08);
    primarySymbol = explicitAsset || playbook.dovishAsset;
    suggestedSide = 'BUY';
    summary = 'Dovish macro shift — liquidity tailwind';
  } else if (hawkishHits > dovishHits && hawkishHits >= beatHits && hawkishHits >= missHits) {
    direction = 'HAWKISH_BEAR';
    confidence = Math.min(0.95, 0.72 + hawkishHits * 0.08);
    primarySymbol = explicitAsset || 'BTCUSDT';
    suggestedSide = 'SELL';
    summary = 'Hawkish rate stance — risk-off pressure';
  } else if (beatHits >= missHits) {
    direction = 'EARNINGS_BEAT';
    confidence = Math.min(0.95, 0.74 + beatHits * 0.07);
    primarySymbol = explicitAsset || (stockBenchmark === 'COIN' ? 'ETHUSDT' : playbook.earningsProxyAsset);
    suggestedSide = 'BUY';
    summary = stockBenchmark
      ? `${stockBenchmark} beat/approval — risk-on proxy`
      : 'Bullish earnings/regulatory catalyst';
  } else {
    direction = 'EARNINGS_MISS';
    confidence = Math.min(0.93, 0.72 + missHits * 0.07);
    primarySymbol = explicitAsset || playbook.earningsProxyAsset;
    suggestedSide = 'SELL';
    summary = stockBenchmark
      ? `${stockBenchmark} miss/headwind — de-risk proxy`
      : 'Bearish earnings/regulatory headwind';
  }

  const trimmed = text.trim().replace(/\s+/g, ' ');
  const quote = trimmed.length > 78 ? `${trimmed.slice(0, 75)}...` : trimmed;

  return {
    isMarketRelevant: true,
    direction,
    confidence,
    quote,
    summary,
    primarySymbol,
    stockBenchmarkSymbol: stockBenchmark,
    suggestedSide,
  };
}

export async function analyzeBroadcastTranscript(
  text: string,
  sourceLabel: string,
  ticks: MarketTick[],
  playbook: PlaybookConfig,
  secrets: { groqApiKey: string; openRouterApiKey: string }
): Promise<{ catalyst: CatalystCard | null; provider: string }> {
  const cleaned = text.trim();
  if (cleaned.length < 12) {
    return { catalyst: null, provider: 'Deterministic Filter' };
  }

  const systemPrompt = `You are TapeEar, an ultra-fast financial broadcast catalyst detector for smart glasses.
Given a short transcript from an FOMC speech, earnings call, or breaking news wire, output strict JSON:
{
  "isMarketRelevant": boolean,
  "direction": "DOVISH_BULL" | "HAWKISH_BEAR" | "EARNINGS_BEAT" | "EARNINGS_MISS" | "NEUTRAL",
  "confidence": number (0 to 1),
  "quote": string (concise exact key quote <= 76 chars),
  "summary": string (actionable 5-8 word takeaway),
  "primarySymbol": "BTCUSDT" | "ETHUSDT" | "SOLUSDT" | "BNBUSDT",
  "stockBenchmarkSymbol": optional "NVDA" | "AAPL" | "TSLA" | "COIN" | "MSTR",
  "suggestedSide": "BUY" | "SELL"
}
Map dovish/rate cuts to "${playbook.dovishAsset}" BUY, hawkish/hot CPI to "BTCUSDT" SELL, NVIDIA/AI beats to "${playbook.earningsProxyAsset}" BUY with stockBenchmarkSymbol "NVDA", and ETH/ETF news to "ETHUSDT".`;

  let parsedOutput: z.infer<typeof LlmCatalystOutputSchema> | null = null;
  let provider = 'Deterministic Financial Lexicon';

  const llmRes = await callJsonLlm(
    systemPrompt,
    `Source: ${sourceLabel}\nTranscript: "${cleaned}"`,
    secrets.groqApiKey,
    secrets.openRouterApiKey
  );

  if (llmRes) {
    const validated = LlmCatalystOutputSchema.safeParse(llmRes.json);
    if (validated.success) {
      parsedOutput = validated.data;
      provider = llmRes.provider;
    }
  }

  if (!parsedOutput) {
    parsedOutput = deterministicCatalystExtract(cleaned, playbook);
  }

  if (!parsedOutput.isMarketRelevant || parsedOutput.direction === 'NEUTRAL') {
    return { catalyst: null, provider };
  }

  const targetTick = ticks.find((t) => t.symbol === parsedOutput.primarySymbol);
  const moveWindowPct60s = targetTick?.moveWindowPct60s ?? 0.1;
  const timing = classifyReactionTiming(moveWindowPct60s);

  const validStock =
    parsedOutput.stockBenchmarkSymbol &&
    (TRACKED_STOCK_SYMBOLS as readonly string[]).includes(parsedOutput.stockBenchmarkSymbol)
      ? parsedOutput.stockBenchmarkSymbol
      : undefined;

  const catalyst: CatalystCard = {
    id: `cat_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    sourceLabel,
    quote: parsedOutput.quote,
    summary: parsedOutput.summary,
    direction: parsedOutput.direction,
    confidence: Number(parsedOutput.confidence.toFixed(2)),
    primarySymbol: parsedOutput.primarySymbol,
    stockBenchmarkSymbol: validStock,
    timing,
    movePctAtDetection: moveWindowPct60s,
    suggestedSide: parsedOutput.suggestedSide,
    suggestedNotionalUsd: Math.min(playbook.defaultOrderUsd, playbook.maxOrderUsd),
    createdAt: Date.now(),
  };

  return { catalyst, provider };
}

function deterministicVoiceParse(
  text: string,
  positions: PositionSummary[],
  playbook: PlaybookConfig
): VoiceCommandParsed {
  const lower = text.toLowerCase().trim();

  if (/(flatten|close all|exit all|liquidate all)/.test(lower)) {
    return { action: 'FLATTEN_ALL', summary: 'Flatten all open positions' };
  }

  if (/(pause|stop|mute|resume|start|enable)\s+(radar|listening|mic)/.test(lower)) {
    return { action: 'TOGGLE_RADAR', summary: 'Toggle live audio radar' };
  }

  let symbol: AllowedCryptoSymbol | undefined;
  if (/\b(btc|bitcoin)\b/.test(lower)) symbol = 'BTCUSDT';
  else if (/\b(eth|ethereum)\b/.test(lower)) symbol = 'ETHUSDT';
  else if (/\b(sol|solana)\b/.test(lower)) symbol = 'SOLUSDT';
  else if (/\b(bnb|binance)\b/.test(lower)) symbol = 'BNBUSDT';

  let side: 'BUY' | 'SELL' | undefined;
  if (/\b(buy|long|enter|add)\b/.test(lower)) side = 'BUY';
  else if (/\b(sell|short|close|cut|reduce|exit|trim)\b/.test(lower)) side = 'SELL';

  if (!side) {
    return { action: 'UNKNOWN', summary: `Unrecognized command: "${text.slice(0, 42)}"` };
  }

  const chosenSymbol = symbol || positions[0]?.symbol || playbook.dovishAsset;
  const safeSymbol = (ALLOWED_CRYPTO_SYMBOLS as readonly string[]).includes(chosenSymbol)
    ? (chosenSymbol as AllowedCryptoSymbol)
    : playbook.dovishAsset;

  if (/\b(half|50%|50 percent)\b/.test(lower)) {
    return {
      action: 'ORDER',
      symbol: safeSymbol,
      side,
      closeFraction: 0.5,
      summary: `${side} 50% of ${safeSymbol}`,
    };
  }

  const numMatch = lower.match(/\$?\s*(\d{2,5})/);
  const notionalUsd = numMatch ? Number(numMatch[1]) : playbook.defaultOrderUsd;

  return {
    action: 'ORDER',
    symbol: safeSymbol,
    side,
    notionalUsd,
    summary: `${side} $${notionalUsd} ${safeSymbol}`,
  };
}

export async function parseVoiceCommand(
  text: string,
  positions: PositionSummary[],
  playbook: PlaybookConfig,
  secrets: { groqApiKey: string; openRouterApiKey: string }
): Promise<{ parsed: VoiceCommandParsed; provider: string }> {
  const cleaned = text.trim();
  if (!cleaned) {
    return {
      parsed: { action: 'UNKNOWN', summary: 'Empty voice command' },
      provider: 'Deterministic Voice Parser',
    };
  }

  const systemPrompt = `Parse a short hands-free trading voice command into strict JSON:
{
  "action": "ORDER" | "FLATTEN_ALL" | "TOGGLE_RADAR" | "UNKNOWN",
  "symbol": "BTCUSDT" | "ETHUSDT" | "SOLUSDT" | "BNBUSDT",
  "side": "BUY" | "SELL",
  "notionalUsd": number,
  "closeFraction": number (0.05..1, use 0.5 for "half"),
  "summary": string
}`;

  const llmRes = await callJsonLlm(
    systemPrompt,
    `Command: "${cleaned}". Open positions: ${positions.map((p) => `${p.symbol}:${p.quantity}`).join(', ') || 'none'}. Default order: $${playbook.defaultOrderUsd}.`,
    secrets.groqApiKey,
    secrets.openRouterApiKey
  );

  if (llmRes) {
    const validated = LlmVoiceCommandSchema.safeParse(llmRes.json);
    if (validated.success) {
      return { parsed: validated.data, provider: llmRes.provider };
    }
  }

  return {
    parsed: deterministicVoiceParse(cleaned, positions, playbook),
    provider: 'Deterministic Voice Parser',
  };
}
