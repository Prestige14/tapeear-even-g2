import { ReplayScenarioMeta } from '@tapeear/shared';

export const REPLAY_SCENARIOS: ReplayScenarioMeta[] = [
  {
    id: 'fomc_dovish_cut',
    title: 'Fed Rate Cut (-50bps) Press Conference',
    sourceLabel: 'FOMC LIVE',
    spokenTranscript:
      'Inflation has cooled substantially toward our two percent objective, and the committee decided to lower the target range by fifty basis points today.',
    expectedAsset: 'BTCUSDT',
  },
  {
    id: 'nvda_earnings_beat',
    title: 'NVIDIA Q3 Earnings Guidance Beat',
    sourceLabel: 'NVDA EARNINGS',
    spokenTranscript:
      'Blackwell demand is extraordinary. Data center revenue beat consensus by three billion dollars and we are raising next quarter guidance above Wall Street estimates.',
    expectedAsset: 'SOLUSDT',
    stockBenchmarkSymbol: 'NVDA',
  },
  {
    id: 'cpi_hawkish_shock',
    title: 'Hot CPI Inflation Print / Hawkish Tone',
    sourceLabel: 'MACRO WIRE',
    spokenTranscript:
      'Core services inflation remains sticky and elevated. Rate cuts are off the table for now and policy may stay restrictive longer than markets expect.',
    expectedAsset: 'BTCUSDT',
  },
  {
    id: 'eth_etf_approval',
    title: 'ETH Spot ETF Staking Approval Wire',
    sourceLabel: 'SEC WIRE',
    spokenTranscript:
      'Breaking news: regulators have approved amended spot Ethereum ETF filings enabling institutional staking yield starting next week.',
    expectedAsset: 'ETHUSDT',
    stockBenchmarkSymbol: 'COIN',
  },
];

export function findReplayScenario(idOrAlias: string): ReplayScenarioMeta | undefined {
  const norm = idOrAlias.trim().toLowerCase();
  if (!norm) return REPLAY_SCENARIOS[0];
  if (norm === 'fomc' || norm === 'fed' || norm === 'rate_cut') return REPLAY_SCENARIOS[0];
  if (norm === 'nvda' || norm === 'nvidia' || norm === 'earnings') return REPLAY_SCENARIOS[1];
  if (norm === 'cpi' || norm === 'hawkish') return REPLAY_SCENARIOS[2];
  if (norm === 'eth' || norm === 'etf') return REPLAY_SCENARIOS[3];
  return REPLAY_SCENARIOS.find((s) => s.id === norm);
}
