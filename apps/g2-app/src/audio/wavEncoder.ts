/**
 * Client-side 16kHz S16LE PCM utilities, RMS energy VAD, WAV encoder,
 * and WebAudio fallback capture for testing without physical glasses.
 */

export function computeRmsInt16(pcm: Uint8Array): number {
  const sampleCount = Math.floor(pcm.byteLength / 2);
  if (sampleCount === 0) return 0;
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let sumSq = 0;
  for (let i = 0; i < sampleCount; i++) {
    const sample = view.getInt16(i * 2, true);
    sumSq += sample * sample;
  }
  return Math.sqrt(sumSq / sampleCount);
}

export function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export function encodePcm16LeToWavBlob(
  pcmBytes: Uint8Array,
  sampleRate = 16000,
  channels = 1,
  bitsPerSample = 16
): Blob {
  const dataSize = pcmBytes.byteLength;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) {
      view.setUint8(offset + i, s.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, (sampleRate * channels * bitsPerSample) / 8, true);
  view.setUint16(32, (channels * bitsPerSample) / 8, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  new Uint8Array(buffer, 44).set(pcmBytes);
  return new Blob([buffer], { type: 'audio/wav' });
}

export class BrowserMicCapture {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private processor: ScriptProcessorNode | null = null;
  private active = false;

  public isRunning(): boolean {
    return this.active;
  }

  public async start(onPcmChunk: (pcm: Uint8Array) => void): Promise<void> {
    if (this.active) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Browser microphone API unavailable in this context');
    }

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: false,
      },
    });

    this.ctx = new AudioContext();
    const source = this.ctx.createMediaStreamSource(this.stream);
    this.processor = this.ctx.createScriptProcessor(4096, 1, 1);

    const inputRate = this.ctx.sampleRate;
    const targetRate = 16000;

    this.processor.onaudioprocess = (ev) => {
      if (!this.active) return;
      const input = ev.inputBuffer.getChannelData(0);
      const ratio = inputRate / targetRate;
      const outLen = Math.max(1, Math.floor(input.length / ratio));
      const pcmBytes = new Uint8Array(outLen * 2);
      const view = new DataView(pcmBytes.buffer);

      for (let i = 0; i < outLen; i++) {
        const idx = Math.min(input.length - 1, Math.floor(i * ratio));
        const clamped = Math.max(-1, Math.min(1, input[idx]));
        view.setInt16(i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
      }

      onPcmChunk(pcmBytes);
    };

    source.connect(this.processor);
    this.processor.connect(this.ctx.destination);
    this.active = true;
  }

  public stop(): void {
    this.active = false;
    if (this.processor) {
      this.processor.disconnect();
      this.processor = null;
    }
    if (this.stream) {
      for (const t of this.stream.getTracks()) t.stop();
      this.stream = null;
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
