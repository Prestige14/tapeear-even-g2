/**
 * In-memory PCM 16kHz S16LE -> WAV (RIFF) encoder.
 * Never persists raw microphone audio to disk.
 */
export function encodePcm16LeToWav(
  pcmBytes: Uint8Array,
  sampleRate = 16000,
  channels = 1,
  bitsPerSample = 16
): Buffer {
  const dataSize = pcmBytes.byteLength;
  const headerSize = 44;
  const buffer = Buffer.allocUnsafe(headerSize + dataSize);

  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  const blockAlign = (channels * bitsPerSample) / 8;

  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16); // Subchunk1Size (PCM)
  buffer.writeUInt16LE(1, 20); // AudioFormat = 1 (PCM)
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);

  Buffer.from(pcmBytes.buffer, pcmBytes.byteOffset, pcmBytes.byteLength).copy(buffer, headerSize);
  return buffer;
}

export function ensureWavBuffer(input: Buffer, sampleRate = 16000): Buffer {
  if (input.byteLength >= 12 && input.subarray(0, 4).toString('ascii') === 'RIFF') {
    return input;
  }
  return encodePcm16LeToWav(input, sampleRate);
}

export function computePcmRms(pcmBytes: Uint8Array): number {
  const sampleCount = Math.floor(pcmBytes.byteLength / 2);
  if (sampleCount === 0) return 0;
  const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, pcmBytes.byteLength);
  let sumSq = 0;
  for (let i = 0; i < sampleCount; i++) {
    const sample = view.getInt16(i * 2, true);
    sumSq += sample * sample;
  }
  return Math.sqrt(sumSq / sampleCount);
}
