export interface SttResult {
  text: string;
  provider: 'GROQ_WHISPER' | 'UNCONFIGURED';
}

export async function transcribeAudioBuffer(
  wavBuffer: Buffer,
  groqApiKey: string
): Promise<SttResult> {
  if (!groqApiKey.trim()) {
    return { text: '', provider: 'UNCONFIGURED' };
  }

  const form = new FormData();
  const blob = new Blob([new Uint8Array(wavBuffer)], { type: 'audio/wav' });
  form.append('file', blob, 'chunk.wav');
  form.append('model', 'whisper-large-v3-turbo');
  form.append('temperature', '0');
  form.append('response_format', 'json');
  form.append(
    'prompt',
    'FOMC rate cut basis points inflation CPI Jerome Powell NVDA NVIDIA earnings EPS guidance Bitcoin BTC Ethereum ETH Solana SOL Binance Testnet buy sell close'
  );

  const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${groqApiKey.trim()}`,
    },
    body: form,
    signal: AbortSignal.timeout(12000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    throw new Error(`Groq Whisper error ${res.status}: ${errText}`);
  }

  const data = (await res.json()) as { text?: string };
  return {
    text: (data.text || '').trim(),
    provider: 'GROQ_WHISPER',
  };
}
