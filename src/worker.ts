// Knock Knock worker. Orca keeps it running while the plugin is enabled (it owns a status bar
// item), so this laptop stays discoverable and can receive messages with the panel closed.
//
// Trust model:
// - Beacons and /hello are unauthenticated hints. They can introduce a new peer, but never change
//   a linked peer's address, name or state.
// - A knock is an X25519 key exchange (src/secure.ts). After it, every request between the two
//   laptops is signed with the derived link key and every answer is signed back. The key is
//   never sent.
// - A linked peer's address changes only after the new address answers a signed challenge
//   (/verify), or when a correctly signed request arrives from it.
import { randomBytes, randomUUID } from 'node:crypto'
import { hostname, userInfo } from 'node:os'
import type { OrcaWorkerApi } from 'orca/worker'
import { checkWire, readForSend, reveal, saveIncoming, formatSize } from './files'
import { setupHandoffs } from './handoffs'
import {
  isLocalNetwork,
  lanAddresses,
  LanNode,
  MIN_PROTOCOL,
  PEER_TTL_MS,
  PeerError,
  PREFERRED_HTTP_PORT,
  PROTOCOL,
  SEAL_PROTOCOL,
  postJson,
  postJsonRaw,
  signedPost,
  SignedReply,
  type PeerSeen,
  type SignedFrom,
  type Signer
} from './lan'
import { deriveLinkKey, isPublicKey, newKeyPair, NonceCache, pairingCode, verifyRequest, verifyResponse } from './secure'

type StoredLink = {
  v: 2
  peerId: string
  name: string
  state: LinkState
  ip: string
  port: number
  since: number
  unread: number
  /** Link key (hex), known once both public keys are: incoming and connected links. */
  key?: string
  myPub?: string
  /** Kept only while our knock waits for an answer. */
  myPriv?: string
  theirPub?: string
  /** Their protocol, raised only on signed evidence or at the knock; 3+ means encrypted. */
  pv?: number
}

const MAX_MESSAGES = 300
const MAX_TEXT = 8000
const STATUS_ID = 'knock-knock-status'
const VERIFY_EVERY_MS = 15000
/** Everything to stop on deactivate (tests run two workers in one process). */
const cleanups = new Set<() => unknown>()

export default function activate(orca: OrcaWorkerApi): void {
  const peers = new Map<string, LanPeer>()
  let links: Record<string, StoredLink> = {}
  let selfId = ''
  let displayName = ''
  let viewing: string | null = null
  let notice: string | null = null
  const nonces = new NonceCache()
  const lastVerify = new Map<string, number>()
  const lastWarning = new Map<string, number>()
  /** Latest chat line per colleague, for the chat list. */
  const lastLine = new Map<string, { text: string; at: number; from: 'me' | 'them' }>()
  const preview = (m: ChatMessage) => ({
    text: m.file ? `📎 ${m.file.name}` : m.code ? `‹code› ${m.text.split('\n')[0].slice(0, 60)}` : m.text.slice(0, 120),
    at: m.at,
    from: m.from
  })
  const host = hostname().replace(/\.local$/, '')

  const defaultName = () => {
    let user = ''
    try {
      user = userInfo().username
    } catch {
      // no user name available
    }
    return user ? `${user} (${host})` : host
  }
  const me = () => ({ id: selfId, name: displayName || defaultName(), host })

  const log = (msg: string) => console.log(`[knock-knock] ${msg}`)
  const notify = (title: string, body?: string) => {
    void orca.host.call('notifications.show', { title, body }).catch(() => {})
  }

  // ---- storage -------------------------------------------------------------------------
  const saveLinks = () => orca.storage.set('links', JSON.parse(JSON.stringify(links)) as never)
  const chatKey = (peerId: string) => `chat:${peerId}`
  async function readChat(peerId: string): Promise<ChatMessage[]> {
    const v = await orca.storage.get(chatKey(peerId))
    return Array.isArray(v) ? (v as unknown as ChatMessage[]) : []
  }
  async function appendChat(peerId: string, message: ChatMessage): Promise<ChatMessage[]> {
    const list = await readChat(peerId)
    if (list.some((m) => m.id === message.id)) return list
    list.push(message)
    const trimmed = list.slice(-MAX_MESSAGES)
    await orca.storage.set(chatKey(peerId), trimmed as unknown as never)
    lastLine.set(peerId, preview(message))
    orca.panels.post('chat.message', { peerId, message })
    return trimmed
  }

  // ---- state for the panel ---------------------------------------------------------------
  function isOnline(p: LanPeer | undefined) {
    return !!p && Date.now() - p.lastSeen < PEER_TTL_MS
  }
  function state(): LanState {
    const peerList = [...peers.values()]
      .map((p) => {
        const l = links[p.id]
        // A linked peer always shows the name and address it proved, never a beacon's.
        return l
          ? { ...p, name: l.name, ip: l.ip, port: l.port, online: isOnline(p), outdated: false }
          : { ...p, online: isOnline(p), outdated: (p.v ?? 0) < MIN_PROTOCOL }
      })
      .filter((p) => p.online || links[p.id])
      .sort((a, b) => a.name.localeCompare(b.name))
    const linkList: LanLink[] = Object.values(links)
      .map((l) => ({
        peerId: l.peerId,
        name: l.name,
        state: l.state,
        since: l.since,
        unread: l.unread,
        online: isOnline(peers.get(l.peerId)),
        code: l.key ? pairingCode(l.key) : null,
        encrypted: (l.pv ?? 0) >= SEAL_PROTOCOL,
        last: lastLine.get(l.peerId) ?? null
      }))
      .sort((a, b) => b.since - a.since)
    return {
      me: { id: selfId, name: me().name, ips: lanAddresses().map((a) => a.ip), port: node.port, error: node.error, notice },
      peers: peerList,
      links: linkList
    }
  }

  let lastStatus = ''
  function changed() {
    const s = state()
    orca.panels.post('state.changed', JSON.parse(JSON.stringify(s)))
    const nearby = s.peers.filter((p) => p.online).length
    const unread = s.links.reduce((n, l) => n + l.unread, 0)
    const incoming = s.links.filter((l) => l.state === 'incoming').length
    const handoffsPending = handoffs?.pendingCount() ?? 0
    const attention = unread + incoming + handoffsPending
    const text = attention ? `Knock · ${attention} new` : `Knock · ${nearby} nearby`
    const key = `${text}|${attention > 0}`
    if (key !== lastStatus) {
      lastStatus = key
      void orca.host
        .call('statusBar.update', {
          id: STATUS_ID,
          text,
          tone: attention ? 'accent' : nearby ? 'success' : 'neutral',
          tooltip: node.error
            ? node.error
            : `${nearby} Orca nearby · ${incoming} knock(s) · ${unread} unread · ${handoffsPending} handoff(s) waiting. Open the Knock Knock panel.`
        })
        .catch(() => {})
    }
    return s
  }

  // ---- peers ----------------------------------------------------------------------------
  const from = () => ({ ...me(), port: node.port, v: PROTOCOL })

  function signer(l: StoredLink, withPub = false): Signer {
    if (!l.key || !node.port) throw new Error('Not connected to that Orca.')
    return { key: l.key, from: selfId, to: l.peerId, port: node.port, name: me().name, pub: withPub ? l.myPub : undefined, seal: (l.pv ?? 0) >= SEAL_PROTOCOL }
  }

  /** Beacons and /hello: hints only. */
  function sawPeer(p: PeerSeen) {
    if (p.id === selfId) return
    const prev = peers.get(p.id)
    const wasOnline = isOnline(prev)
    const link = links[p.id]
    if (link) {
      if (p.ip === link.ip && p.port === link.port) {
        peers.set(p.id, { id: p.id, name: link.name, host: prev?.host ?? p.host, ip: link.ip, port: link.port, v: p.v, lastSeen: Date.now(), online: true })
        if (!wasOnline) changed()
      } else if (link.state === 'connected') {
        // Somebody using this id at another address: believe it only if it can prove the key.
        void verifyAddress(p.id, p.ip, p.port)
      }
      return
    }
    peers.set(p.id, { ...p, lastSeen: Date.now(), online: true })
    if (!wasOnline) {
      // Introduce ourselves over HTTP: Wi-Fi often passes broadcasts one way only, so the side
      // that heard a beacon makes sure the other side learns about it too.
      void postJson(p.ip, p.port, '/hello', { from: from() }, 2500).catch(() => {})
    }
    if (!wasOnline || prev?.name !== p.name) changed()
  }

  /** Their protocol only ever goes up, and only from signed data or the knock itself. */
  function raiseProtocol(peerId: string, v: unknown) {
    const l = links[peerId]
    const n = Number(v)
    if (!l || !Number.isInteger(n) || n <= (l.pv ?? 0) || n > 99) return
    l.pv = n
    void saveLinks()
    changed()
  }

  /** A signed request or answer proved this peer is at this address. */
  function proven(peerId: string, ip: string, port: number, name?: string) {
    const l = links[peerId]
    if (!l) return
    const moved = l.ip !== ip || l.port !== port
    const renamed = !!name && name !== l.name
    if (moved || renamed) {
      Object.assign(l, { ip, port }, renamed ? { name } : {})
      void saveLinks()
    }
    const prev = peers.get(peerId)
    peers.set(peerId, { id: peerId, name: l.name, host: prev?.host ?? '', ip, port, v: PROTOCOL, lastSeen: Date.now(), online: true })
    if (moved || renamed || !isOnline(prev)) changed()
  }

  async function verifyAddress(peerId: string, ip: string, port: number) {
    const l = links[peerId]
    if (!l || l.state !== 'connected' || !l.key || !isLocalNetwork(ip)) return
    const now = Date.now()
    if (now - (lastVerify.get(peerId) ?? 0) < VERIFY_EVERY_MS) return
    lastVerify.set(peerId, now)
    try {
      const res = await signedPost(ip, port, '/verify', { challenge: randomBytes(16).toString('hex'), v: PROTOCOL }, signer(l), 3000)
      if (res.id !== peerId) return
      raiseProtocol(peerId, res.v)
      proven(peerId, ip, port, typeof res.name === 'string' ? res.name.slice(0, 80) : undefined)
      log(`${l.name} moved to ${ip}:${port} (verified)`)
    } catch {
      warnImpersonation(peerId, ip)
    }
  }

  function warnImpersonation(peerId: string, ip: string) {
    const l = links[peerId]
    if (!l) return
    const now = Date.now()
    if (now - (lastWarning.get(peerId) ?? 0) < 60000) return
    lastWarning.set(peerId, now)
    log(`ignored ${ip} claiming to be ${l.name}`)
    notify(
      `Ignored a device claiming to be ${l.name}`,
      `${ip} used ${l.name}'s id but couldn't prove it. If ${l.name} reinstalled Knock Knock, remove the connection and knock again.`
    )
  }

  function address(peerId: string): { ip: string; port: number } {
    const l = links[peerId]
    if (l) return { ip: l.ip, port: l.port }
    const p = peers.get(peerId)
    if (p) return { ip: p.ip, port: p.port }
    throw new Error('That Orca is not on the network right now.')
  }

  function fromBody(body: Record<string, unknown>, ip: string): PeerSeen {
    const f = body.from as Record<string, unknown> | undefined
    if (!f || typeof f.id !== 'string' || !f.id || f.id.length > 64 || !Number.isInteger(f.port)) {
      throw new Error('bad_from')
    }
    return {
      id: f.id,
      name: String(f.name ?? 'Orca').slice(0, 80),
      host: String(f.host ?? '').slice(0, 80),
      ip,
      port: f.port as number,
      v: Number(f.v) || 0
    }
  }

  // ---- network --------------------------------------------------------------------------
  const node = new LanNode(me, sawPeer, log)
  cleanups.add(() => node.stop())

  node.setAuthenticator(({ method, path, ip, signed, raw }) => {
    if (!selfId || signed.to !== selfId) return null
    const l = links[signed.from]
    if (!l) return null
    let key = l.key
    if (!key && l.state === 'outgoing' && (path === '/accept' || path === '/decline')) {
      // Finishing our knock: the answer carries their public key and must come from where we knocked.
      if (!l.myPriv || !l.myPub || !isPublicKey(signed.pub) || ip !== l.ip) return null
      key = deriveLinkKey(l.myPriv, signed.pub, selfId, l.peerId, l.myPub)
    }
    if (!key || !verifyRequest(key, method, path, signed, raw)) return null
    if (!nonces.use(signed.from, signed.nonce, signed.ts)) return null
    return key
  })

  /** Signed and from a connected peer: the only way anything acts for a linked peer. */
  function connectedOnly(f: SignedFrom): StoredLink {
    const l = links[f.peerId]
    if (!l || l.state !== 'connected') throw new Error('not_connected')
    if (f.sealed) raiseProtocol(f.peerId, SEAL_PROTOCOL)
    // Once a colleague has sent encrypted, plaintext from them is refused: no quiet downgrade.
    else if ((l.pv ?? 0) >= SEAL_PROTOCOL) throw new Error('must_encrypt')
    proven(f.peerId, f.ip, f.port, f.name)
    return l
  }

  const envMcp = process.env.KNOCK_MCP_PORT
  const handoffs = setupHandoffs({
    orca,
    connected: () =>
      Object.values(links)
        .filter((l) => l.state === 'connected')
        .map((l) => ({ peerId: l.peerId, name: l.name, online: isOnline(peers.get(l.peerId)) })),
    send: (peerId, path, body, timeoutMs) => {
      const l = links[peerId]
      if (!l || l.state !== 'connected') throw new Error('Not connected to that colleague.')
      return signedPost(l.ip, l.port, path, body, signer(l), timeoutMs)
    },
    handleSigned: (path, fn) =>
      node.handleSigned(path, async (body, f) => {
        connectedOnly(f)
        return fn(body, f.peerId)
      }),
    peerName: (peerId) => links[peerId]?.name ?? peers.get(peerId)?.name ?? '',
    encrypted: (peerId) => (links[peerId]?.pv ?? 0) >= SEAL_PROTOCOL,
    me,
    notify,
    log,
    changed: () => void changed(),
    mcpPort: envMcp !== undefined && envMcp !== '' ? Number(envMcp) : undefined
  })
  cleanups.add(() => handoffs.stop())

  node.handle('/hello', async (body, { ip }) => {
    if (body.from) sawPeer(fromBody(body, ip))
    return { ok: true, from: from() }
  })

  // The knock: unsigned by nature. It may create a request, or finish a crossing knock that
  // came from the address we knocked, but never touches an existing connection.
  node.handle('/connect', async (body, { ip }) => {
    const p = fromBody(body, ip)
    const pub = body.pub
    const nonce = body.nonce
    if (p.id === selfId || !isPublicKey(pub) || typeof nonce !== 'string' || !/^[0-9a-f]{32}$/.test(nonce)) {
      throw new Error('bad_knock')
    }
    const l = links[p.id]
    if (l?.state === 'connected') {
      if (l.key && l.myPub && l.theirPub === pub) {
        // The other half of a crossing knock that already settled here.
        return new SignedReply({ ok: true, status: 'connected', pub: l.myPub }, l.key, nonce)
      }
      warnImpersonation(p.id, ip)
      throw new Error('already_connected')
    }
    if (l?.state === 'outgoing') {
      // Both pressed Knock. Accept their key only from the address we knocked.
      if (ip !== l.ip || p.port !== l.port || !l.myPriv || !l.myPub) throw new Error('busy')
      const key = deriveLinkKey(l.myPriv, pub, selfId, p.id, l.myPub)
      Object.assign(l, { state: 'connected', key, theirPub: pub, since: Date.now(), pv: Math.max(l.pv ?? 0, p.v ?? 0) })
      delete l.myPriv
      await saveLinks()
      proven(p.id, ip, p.port)
      notify(`Connected to ${l.name}`, `Check the code ${pairingCode(key)} matches on their screen.`)
      return new SignedReply({ ok: true, status: 'connected', pub: l.myPub }, key, nonce)
    }
    if (l?.state === 'incoming' && (l.ip !== ip || l.port !== p.port)) throw new Error('busy')
    const kp = newKeyPair()
    links[p.id] = {
      v: 2,
      peerId: p.id,
      name: p.name,
      state: 'incoming',
      ip,
      port: p.port,
      since: Date.now(),
      unread: l?.unread ?? 0,
      key: deriveLinkKey(kp.priv, pub, selfId, p.id, kp.pub),
      myPub: kp.pub,
      theirPub: pub,
      pv: p.v
    }
    await saveLinks()
    peers.set(p.id, { ...p, lastSeen: Date.now(), online: true })
    changed()
    notify(`Knock knock! ${p.name} is knocking`, 'Open the Knock Knock panel to accept or decline.')
    return { ok: true, status: 'pending' }
  })

  /** The knocker gives up before an answer. Only from the knock's own address and key. */
  node.handle('/cancel', async (body, { ip }) => {
    const p = fromBody(body, ip)
    const l = links[p.id]
    if (!l || l.state !== 'incoming' || l.theirPub !== body.pub || l.ip !== ip) throw new Error('no_knock')
    delete links[p.id]
    await saveLinks()
    changed()
    return { ok: true }
  })

  node.handleSigned('/accept', async (_body, f) => {
    const l = links[f.peerId]
    if (!l || l.state !== 'outgoing' || !l.myPriv || !l.myPub || !f.pub) throw new Error('no_knock')
    const key = deriveLinkKey(l.myPriv, f.pub, selfId, l.peerId, l.myPub)
    Object.assign(l, { state: 'connected', key, theirPub: f.pub, since: Date.now() })
    delete l.myPriv
    await saveLinks()
    raiseProtocol(f.peerId, _body.v)
    proven(f.peerId, f.ip, f.port, f.name)
    notify(`${l.name} let you in`, `Check the code ${pairingCode(key)} matches on their screen.`)
    return { ok: true }
  })

  node.handleSigned('/decline', async (_body, f) => {
    const l = links[f.peerId]
    if (!l || l.state !== 'outgoing') throw new Error('no_knock')
    delete links[f.peerId]
    await saveLinks()
    changed()
    notify(`${l.name} declined your knock`)
    return { ok: true }
  })

  node.handleSigned('/disconnect', async (_body, f) => {
    connectedOnly(f)
    delete links[f.peerId]
    await saveLinks()
    await handoffs.peerRemoved(f.peerId)
    changed()
    return { ok: true }
  })

  node.handleSigned('/verify', async (body, f) => {
    connectedOnly(f)
    raiseProtocol(f.peerId, body.v)
    return { ok: true, id: selfId, name: me().name, v: PROTOCOL }
  })

  node.handleSigned('/message', async (body, f) => {
    const l = connectedOnly(f)
    const m = body.message as Record<string, unknown> | undefined
    if (!m || typeof m.id !== 'string' || typeof m.text !== 'string' || !m.text.trim()) throw new Error('bad_message')
    const message: ChatMessage = { id: m.id.slice(0, 64), from: 'them', text: m.text.slice(0, MAX_TEXT), at: Date.now() }
    const code = m.code as Record<string, unknown> | undefined
    if (code && typeof code.language === 'string') message.code = { language: code.language.replace(/[^\w+#.-]/g, '').slice(0, 20) || 'text' }
    await appendChat(f.peerId, message)
    if (viewing !== f.peerId) {
      l.unread += 1
      await saveLinks()
      notify(l.name, message.text.length > 140 ? `${message.text.slice(0, 140)}…` : message.text)
    }
    changed()
    return { ok: true }
  })

  // ---- panel requests -------------------------------------------------------------------
  async function connectTo(peerId: string): Promise<LanState> {
    const existing = links[peerId]
    if (existing?.state === 'connected') return state()
    if (existing?.state === 'incoming') return accept(peerId)
    if (existing?.state === 'outgoing') return state()
    const peer = peers.get(peerId)
    if (peer && (peer.v ?? 0) < MIN_PROTOCOL) throw new Error(`${peer.name} needs to update Knock Knock to 0.3 or later first.`)
    const { ip, port } = address(peerId)
    const kp = newKeyPair()
    const nonce = randomBytes(16).toString('hex')
    links[peerId] = {
      v: 2,
      peerId,
      name: peer?.name ?? 'Orca',
      pv: peer?.v,
      state: 'outgoing',
      ip,
      port,
      since: Date.now(),
      unread: 0,
      myPriv: kp.priv,
      myPub: kp.pub
    }
    await saveLinks()
    changed()
    try {
      const a = await postJsonRaw(ip, port, '/connect', { from: from(), pub: kp.pub, nonce })
      if (a.json.status === 'connected') {
        // They had knocked on us too: their answer must be signed with the key we now share.
        const theirPub = a.json.pub
        if (!isPublicKey(theirPub)) throw new Error('bad answer')
        const key = deriveLinkKey(kp.priv, theirPub, selfId, peerId, kp.pub)
        if (!verifyResponse(key, '/connect', nonce, a.status, a.text, a.headers['x-kk-sig'])) throw new Error('bad_response_signature')
        const l = links[peerId]
        if (l?.state === 'outgoing') {
          Object.assign(l, { state: 'connected', key, theirPub, since: Date.now() })
          delete l.myPriv
          await saveLinks()
        }
      }
    } catch (e) {
      if (links[peerId]?.state === 'outgoing') delete links[peerId]
      await saveLinks()
      changed()
      throw new Error(`Could not reach ${peer?.name ?? 'that Orca'}: ${(e as Error).message}`)
    }
    return changed()
  }

  async function accept(peerId: string): Promise<LanState> {
    const l = links[peerId]
    if (!l || l.state !== 'incoming') return state()
    await signedPost(l.ip, l.port, '/accept', { v: PROTOCOL }, signer(l, true))
    l.state = 'connected'
    l.since = Date.now()
    await saveLinks()
    return changed()
  }

  async function dropLink(peerId: string): Promise<LanState> {
    const l = links[peerId]
    if (!l) return state()
    delete links[peerId]
    await saveLinks()
    await handoffs.peerRemoved(peerId)
    // Tell the other side, but don't fail if it is offline.
    const tell =
      l.state === 'outgoing'
        ? postJson(l.ip, l.port, '/cancel', { from: from(), pub: l.myPub }, 2500)
        : l.state === 'incoming'
          ? signedPost(l.ip, l.port, '/decline', {}, signer(l, true), 2500)
          : signedPost(l.ip, l.port, '/disconnect', {}, signer(l), 2500)
    await tell.catch(() => {})
    return changed()
  }

  orca.panels.handle('state.get', async () => JSON.parse(JSON.stringify(state())))
  orca.panels.handle('peers.refresh', async () => {
    node.beacon(true)
    await new Promise((r) => setTimeout(r, 600))
    return changed()
  })
  orca.panels.handle('peer.connect', async ({ peerId }) => connectTo(peerId))
  orca.panels.handle('peer.connectAddress', async ({ address: raw }) => {
    const m = String(raw).trim().match(/^([^\s:]+)(?::(\d{1,5}))?$/)
    if (!m) throw new Error('Use an address like 192.168.1.20 or 192.168.1.20:47820')
    const ip = m[1]
    const port = m[2] ? Number(m[2]) : PREFERRED_HTTP_PORT
    if (!isLocalNetwork(ip)) throw new Error('Only local network (LAN or Tailscale) addresses are allowed.')
    const res = await postJson(ip, port, '/hello', { from: from() }).catch((e) => {
      throw new Error(`No Knock Knock at ${ip}:${port} (${(e as Error).message})`)
    })
    const f = res.from as Record<string, unknown> | undefined
    if (!f || typeof f.id !== 'string') throw new Error('That address did not answer like Knock Knock.')
    if (f.id === selfId) throw new Error('That is this laptop.')
    if (links[f.id]) throw new Error(`You already have a connection with ${links[f.id].name}.`)
    sawPeer({ id: f.id, name: String(f.name ?? 'Orca'), host: String(f.host ?? ''), ip, port: Number(f.port) || port, v: Number(f.v) || 0 })
    return connectTo(f.id)
  })
  orca.panels.handle('link.accept', async ({ peerId }) => accept(peerId))
  orca.panels.handle('link.decline', async ({ peerId }) => dropLink(peerId))
  orca.panels.handle('link.disconnect', async ({ peerId }) => dropLink(peerId))
  orca.panels.handle('notice.dismiss', async () => {
    notice = null
    await orca.storage.delete('notice')
    return changed()
  })
  orca.panels.handle('chat.get', async ({ peerId }) => readChat(peerId))
  orca.panels.handle('chat.view', async ({ peerId }) => {
    viewing = peerId
    return { ok: true as const }
  })
  orca.panels.handle('chat.read', async ({ peerId }) => {
    if (links[peerId] && links[peerId].unread) {
      links[peerId].unread = 0
      await saveLinks()
    }
    return changed()
  })
  async function sendSigned(l: StoredLink, path: string, body: Record<string, unknown>, timeoutMs?: number) {
    try {
      return await signedPost(l.ip, l.port, path, body, signer(l), timeoutMs)
    } catch (e) {
      // Only a refusal signed with the link key may end the connection.
      if (e instanceof PeerError && e.signed && e.message === 'not_connected') {
        delete links[l.peerId]
        await saveLinks()
        changed()
        throw new Error('They are no longer connected. Press Knock to ask again.')
      }
      if (e instanceof PeerError && e.message === 'unknown_path') throw new Error(`${l.name} needs Knock Knock 0.4 or later for this.`)
      throw new Error(`Not delivered: ${(e as Error).message}`)
    }
  }

  orca.panels.handle('chat.send', async ({ peerId, text, language }) => {
    const l = links[peerId]
    if (!l || l.state !== 'connected') throw new Error('Not connected to that Orca.')
    const lang = typeof language === 'string' ? language.replace(/[^\w+#.-]/g, '').slice(0, 20) : ''
    // Code keeps its indentation; plain messages are trimmed.
    const clean = (lang ? String(text).replace(/^\s*\n/, '').trimEnd() : String(text).trim()).slice(0, MAX_TEXT)
    if (!clean.trim()) return readChat(peerId)
    const message: ChatMessage = { id: randomUUID(), from: 'me', text: clean, at: Date.now() }
    if (lang) message.code = { language: lang }
    await sendSigned(l, '/message', { message: { id: message.id, text: clean, ...(lang ? { code: { language: lang } } : {}) } })
    return appendChat(peerId, message)
  })

  orca.panels.handle('chat.sendFile', async ({ peerId, path }) => {
    const l = links[peerId]
    if (!l || l.state !== 'connected') throw new Error('Not connected to that Orca.')
    if ((l.pv ?? 0) < SEAL_PROTOCOL) throw new Error(`${l.name} needs Knock Knock 0.4 or later to receive files.`)
    const paths = String(path).split('\n').map((p) => p.trim()).filter(Boolean)
    if (!paths.length) throw new Error('Enter the path of a file, like ~/Desktop/report.pdf')
    const { wire, refs } = await readForSend(paths)
    let list = await readChat(peerId)
    for (let i = 0; i < wire.length; i++) {
      const message: ChatMessage = { id: randomUUID(), from: 'me', text: refs[i].name, at: Date.now(), file: refs[i] }
      await sendSigned(l, '/file', { message: { id: message.id, file: wire[i] } }, 60000)
      list = await appendChat(peerId, message)
      void handoffs.record({ peerId, event: 'file_sent', title: refs[i].name, detail: formatSize(refs[i].size) })
    }
    return list
  })

  orca.panels.handle('file.reveal', async ({ path }) => {
    await reveal(String(path))
    return { ok: true as const }
  })

  node.handleSigned('/file', async (body, f) => {
    const l = connectedOnly(f)
    if (!f.sealed) throw new Error('must_encrypt')
    const m = body.message as Record<string, unknown> | undefined
    if (!m || typeof m.id !== 'string') throw new Error('bad_message')
    const ref = await saveIncoming([l.name], checkWire(m.file))
    const message: ChatMessage = { id: m.id.slice(0, 64), from: 'them', text: ref.name, at: Date.now(), file: ref }
    await appendChat(f.peerId, message)
    if (viewing !== f.peerId) {
      l.unread += 1
      await saveLinks()
      notify(`${l.name} sent you a file`, `${ref.name} (${formatSize(ref.size)}) is in Downloads › Knock Knock.`)
    }
    void handoffs.record({ peerId: f.peerId, event: 'file_received', title: ref.name, detail: formatSize(ref.size) })
    changed()
    return { ok: true }
  })

  orca.commands.register('knock-knock.status', () => {
    const s = state()
    const nearby = s.peers.filter((p) => p.online)
    const lines = [
      `You are "${s.me.name}" on ${s.me.ips.join(', ') || 'no network'}:${s.me.port ?? '-'}`,
      nearby.length ? `Nearby: ${nearby.map((p) => p.name).join(', ')}` : 'No other Orca seen on this network yet.',
      'Open the Knock Knock panel in the right sidebar to connect and chat.'
    ]
    return lines.join('\n')
  })

  // ---- start ----------------------------------------------------------------------------
  void (async () => {
    const storedId = await orca.storage.get('selfId')
    selfId = typeof storedId === 'string' && storedId ? storedId : randomUUID()
    if (selfId !== storedId) await orca.storage.set('selfId', selfId)
    const storedLinks = await orca.storage.get('links')
    const loaded = storedLinks && typeof storedLinks === 'object' ? (storedLinks as unknown as Record<string, StoredLink>) : {}
    // Connections from before 0.3 used a shared token sent in every request: drop them.
    const old = Object.values(loaded).filter((l) => l.v !== 2)
    links = Object.fromEntries(Object.entries(loaded).filter(([, l]) => l.v === 2))
    for (const id of Object.keys(links)) {
      const list = await readChat(id)
      if (list.length) lastLine.set(id, preview(list[list.length - 1]))
    }
    const storedNotice = await orca.storage.get('notice')
    notice = typeof storedNotice === 'string' ? storedNotice : null
    if (old.length) {
      notice = `Knock Knock now protects connections with keys. Knock on ${old.map((l) => l.name).join(', ')} again (they need 0.3 too).`
      await orca.storage.set('notice', notice)
      await saveLinks()
    }
    const n = await orca.settings.get('displayName').catch(() => undefined)
    displayName = typeof n === 'string' ? n.trim() : ''
    orca.settings.onDidChange(async ({ key }) => {
      if (key !== 'displayName') return
      const v = await orca.settings.get('displayName')
      displayName = typeof v === 'string' ? v.trim() : ''
      node.beacon(false)
      changed()
    })
    try {
      await node.start()
    } catch (e) {
      log(`start failed: ${(e as Error).message}`)
    }
    await handoffs.start().catch((e) => log(`handoffs failed: ${(e as Error).message}`))
    changed()
    // Tell connected peers where we are now (the port may have changed). The request is signed,
    // so this is the proof they need to update our address; a beacon alone never is.
    for (const l of Object.values(links)) {
      if (l.state !== 'connected' || !node.port) continue
      void signedPost(l.ip, l.port, '/verify', { hello: true, v: PROTOCOL }, signer(l), 3000)
        .then((res) => {
          if (res.id === l.peerId) raiseProtocol(l.peerId, res.v)
          if (res.id === l.peerId) proven(l.peerId, l.ip, l.port, typeof res.name === 'string' ? res.name.slice(0, 80) : undefined)
        })
        .catch(() => {})
    }
    // Mark peers offline when their beacons stop.
    const sweep = setInterval(() => {
      let dirty = false
      for (const p of peers.values()) {
        if (p.online && !isOnline(p)) {
          p.online = false
          dirty = true
        }
      }
      if (dirty) changed()
    }, 2000)
    cleanups.add(() => clearInterval(sweep))
  })()
}

export async function deactivate(): Promise<void> {
  const all = [...cleanups]
  cleanups.clear()
  await Promise.all(all.map((fn) => fn()))
}
