// Knock Knock worker. Orca keeps it running while the plugin is enabled (it owns a status bar
// item), so this laptop stays discoverable and can receive messages with the panel closed.
// Peers seen on the network live in memory; links (connections) and chats live in storage.
import { randomBytes, randomUUID } from 'node:crypto'
import { hostname, userInfo } from 'node:os'
import type { OrcaWorkerApi } from 'orca/worker'
import { setupHandoffs } from './handoffs'
import { isLocalNetwork, lanAddresses, LanNode, PEER_TTL_MS, PREFERRED_HTTP_PORT, postJson, type PeerSeen } from './lan'

type StoredLink = {
  peerId: string
  name: string
  state: LinkState
  token: string
  ip: string
  port: number
  since: number
  unread: number
  /** The token this side offered when it pressed Connect, to recognise a crossing request. */
  offered?: string
}

const MAX_MESSAGES = 300
const MAX_TEXT = 8000
const STATUS_ID = 'knock-knock-status'
/** Everything to stop on deactivate (tests run two workers in one process). */
const cleanups = new Set<() => unknown>()

export default function activate(orca: OrcaWorkerApi): void {
  const peers = new Map<string, LanPeer>()
  let links: Record<string, StoredLink> = {}
  let selfId = ''
  let displayName = ''
  let viewing: string | null = null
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
  const saveLinks = () => orca.storage.set('links', links as unknown as never)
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
    orca.panels.post('chat.message', { peerId, message })
    return trimmed
  }

  // ---- state for the panel ---------------------------------------------------------------
  function isOnline(p: LanPeer | undefined) {
    return !!p && Date.now() - p.lastSeen < PEER_TTL_MS
  }
  function state(): LanState {
    const peerList = [...peers.values()]
      .map((p) => ({ ...p, online: isOnline(p) }))
      .filter((p) => p.online || links[p.id])
      .sort((a, b) => a.name.localeCompare(b.name))
    const linkList = Object.values(links)
      .map((l) => ({
        peerId: l.peerId,
        name: peers.get(l.peerId)?.name ?? l.name,
        state: l.state,
        since: l.since,
        unread: l.unread,
        online: isOnline(peers.get(l.peerId))
      }))
      .sort((a, b) => b.since - a.since)
    return {
      me: { id: selfId, name: me().name, ips: lanAddresses().map((a) => a.ip), port: node.port, error: node.error },
      peers: peerList,
      links: linkList
    }
  }

  let lastStatus = ''
  function changed() {
    const s = state()
    orca.panels.post('state.changed', s)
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
  function sawPeer(p: PeerSeen) {
    const prev = peers.get(p.id)
    const wasOnline = isOnline(prev)
    peers.set(p.id, { ...p, lastSeen: Date.now(), online: true })
    const link = links[p.id]
    if (link && (link.ip !== p.ip || link.port !== p.port || link.name !== p.name)) {
      Object.assign(link, { ip: p.ip, port: p.port, name: p.name })
      void saveLinks()
    }
    if (!wasOnline) {
      // Introduce ourselves over HTTP: Wi-Fi often passes broadcasts one way only, so the side
      // that heard a beacon makes sure the other side learns about it too.
      void postJson(p.ip, p.port, '/hello', { from: from() }, 2500).catch(() => {})
    }
    if (!wasOnline || prev?.name !== p.name) changed()
  }

  function address(peerId: string): { ip: string; port: number } {
    const p = peers.get(peerId)
    if (p) return { ip: p.ip, port: p.port }
    const l = links[peerId]
    if (l) return { ip: l.ip, port: l.port }
    throw new Error('That Orca is not on the network right now.')
  }

  const from = () => ({ ...me(), port: node.port })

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
      port: f.port as number
    }
  }

  function tokenOk(peerId: string, body: Record<string, unknown>, states: LinkState[]) {
    const l = links[peerId]
    return !!l && states.includes(l.state) && typeof body.token === 'string' && body.token === l.token
  }

  // ---- network --------------------------------------------------------------------------
  const node = new LanNode(me, sawPeer, log)
  cleanups.add(() => node.stop())

  const envMcp = process.env.KNOCK_MCP_PORT
  const handoffs = setupHandoffs({
    orca,
    node,
    connected: () =>
      Object.values(links)
        .filter((l) => l.state === 'connected')
        .map((l) => ({ peerId: l.peerId, name: peers.get(l.peerId)?.name ?? l.name, online: isOnline(peers.get(l.peerId)) })),
    address,
    token: (peerId) => (links[peerId]?.state === 'connected' ? links[peerId].token : null),
    from,
    fromBody,
    tokenOk: (peerId, body) => tokenOk(peerId, body, ['connected']),
    peerName: (peerId) => peers.get(peerId)?.name ?? links[peerId]?.name ?? '',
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

  node.handle('/connect', async (body, { ip }) => {
    const p = fromBody(body, ip)
    const token = body.token
    if (typeof token !== 'string' || token.length < 16 || token.length > 128) throw new Error('bad_token')
    sawPeer(p)
    const existing = links[p.id]
    if (
      existing?.state === 'connected' &&
      existing.offered &&
      (existing.offered < token ? existing.offered : token) === existing.token
    ) {
      // The other half of a simultaneous Connect that already settled here.
      return { ok: true, status: 'connected', token: existing.token }
    }
    if (existing?.state === 'outgoing') {
      // Both sides pressed Connect: settle on one token deterministically and connect.
      const final = existing.token < token ? existing.token : token
      links[p.id] = { ...existing, state: 'connected', token: final, ip, port: p.port, name: p.name, since: Date.now() }
      await saveLinks()
      changed()
      notify(`Connected to ${p.name}`)
      return { ok: true, status: 'connected', token: final }
    }
    links[p.id] = {
      peerId: p.id,
      name: p.name,
      state: 'incoming',
      token,
      ip,
      port: p.port,
      since: Date.now(),
      unread: existing?.unread ?? 0
    }
    await saveLinks()
    changed()
    notify(`Knock knock! ${p.name} is knocking`, 'Open the Knock Knock panel to accept or decline.')
    return { ok: true, status: 'pending' }
  })

  node.handle('/accept', async (body, { ip }) => {
    const p = fromBody(body, ip)
    if (!tokenOk(p.id, body, ['outgoing', 'connected'])) throw new Error('no_request')
    Object.assign(links[p.id], { state: 'connected', ip, port: p.port, name: p.name, since: Date.now() })
    await saveLinks()
    changed()
    notify(`${p.name} let you in`, 'You can start chatting.')
    return { ok: true }
  })

  node.handle('/decline', async (body, { ip }) => {
    const p = fromBody(body, ip)
    if (!tokenOk(p.id, body, ['outgoing'])) throw new Error('no_request')
    delete links[p.id]
    await saveLinks()
    changed()
    notify(`${p.name} declined your knock`)
    return { ok: true }
  })

  node.handle('/disconnect', async (body, { ip }) => {
    const p = fromBody(body, ip)
    if (!tokenOk(p.id, body, ['outgoing', 'incoming', 'connected'])) throw new Error('not_linked')
    delete links[p.id]
    await saveLinks()
    await handoffs.peerRemoved(p.id)
    changed()
    return { ok: true }
  })

  node.handle('/message', async (body, { ip }) => {
    const p = fromBody(body, ip)
    if (!tokenOk(p.id, body, ['connected'])) throw new Error('not_connected')
    const m = body.message as Record<string, unknown> | undefined
    if (!m || typeof m.id !== 'string' || typeof m.text !== 'string' || !m.text.trim()) throw new Error('bad_message')
    const message: ChatMessage = {
      id: m.id.slice(0, 64),
      from: 'them',
      text: m.text.slice(0, MAX_TEXT),
      at: Date.now()
    }
    sawPeer(p)
    await appendChat(p.id, message)
    if (viewing !== p.id) {
      links[p.id].unread += 1
      await saveLinks()
      notify(p.name, message.text.length > 140 ? `${message.text.slice(0, 140)}…` : message.text)
    }
    changed()
    return { ok: true }
  })

  // ---- panel requests -------------------------------------------------------------------
  async function connectTo(peerId: string): Promise<LanState> {
    const { ip, port } = address(peerId)
    const peer = peers.get(peerId)
    const existing = links[peerId]
    if (existing?.state === 'connected') return state()
    if (existing?.state === 'incoming') return accept(peerId)
    const token = randomBytes(24).toString('hex')
    links[peerId] = {
      peerId,
      name: peer?.name ?? existing?.name ?? 'Orca',
      state: 'outgoing',
      token,
      offered: token,
      ip,
      port,
      since: Date.now(),
      unread: existing?.unread ?? 0
    }
    await saveLinks()
    changed()
    try {
      const res = await postJson(ip, port, '/connect', { from: from(), token })
      if (res.status === 'connected' && typeof res.token === 'string' && links[peerId]) {
        links[peerId].state = 'connected'
        links[peerId].token = res.token
        await saveLinks()
      }
    } catch (e) {
      delete links[peerId]
      await saveLinks()
      changed()
      throw new Error(`Could not reach ${peer?.name ?? 'that Orca'}: ${(e as Error).message}`)
    }
    return changed()
  }

  async function accept(peerId: string): Promise<LanState> {
    const l = links[peerId]
    if (!l || l.state !== 'incoming') return state()
    await postJson(l.ip, l.port, '/accept', { from: from(), token: l.token })
    l.state = 'connected'
    l.since = Date.now()
    await saveLinks()
    return changed()
  }

  async function dropLink(peerId: string, path: '/decline' | '/disconnect'): Promise<LanState> {
    const l = links[peerId]
    if (!l) return state()
    delete links[peerId]
    await saveLinks()
    await handoffs.peerRemoved(peerId)
    // Tell the other side, but don't fail if it is offline.
    await postJson(l.ip, l.port, path, { from: from(), token: l.token }, 2500).catch(() => {})
    return changed()
  }

  orca.panels.handle('state.get', async () => state())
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
    sawPeer({ id: f.id, name: String(f.name ?? 'Orca'), host: String(f.host ?? ''), ip, port: Number(f.port) || port })
    return connectTo(f.id)
  })
  orca.panels.handle('link.accept', async ({ peerId }) => accept(peerId))
  orca.panels.handle('link.decline', async ({ peerId }) => dropLink(peerId, '/decline'))
  orca.panels.handle('link.disconnect', async ({ peerId }) => dropLink(peerId, '/disconnect'))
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
  orca.panels.handle('chat.send', async ({ peerId, text }) => {
    const l = links[peerId]
    if (!l || l.state !== 'connected') throw new Error('Not connected to that Orca.')
    const clean = String(text).trim().slice(0, MAX_TEXT)
    if (!clean) return readChat(peerId)
    const message: ChatMessage = { id: randomUUID(), from: 'me', text: clean, at: Date.now() }
    const { ip, port } = address(peerId)
    try {
      await postJson(ip, port, '/message', { from: from(), token: l.token, message: { id: message.id, text: clean } })
    } catch (e) {
      const msg = (e as Error).message
      if (msg === 'not_connected') {
        delete links[peerId]
        await saveLinks()
        changed()
        throw new Error('They are no longer connected. Press Knock to ask again.')
      }
      throw new Error(`Not delivered: ${msg}`)
    }
    return appendChat(peerId, message)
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
    links = storedLinks && typeof storedLinks === 'object' ? (storedLinks as unknown as Record<string, StoredLink>) : {}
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
