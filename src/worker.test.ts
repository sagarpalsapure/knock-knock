// End to end over the real network stack: two Knock Knock workers in one process find each other
// by UDP broadcast, connect over HTTP and exchange messages, each on its own mock Orca host.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'
import { isLocalNetwork, parseBeacon } from './lan'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function until<T>(what: string, fn: () => Promise<T | undefined | null | false>, ms = 8000): Promise<T> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await fn()
    if (v) return v
    await sleep(150)
  }
  throw new Error(`timed out waiting for ${what}`)
}

test('only local network addresses are accepted', () => {
  for (const ip of ['10.1.2.3', '192.168.1.5', '172.20.0.1', '127.0.0.1', '169.254.1.1', '100.101.1.1', '::ffff:192.168.0.9', '::1', 'fe80::1']) {
    assert.ok(isLocalNetwork(ip), ip)
  }
  for (const ip of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '2001:4860::1', '', 'nonsense']) {
    assert.ok(!isLocalNetwork(ip), ip)
  }
})

test('beacons from other apps or with bad fields are ignored', () => {
  assert.equal(parseBeacon(Buffer.from('hello')), null)
  assert.equal(parseBeacon(Buffer.from(JSON.stringify({ app: 'other', id: 'x', name: 'a', host: 'h', port: 1 }))), null)
  assert.equal(parseBeacon(Buffer.from(JSON.stringify({ app: 'knock-knock', id: 'x', name: 'a', host: 'h', port: 99999 }))), null)
  const ok = parseBeacon(Buffer.from(JSON.stringify({ app: 'knock-knock', v: 1, id: 'x', name: 'Asha', host: 'mbp', port: 47820 })))
  assert.equal(ok?.name, 'Asha')
})

test('two Orca discover each other, connect after accept, and chat', async () => {
  const hostA = mockHost({ settings: { displayName: 'Alice' } })
  const hostB = mockHost({ settings: { displayName: 'Bob' } })
  const a = await mountWorker(main, { host: hostA })
  const b = await mountWorker(main, { host: hostB })
  try {
    const sa = await until('A to start', async () => {
      const s = (await a.request('state.get')) as LanState
      return s.me.port && s.me.id ? s : null
    })
    const sb = await until('B to start', async () => {
      const s = (await b.request('state.get')) as LanState
      return s.me.port && s.me.id ? s : null
    })
    assert.notEqual(sa.me.id, sb.me.id)

    // Discovery
    await until('A to see Bob', async () => {
      await a.request('peers.refresh')
      const s = (await a.request('state.get')) as LanState
      return s.peers.find((p) => p.id === sb.me.id && p.online && p.name === 'Bob')
    })

    // A asks, B sees a request, nothing is connected yet
    const afterAsk = (await a.request('peer.connect', { peerId: sb.me.id })) as LanState
    assert.equal(afterAsk.links.find((l) => l.peerId === sb.me.id)?.state, 'outgoing')
    const incoming = await until('B to get the request', async () => {
      const s = (await b.request('state.get')) as LanState
      return s.links.find((l) => l.peerId === sa.me.id && l.state === 'incoming')
    })
    assert.equal(incoming.name, 'Alice')
    await assert.rejects(() => a.request('chat.send', { peerId: sb.me.id, text: 'too early' }), /Not connected/)

    // B accepts: both sides connected
    await b.request('link.accept', { peerId: sa.me.id })
    await until('A to be connected', async () => {
      const s = (await a.request('state.get')) as LanState
      return s.links.find((l) => l.peerId === sb.me.id && l.state === 'connected')
    })

    // Chat both ways
    await a.request('chat.send', { peerId: sb.me.id, text: 'hi Bob 👋' })
    const bChat = await until('B to receive', async () => {
      const list = (await b.request('chat.get', { peerId: sa.me.id })) as ChatMessage[]
      return list.length ? list : null
    })
    assert.equal(bChat[0].text, 'hi Bob 👋')
    assert.equal(bChat[0].from, 'them')
    const bState = (await b.request('state.get')) as LanState
    assert.equal(bState.links.find((l) => l.peerId === sa.me.id)?.unread, 1)
    await b.request('chat.read', { peerId: sa.me.id })

    await b.request('chat.send', { peerId: sa.me.id, text: 'hey Alice' })
    const aChat = await until('A to receive', async () => {
      const list = (await a.request('chat.get', { peerId: sb.me.id })) as ChatMessage[]
      return list.length === 2 ? list : null
    })
    assert.deepEqual(aChat.map((m) => [m.from, m.text]), [['me', 'hi Bob 👋'], ['them', 'hey Alice']])

    // B disconnects: A's link goes away and sending fails
    await b.request('link.disconnect', { peerId: sa.me.id })
    await until('A to drop the link', async () => {
      const s = (await a.request('state.get')) as LanState
      return !s.links.some((l) => l.peerId === sb.me.id)
    })
    assert.deepEqual(a.refusals, [])
    assert.deepEqual(b.refusals, [])
  } finally {
    await a.deactivate()
    await b.deactivate()
  }
})

test('both pressing Knock at once ends connected with one shared key', async () => {
  const a = await mountWorker(main, { host: mockHost({ settings: { displayName: 'A' } }) })
  const b = await mountWorker(main, { host: mockHost({ settings: { displayName: 'B' } }) })
  try {
    const ida = (await until('A', async () => { const s = (await a.request('state.get')) as LanState; return s.me.port ? s : null })).me.id
    const idb = (await until('B', async () => { const s = (await b.request('state.get')) as LanState; return s.me.port ? s : null })).me.id
    await until('see each other', async () => {
      await a.request('peers.refresh')
      const sa = (await a.request('state.get')) as LanState
      const sb = (await b.request('state.get')) as LanState
      return sa.peers.some((p) => p.id === idb && p.online) && sb.peers.some((p) => p.id === ida && p.online)
    })
    await Promise.all([a.request('peer.connect', { peerId: idb }), b.request('peer.connect', { peerId: ida })])
    await until('both connected', async () => {
      const sa = (await a.request('state.get')) as LanState
      const sb = (await b.request('state.get')) as LanState
      return sa.links[0]?.state === 'connected' && sb.links[0]?.state === 'connected'
    })
    const codeA = ((await a.request('state.get')) as LanState).links[0].code
    const codeB = ((await b.request('state.get')) as LanState).links[0].code
    assert.ok(codeA && codeA === codeB, `pairing codes ${codeA} / ${codeB}`)
    await a.request('chat.send', { peerId: idb, text: 'same key?' })
    await until('B to receive', async () => ((await b.request('chat.get', { peerId: ida })) as ChatMessage[]).length === 1)
  } finally {
    await a.deactivate()
    await b.deactivate()
  }
})

test('connected colleagues stay online when the network drops broadcasts', async () => {
  // No beacons on either side: they can only meet through an invite address, and only the
  // signed keepalive keeps them online once the connection's own proof is older than PEER_TTL_MS.
  process.env.KNOCK_NO_BEACONS = '1'
  const a = await mountWorker(main, { host: mockHost({ settings: { displayName: 'Carol' } }) })
  const b = await mountWorker(main, { host: mockHost({ settings: { displayName: 'Dave' } }) })
  try {
    const sa = await until('A', async () => { const s = (await a.request('state.get')) as LanState; return s.me.port ? s : null })
    const sb = await until('B', async () => { const s = (await b.request('state.get')) as LanState; return s.me.port ? s : null })
    await sleep(1000)
    assert.ok(!((await a.request('state.get')) as LanState).peers.some((p) => p.id === sb.me.id), 'no discovery without beacons')

    const code = ((await b.request('invite.create')) as LanState).me.invite!.code
    await a.request('peer.connectAddress', { address: `127.0.0.1:${sb.me.port}/${code.split('/')[1]}` })
    const online = async (w: typeof a, id: string) => ((await w.request('state.get')) as LanState).links.find((l) => l.peerId === id && l.state === 'connected')?.online
    await until('A sees B online', () => online(a, sb.me.id))
    await until('B sees A online', () => online(b, sa.me.id))

    // Well past PEER_TTL_MS (10 s): without the keepalive both would have gone offline by now.
    await sleep(14000)
    assert.ok(await online(a, sb.me.id), 'A still sees B online')
    assert.ok(await online(b, sa.me.id), 'B still sees A online')
  } finally {
    delete process.env.KNOCK_NO_BEACONS
    await a.deactivate()
    await b.deactivate()
  }
})
