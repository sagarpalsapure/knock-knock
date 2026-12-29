// LAN discovery and messaging, plain Node with no Orca calls, so it can be tested on its own and
// reused by tools/fake-peer.mjs.
//
// Discovery: every BEACON_MS each node broadcasts a small JSON beacon on UDP DISCOVERY_PORT
// (to 255.255.255.255 and to each interface's directed broadcast address). A node that
// hears a new peer answers it straight away, so two laptops find each other in about a second.
// Messaging: each node runs a tiny HTTP server; the beacon carries its port. Every call is a
// JSON POST, accepted only from private, link-local, loopback or Tailscale addresses.
import { createSocket, type Socket } from 'node:dgram'
import { createServer, request, type IncomingMessage, type Server } from 'node:http'
import { networkInterfaces } from 'node:os'

export const APP = 'knock-knock'
export const PROTOCOL = 1
export const DISCOVERY_PORT = 47821
export const PREFERRED_HTTP_PORT = 47820
export const BEACON_MS = 3000
export const PEER_TTL_MS = 10000
const MAX_BODY = 64 * 1024

export type Beacon = {
  app: typeof APP
  v: number
  id: string
  name: string
  host: string
  port: number
  /** True when the sender wants an immediate beacon back. */
  ask?: boolean
}

export type Identity = { id: string; name: string; host: string }

export type PeerSeen = { id: string; name: string; host: string; ip: string; port: number }

export type Handler = (body: Record<string, unknown>, from: { ip: string }) => Promise<unknown>

export function normaliseIp(ip: string | undefined): string {
  if (!ip) return ''
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip
}

/** Private, link-local, loopback, CGNAT/Tailscale and IPv6 ULA/link-local addresses. */
export function isLocalNetwork(rawIp: string | undefined): boolean {
  const ip = normaliseIp(rawIp)
  if (ip === '::1') return true
  const lower = ip.toLowerCase()
  if (lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) return true
  const parts = ip.split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false
  const [a, b] = parts
  return (
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127)
  )
}

/** This machine's IPv4 LAN addresses with their directed broadcast addresses. */
export function lanAddresses(): { ip: string; broadcast: string }[] {
  const out: { ip: string; broadcast: string }[] = []
  for (const list of Object.values(networkInterfaces())) {
    for (const nic of list ?? []) {
      if (nic.family !== 'IPv4' || nic.internal) continue
      const ip = nic.address.split('.').map(Number)
      const mask = nic.netmask.split('.').map(Number)
      const broadcast = ip.map((octet, i) => (octet | (~mask[i] & 255)) & 255).join('.')
      out.push({ ip: nic.address, broadcast })
    }
  }
  return out
}

export function parseBeacon(buf: Buffer): Beacon | null {
  if (buf.length > 2048) return null
  try {
    const b = JSON.parse(buf.toString('utf8'))
    if (
      b &&
      b.app === APP &&
      typeof b.id === 'string' &&
      b.id.length > 0 &&
      b.id.length <= 64 &&
      typeof b.name === 'string' &&
      typeof b.host === 'string' &&
      Number.isInteger(b.port) &&
      b.port > 0 &&
      b.port < 65536
    ) {
      return {
        app: APP,
        v: Number(b.v) || 0,
        id: b.id,
        name: b.name.slice(0, 80),
        host: b.host.slice(0, 80),
        port: b.port,
        ask: b.ask === true
      }
    }
  } catch {
    // not ours
  }
  return null
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_BODY) {
        reject(new Error('too_large'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

/** POST JSON to a peer's Knock Knock server. Rejects on network errors and non-2xx answers. */
export function postJson(
  ip: string,
  port: number,
  path: string,
  body: unknown,
  timeoutMs = 5000
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body))
    const req = request(
      {
        host: ip,
        port,
        path,
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': data.length },
        timeout: timeoutMs
      },
      (res) => {
        readBody(res)
          .then((text) => {
            let json: Record<string, unknown> = {}
            try {
              json = text ? JSON.parse(text) : {}
            } catch {
              // keep {}
            }
            if ((res.statusCode ?? 500) >= 300) {
              reject(new Error(String(json.error ?? `HTTP ${res.statusCode}`)))
            } else resolve(json)
          })
          .catch(reject)
      }
    )
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
    req.end(data)
  })
}

export class LanNode {
  private udp: Socket | null = null
  private server: Server | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private handlers = new Map<string, Handler>()
  port: number | null = null
  error: string | null = null

  private identity: () => Identity
  private onPeer: (peer: PeerSeen) => void
  private log: (msg: string) => void

  constructor(identity: () => Identity, onPeer: (peer: PeerSeen) => void, log: (msg: string) => void = () => {}) {
    this.identity = identity
    this.onPeer = onPeer
    this.log = log
  }

  handle(path: string, handler: Handler): void {
    this.handlers.set(path, handler)
  }

  async start(): Promise<void> {
    await this.startHttp()
    await this.startUdp()
    this.beacon(true)
    this.timer = setInterval(() => this.beacon(false), BEACON_MS)
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.udp?.close()
    this.udp = null
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()))
    this.server = null
  }

  private startHttp(): Promise<void> {
    const server = createServer(async (req, res) => {
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(JSON.stringify(body))
      }
      const ip = normaliseIp(req.socket.remoteAddress)
      if (!isLocalNetwork(ip)) return send(403, { error: 'not_local_network' })
      if (req.method !== 'POST') return send(405, { error: 'post_only' })
      const handler = this.handlers.get(req.url ?? '')
      if (!handler) return send(404, { error: 'unknown_path' })
      try {
        const text = await readBody(req)
        const body = text ? JSON.parse(text) : {}
        if (!body || typeof body !== 'object') return send(400, { error: 'bad_json' })
        send(200, (await handler(body, { ip })) ?? { ok: true })
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        send(msg === 'too_large' ? 413 : 400, { error: msg })
      }
    })
    this.server = server
    const listen = (port: number) =>
      new Promise<number>((resolve, reject) => {
        const onError = (e: Error) => reject(e)
        server.once('error', onError)
        server.listen(port, '0.0.0.0', () => {
          server.off('error', onError)
          const addr = server.address()
          resolve(typeof addr === 'object' && addr ? addr.port : port)
        })
      })
    return listen(PREFERRED_HTTP_PORT)
      .catch(() => listen(0))
      .then((port) => {
        this.port = port
        this.log(`http listening on ${port}`)
      })
      .catch((e) => {
        this.error = `Could not open the message port: ${e.message}`
        throw e
      })
  }

  private startUdp(): Promise<void> {
    return new Promise((resolve) => {
      const udp = createSocket({ type: 'udp4', reuseAddr: true })
      this.udp = udp
      udp.on('error', (e) => {
        this.error = `Discovery port ${DISCOVERY_PORT} failed: ${e.message}`
        this.log(this.error)
        resolve()
      })
      udp.on('message', (buf, rinfo) => {
        const b = parseBeacon(buf)
        if (!b || b.id === this.identity().id) return
        if (!isLocalNetwork(rinfo.address)) return
        this.onPeer({ id: b.id, name: b.name, host: b.host, ip: normaliseIp(rinfo.address), port: b.port })
        if (b.ask) this.sendBeacon(rinfo.address, false)
      })
      udp.bind(DISCOVERY_PORT, () => {
        try {
          udp.setBroadcast(true)
        } catch (e) {
          this.log(`setBroadcast failed: ${String(e)}`)
        }
        resolve()
      })
    })
  }

  private beaconBytes(ask: boolean): Buffer | null {
    if (!this.port) return null
    const me = this.identity()
    const b: Beacon = { app: APP, v: PROTOCOL, id: me.id, name: me.name, host: me.host, port: this.port }
    if (ask) b.ask = true
    return Buffer.from(JSON.stringify(b))
  }

  private sendBeacon(address: string, ask: boolean): void {
    const bytes = this.beaconBytes(ask)
    if (!bytes || !this.udp) return
    this.udp.send(bytes, DISCOVERY_PORT, address, () => {})
  }

  /** Broadcast our beacon; `ask` asks everyone to answer at once (used on start and refresh). */
  beacon(ask: boolean): void {
    // 127.0.0.1 lets two Orca on one machine (or tests) find each other; macOS does not
    // deliver a host's own broadcasts back to it.
    const targets = new Set(['255.255.255.255', '127.0.0.1', ...lanAddresses().map((a) => a.broadcast)])
    for (const t of targets) this.sendBeacon(t, ask)
  }
}
