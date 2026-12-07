import { EventEmitter } from 'events'
import { parseRtpPacket, buildRtpPacket } from './packet'
import { pcmuDecode, pcmuEncode } from './pcmu'
import { pcmaDecode, pcmaEncode } from './pcma'
import type { Codec } from '../../shared/types'
import dgram from 'dgram'

/** G.711 frame: 20 ms @ 8 kHz = 160 samples = 320 bytes (matches a=ptime:20). */
const FRAME_BYTES = 320
const START_QUEUE_BYTES = FRAME_BYTES * 3
/** Cap the queue at 200 ms so a stalled renderer can't build up latency. */
const MAX_QUEUE_BYTES = FRAME_BYTES * 10

export interface AudioSessionConfig {
  localPort: number
  localAddress?: string
  remoteAddress: string
  remotePort: number
  audioJitterBuffer?: boolean
  codec: Codec
  ssrc: number
}

export interface RtpStats {
  packetsRx: number
  packetsTx: number
  bytesRx: number
  bytesTx: number
  firstRxAt: number
  lastRxAt: number
  firstTxAt: number
  lastTxAt: number
}

export class AudioSession extends EventEmitter {
  private socket: dgram.Socket | null = null
  private config: AudioSessionConfig
  private running = false
  private sendingPaused = false
  private seqNum = 0
  private timestamp = 0
  private clockRate: number
  private packetsRx = 0
  private packetsTx = 0
  private bytesRx = 0
  private bytesTx = 0
  private firstRxAt = 0
  private lastRxAt = 0
  private firstTxAt = 0
  private lastTxAt = 0
  private firstRxEmitted = false
  private pcmQueue = Buffer.alloc(0)
  private buffering = true
  private sendTimer: ReturnType<typeof setInterval> | null = null

  constructor(config: AudioSessionConfig) {
    super()
    this.config = {
      ...config,
      ssrc: (config.ssrc >>> 0) || ((Math.random() * 0xffffffff) >>> 0),
    }
    this.clockRate = config.codec === 'opus' ? 48000 : 8000
    this.seqNum = Math.floor(Math.random() * 65535)
    this.timestamp = (Math.random() * 0xffffffff) >>> 0
  }

  // Bind UDP socket — if preferred port busy, let OS pick and update call
  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.socket = dgram.createSocket({ type: 'udp4', reuseAddr: true })

      this.socket.on('message', (data: Buffer) => {
        this.handleIncomingPacket(data)
      })

      this.socket.on('error', (err) => {
        this.emit('error', err)
      })

      const onListen = () => {
        this.running = true
        if (this.config.audioJitterBuffer) {
          // Opt-in mode: pace captured audio into 20 ms RTP frames.
          this.sendTimer = setInterval(() => this.flushFrame(), 20)
        }
        this.emit('started')
        resolve()
      }

      this.socket.once('listening', onListen)

      try {
        // Bind to specific LAN IP so RTP source matches SDP (avoids Hyper-V 172.25.x)
        this.socket.bind(this.config.localPort, this.config.localAddress || undefined)
      } catch (err: any) {
        try {
          this.socket.bind(0, this.config.localAddress || undefined)
        } catch (err2: any) {
          reject(err2)
        }
      }
    })
  }

  stop() {
    this.running = false
    if (this.sendTimer) {
      clearInterval(this.sendTimer)
      this.sendTimer = null
    }
    this.pcmQueue = Buffer.alloc(0)
    this.buffering = true
    if (this.socket) {
      this.socket.close()
      this.socket = null
    }
    this.emit('stopped')
  }

  setSendingPaused(paused: boolean) {
    this.sendingPaused = paused
    if (paused) {
      this.pcmQueue = Buffer.alloc(0)
      this.buffering = true
    }
  }

  /** Int16LE @ 8 kHz PCM from the renderer — buffered, sent by flushFrame(). */
  sendAudio(pcmData: Buffer) {
    if (!this.socket || !this.running || this.sendingPaused || pcmData.length === 0) return

    // Default mode keeps the 1.0.38 behavior: each captured chunk is sent
    // immediately instead of waiting for the pacing queue.
    if (!this.config.audioJitterBuffer) {
      this.sendFrame(pcmData)
      return
    }

    this.pcmQueue = this.pcmQueue.length
      ? Buffer.concat([this.pcmQueue, pcmData])
      : Buffer.from(pcmData)
    if (this.pcmQueue.length > MAX_QUEUE_BYTES) {
      this.pcmQueue = this.pcmQueue.subarray(this.pcmQueue.length - MAX_QUEUE_BYTES)
    }
  }

  /** Refill after an underrun so brief capture delays don't cause repeated gaps. */
  private flushFrame() {
    if (!this.socket || !this.running || this.sendingPaused) return
    if (this.pcmQueue.length < FRAME_BYTES) {
      this.buffering = true
      return
    }
    if (this.config.audioJitterBuffer && this.buffering && this.pcmQueue.length < START_QUEUE_BYTES) return

    this.buffering = false
    const frame = this.pcmQueue.subarray(0, FRAME_BYTES)
    this.pcmQueue = this.pcmQueue.subarray(FRAME_BYTES)
    this.sendFrame(frame)
  }

  private sendFrame(frame: Buffer) {
    if (!this.socket || !this.running) return

    try {
      let encoded: Buffer
      switch (this.config.codec) {
        case 'PCMU':
          encoded = pcmuEncode(frame)
          break
        case 'PCMA':
          encoded = pcmaEncode(frame)
          break
        default:
          encoded = pcmuEncode(frame)
      }

      const pt = this.config.codec === 'PCMA' ? 8 : 0
      const pkt = buildRtpPacket(
        pt,
        this.seqNum,
        this.timestamp,
        this.config.ssrc,
        encoded
      )

      this.socket.send(pkt, 0, pkt.length, this.config.remotePort, this.config.remoteAddress)
      this.packetsTx += 1
      this.bytesTx += pkt.length
      const now = Date.now()
      if (!this.firstTxAt) this.firstTxAt = now
      this.lastTxAt = now
      this.seqNum = (this.seqNum + 1) & 0xffff
      // >>> 0 keeps unsigned 32-bit (JS & is signed and crashes writeUInt32BE)
      // 160 samples @ 8 kHz = 20 ms, matching the frame we just sent and a=ptime:20.
      this.timestamp = (this.timestamp + (this.clockRate === 8000 ? 160 : 960)) >>> 0
    } catch (err) {
      this.emit('error', err instanceof Error ? err : new Error(String(err)))
    }
  }

  getStats(): RtpStats {
    return {
      packetsRx: this.packetsRx,
      packetsTx: this.packetsTx,
      bytesRx: this.bytesRx,
      bytesTx: this.bytesTx,
      firstRxAt: this.firstRxAt,
      lastRxAt: this.lastRxAt,
      firstTxAt: this.firstTxAt,
      lastTxAt: this.lastTxAt,
    }
  }

  private handleIncomingPacket(data: Buffer) {
    const pkt = parseRtpPacket(data)
    if (!pkt) return

    this.packetsRx += 1
    this.bytesRx += data.length
    const now = Date.now()
    if (!this.firstRxAt) this.firstRxAt = now
    this.lastRxAt = now
    if (!this.firstRxEmitted) {
      this.firstRxEmitted = true
      this.emit('first-packet')
    }

    let decoded: Buffer
    switch (pkt.header.payloadType) {
      case 0:
        decoded = pcmuDecode(pkt.payload)
        break
      case 8:
        decoded = pcmaDecode(pkt.payload)
        break
      default:
        decoded = pcmuDecode(pkt.payload)
    }

    this.emit('audio', decoded)
  }

  getLocalPort(): number {
    if (this.socket) {
      return this.socket.address().port
    }
    return this.config.localPort
  }

  updateRemoteAddress(address: string, port: number) {
    this.config.remoteAddress = address
    this.config.remotePort = port
  }
}
