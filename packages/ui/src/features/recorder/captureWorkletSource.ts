/**
 * Self-contained AudioWorkletProcessor source loaded via Blob URL so it works
 * uniformly across Vite web, library builds, and Tauri desktop without bundler
 * path fragility. Computes live peak/RMS/clip and an approximate IEC 61672 A-weighted RMS over
 * blocks of `LEVEL_BLOCK_MS` (no fast/slow time weighting), and emits lossless 16-bit
 * interleaved PCM chunks with envelope data.
 */
export const CAPTURE_WORKLET_PROCESSOR_NAME = 'cesta-field-capture'

/** Length of one level reading: the worklet averages power over blocks of about this length. */
export const LEVEL_BLOCK_MS = 1000 / 30

export const CAPTURE_WORKLET_SOURCE = `
const ENVELOPE_BLOCKS = 16;

class CestaFieldCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const weighting = options?.processorOptions?.aWeighting;
    this.sections = weighting?.sections ? Float64Array.from(weighting.sections.flat()) : null;
    this.weightGain = weighting?.gain ?? 1;
    this.filterState = [new Float64Array(6), new Float64Array(6)];
    this.aPower = new Float32Array(128);
    this.recording = false;
    this.channels = 1;
    this.chunkFrames = Math.round(sampleRate * 2);
    this.buffer = null;
    this.frames = 0;
    this.recordedFrames = 0;
    this.inputChannels = 0;
    this.levelEvery = Math.max(128, Math.round(sampleRate / 30));
    this.resetLevels();
    this.resetEnvelope();
    this.port.onmessage = ({ data }) => this.command(data);
  }

  command(data) {
    if (data.type === 'record') {
      this.channels = Math.max(1, Math.min(2, data.channels || 1));
      this.maxFrames = data.maxFrames ?? Infinity;
      this.chunkFrames = data.chunkFrames || this.chunkFrames;
      this.buffer = new Int16Array(this.chunkFrames * this.channels);
      this.frames = 0;
      this.recordedFrames = 0;
      this.resetEnvelope();
      this.recording = true;
    } else if (data.type === 'pause') {
      this.recording = false;
    } else if (data.type === 'resume') {
      if (this.buffer) this.recording = true;
    } else if (data.type === 'stop') {
      this.recording = false;
      this.flush();
      this.buffer = null;
      this.port.postMessage({ type: 'stopped', recordedFrames: this.recordedFrames });
    }
  }

  resetLevels() {
    this.peak = [0, 0];
    this.sumSq = [0, 0];
    this.sumSqA = 0;
    this.clip = [false, false];
    this.levelFrames = 0;
  }

  resetEnvelope() {
    this.blockSize = Math.max(1, Math.floor(this.chunkFrames / ENVELOPE_BLOCKS));
    this.envMin = [];
    this.envMax = [];
    this.envRms = [];
    this.envRmsA = [];
    this.blockMin = Infinity;
    this.blockMax = -Infinity;
    this.blockSq = 0;
    this.blockSqA = 0;
    this.blockCount = 0;
  }

  closeBlock() {
    if (!this.blockCount) return;
    this.envMin.push(this.blockMin);
    this.envMax.push(this.blockMax);
    this.envRms.push(Math.sqrt(this.blockSq / this.blockCount));
    if (this.sections) this.envRmsA.push(Math.sqrt(this.blockSqA / this.blockCount));
    this.blockMin = Infinity;
    this.blockMax = -Infinity;
    this.blockSq = 0;
    this.blockSqA = 0;
    this.blockCount = 0;
  }

  weigh(samples, channel, measured) {
    const state = this.filterState[channel];
    const sections = this.sections;
    const power = this.aPower;
    const gain = this.weightGain;
    let sum = 0;
    for (let i = 0; i < samples.length; i += 1) {
      let x = samples[i] * gain;
      for (let s = 0; s < 3; s += 1) {
        const c = s * 5;
        const offset = s * 2;
        const y = sections[c] * x + state[offset];
        state[offset] = sections[c + 1] * x - sections[c + 3] * y + state[offset + 1];
        state[offset + 1] = sections[c + 2] * x - sections[c + 4] * y;
        x = y;
      }
      const sq = (x * x) / measured;
      power[i] = channel === 0 ? sq : power[i] + sq;
      sum += sq;
    }
    this.sumSqA += sum;
  }

  flush() {
    if (!this.buffer || !this.frames) return;
    this.closeBlock();
    const data = this.buffer.slice(0, this.frames * this.channels).buffer;
    this.port.postMessage(
      {
        type: 'chunk',
        data,
        frames: this.frames,
        envelope: this.sections
          ? { min: this.envMin, max: this.envMax, rms: this.envRms, rmsA: this.envRmsA }
          : { min: this.envMin, max: this.envMax, rms: this.envRms },
      },
      [data],
    );
    this.frames = 0;
    this.envMin = [];
    this.envMax = [];
    this.envRms = [];
    this.envRmsA = [];
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    if (input.length !== this.inputChannels) {
      this.inputChannels = input.length;
      this.port.postMessage({ type: 'format', channels: input.length });
    }
    const length = input[0].length;
    const measured = Math.min(2, input.length);
    if (this.sections && this.aPower.length < length) this.aPower = new Float32Array(length);
    for (let ch = 0; ch < measured; ch += 1) {
      const samples = input[ch];
      let peak = this.peak[ch];
      let sumSq = this.sumSq[ch];
      for (let i = 0; i < length; i += 1) {
        const v = samples[i];
        const mag = v < 0 ? -v : v;
        if (mag > peak) peak = mag;
        sumSq += v * v;
        if (mag >= 0.999) this.clip[ch] = true;
      }
      this.peak[ch] = peak;
      this.sumSq[ch] = sumSq;
      if (this.sections) this.weigh(samples, ch, measured);
    }
    this.levelFrames += length;

    if (this.recording && this.buffer) {
      const channels = this.channels;
      // Mono from a multichannel input is an explicit mix of the first two channels; stereo is
      // never made up from one channel (the session records mono when the input is mono).
      const mixMono = channels === 1 && input.length > 1;
      for (let i = 0; i < length; i += 1) {
        let mixed = 0;
        if (mixMono) {
          const v = Math.max(-1, Math.min(1, (input[0][i] + input[1][i]) / 2));
          mixed = v;
          this.buffer[this.frames] = v < 0 ? Math.round(v * 0x8000) : Math.round(v * 0x7fff);
        } else {
          for (let ch = 0; ch < channels; ch += 1) {
            const src = input[Math.min(ch, input.length - 1)];
            const v = Math.max(-1, Math.min(1, src[i]));
            mixed += v;
            this.buffer[this.frames * channels + ch] =
              v < 0 ? Math.round(v * 0x8000) : Math.round(v * 0x7fff);
          }
          mixed /= channels;
        }
        if (mixed < this.blockMin) this.blockMin = mixed;
        if (mixed > this.blockMax) this.blockMax = mixed;
        this.blockSq += mixed * mixed;
        if (this.sections) this.blockSqA += this.aPower[i];
        this.blockCount += 1;
        if (this.blockCount >= this.blockSize) this.closeBlock();
        this.frames += 1;
        this.recordedFrames += 1;
        if (this.frames >= this.chunkFrames) this.flush();
        if (this.recordedFrames >= this.maxFrames) {
          this.recording = false;
          this.flush();
          this.port.postMessage({ type: 'limit' });
          break;
        }
      }
    }

    if (this.levelFrames >= this.levelEvery) {
      const frames = this.levelFrames;
      this.port.postMessage({
        type: 'level',
        peak: this.peak.slice(0, measured),
        rms: this.sumSq.slice(0, measured).map((sum) => Math.sqrt(sum / frames)),
        rmsA: this.sections ? Math.sqrt(this.sumSqA / frames) : null,
        clip: this.clip.slice(0, measured),
        recordedFrames: this.recordedFrames,
      });
      this.resetLevels();
    }
    return true;
  }
}

registerProcessor('${CAPTURE_WORKLET_PROCESSOR_NAME}', CestaFieldCaptureProcessor);
`
