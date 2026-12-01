/**
 * Mic capture on the audio rendering thread.
 *
 * Chromium throttles ScriptProcessor callbacks when the window is hidden or
 * minimized, which cuts outgoing audio mid-call. AudioWorklet runs on the
 * real-time audio thread instead and emits exactly 20 ms of 8 kHz Int16 PCM
 * per message, matching a=ptime:20 and the RTP timestamp increment (+160).
 */
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.gain = 2
    // 20 ms at the context rate; 160 output samples after 8 kHz decimation.
    this.frameInput = Math.round(sampleRate * 0.02)
    this.frameOutput = Math.round(this.frameInput * (8000 / sampleRate)) || 160
    this.pending = new Float32Array(0)

    this.port.onmessage = (event) => {
      const gain = event.data && event.data.gain
      if (typeof gain === 'number' && Number.isFinite(gain)) this.gain = gain
    }
  }

  process(inputs, outputs) {
    const output = outputs[0] && outputs[0][0]
    if (output) output.fill(0) // keep the node alive; never play mic locally

    const input = inputs[0] && inputs[0][0]
    if (!input || input.length === 0) return true

    let chunk = input
    if (this.pending.length) {
      chunk = new Float32Array(this.pending.length + input.length)
      chunk.set(this.pending, 0)
      chunk.set(input, this.pending.length)
    }

    let offset = 0
    while (chunk.length - offset >= this.frameInput) {
      const pcm = new Int16Array(this.frameOutput)
      for (let i = 0; i < this.frameOutput; i++) {
        const from = Math.floor((i * this.frameInput) / this.frameOutput)
        const to = Math.floor(((i + 1) * this.frameInput) / this.frameOutput)
        let sum = 0
        for (let j = from; j < to; j++) sum += chunk[offset + j] || 0
        let s = (sum / Math.max(1, to - from)) * this.gain
        s = s < -1 ? -1 : s > 1 ? 1 : s
        pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff
      }
      this.port.postMessage(pcm.buffer, [pcm.buffer])
      offset += this.frameInput
    }

    this.pending = offset > 0 ? chunk.slice(offset) : chunk
    return true
  }
}

registerProcessor('pcm-capture', PcmCaptureProcessor)
