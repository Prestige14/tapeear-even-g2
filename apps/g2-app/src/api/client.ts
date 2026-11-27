import {
  CatalystCard,
  ExecutionReceipt,
  HudSnapshot,
  OrderProposal,
  PlaybookConfig,
  ReplayScenarioMeta,
} from '@tapeear/shared';

function resolveApiBase(): string {
  const params = new URLSearchParams(window.location.search);
  const fromQuery = params.get('api');
  if (fromQuery) {
    localStorage.setItem('tapeear_api_base', fromQuery);
    return fromQuery.replace(/\/$/, '');
  }
  const stored = localStorage.getItem('tapeear_api_base');
  if (stored) return stored.replace(/\/$/, '');
  const envBase = (import.meta as { env?: Record<string, string> }).env?.VITE_API_BASE;
  return (envBase || 'http://localhost:8787').replace(/\/$/, '');
}

export class TapeEarApiClient {
  private baseUrl: string;
  private eventSource: EventSource | null = null;

  constructor() {
    this.baseUrl = resolveApiBase();
  }

  public getBaseUrl(): string {
    return this.baseUrl;
  }

  public setBaseUrl(url: string): void {
    this.baseUrl = url.replace(/\/$/, '');
    localStorage.setItem('tapeear_api_base', this.baseUrl);
  }

  private async req<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
        ...(init?.headers || {}),
      },
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data?.error || `HTTP ${res.status}`);
    }
    return data as T;
  }

  public async getState(): Promise<HudSnapshot> {
    return this.req<HudSnapshot>('/api/state');
  }

  public async getScenarios(): Promise<ReplayScenarioMeta[]> {
    const res = await this.req<{ scenarios: ReplayScenarioMeta[] }>('/api/scenarios');
    return res.scenarios;
  }

  public subscribeStream(onSnapshot: (snap: HudSnapshot) => void): () => void {
    const connect = () => {
      this.eventSource?.close();
      const es = new EventSource(`${this.baseUrl}/api/stream`);
      this.eventSource = es;

      es.addEventListener('snapshot', (ev) => {
        try {
          const snap = JSON.parse((ev as MessageEvent).data) as HudSnapshot;
          onSnapshot(snap);
        } catch {
          // ignore malformed SSE frame
        }
      });

      es.onerror = () => {
        es.close();
        window.setTimeout(connect, 2500);
      };
    };

    connect();
    return () => {
      this.eventSource?.close();
      this.eventSource = null;
    };
  }

  public async demoPair(): Promise<{ snapshot: HudSnapshot }> {
    return this.req('/api/session/demo-pair', { method: 'POST' });
  }

  public async toggleRadar(active?: boolean): Promise<{ radarActive: boolean }> {
    return this.req('/api/radar/toggle', {
      method: 'POST',
      body: JSON.stringify({ active }),
    });
  }

  public async uploadWavChunk(
    wavBlob: Blob,
    mode: 'radar' | 'command'
  ): Promise<{
    transcript?: string;
    sttProvider?: string;
    catalyst?: CatalystCard | null;
    proposal?: OrderProposal | null;
    kind?: string;
    summary?: string;
  }> {
    const form = new FormData();
    form.append('audio', wavBlob, 'chunk.wav');
    form.append('mode', mode);
    return this.req('/api/audio/chunk', {
      method: 'POST',
      body: form,
    });
  }

  public async sendVoiceText(
    text: string,
    mode: 'radar' | 'command'
  ): Promise<{
    transcript?: string;
    catalyst?: CatalystCard | null;
    proposal?: OrderProposal | null;
    kind?: string;
    summary?: string;
  }> {
    return this.req('/api/voice/text', {
      method: 'POST',
      body: JSON.stringify({ text, mode }),
    });
  }

  public async createProposal(input: {
    symbol: string;
    side: 'BUY' | 'SELL';
    notionalUsd?: number;
    closeFraction?: number;
    catalystId?: string;
  }): Promise<{ proposal: OrderProposal }> {
    return this.req('/api/proposal/create', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  public async executeOrder(proposalId?: string): Promise<{ receipt: ExecutionReceipt }> {
    return this.req('/api/order/execute', {
      method: 'POST',
      body: JSON.stringify({ proposalId }),
    });
  }

  public async abortOrder(proposalId?: string): Promise<{ receipt: ExecutionReceipt | null }> {
    return this.req('/api/order/abort', {
      method: 'POST',
      body: JSON.stringify({ proposalId }),
    });
  }

  public async flattenAll(): Promise<{ receipts: ExecutionReceipt[] }> {
    return this.req('/api/positions/flatten', { method: 'POST' });
  }

  public async dismissCatalyst(): Promise<void> {
    await this.req('/api/catalyst/dismiss', { method: 'POST' });
  }

  public async triggerReplay(
    scenarioId: string
  ): Promise<{ catalyst: CatalystCard | null; proposal: OrderProposal | null }> {
    return this.req(`/api/replay/${encodeURIComponent(scenarioId)}`, { method: 'POST' });
  }

  public async updatePlaybook(pb: Partial<PlaybookConfig>): Promise<void> {
    await this.req('/api/playbook', {
      method: 'POST',
      body: JSON.stringify(pb),
    });
  }

  public async updateConfig(payload: Record<string, unknown>): Promise<void> {
    await this.req('/api/setup/config', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  public async resetDemo(): Promise<{ snapshot: HudSnapshot }> {
    return this.req('/api/demo/reset', { method: 'POST' });
  }
}
