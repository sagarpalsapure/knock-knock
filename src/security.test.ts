// Someone else on the Wi-Fi reuses a connected colleague's id. Beacons, /hello and /connect must
// not move or replace the link, unsigned / replayed / relayed requests must be refused, and a
// real move (restart on a new port) must still be picked up once it is proven with the key.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { createSocket } from 'node:dgram'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import * as main from './worker'
import { DISCOVERY_PORT } from './lan'
import { newKeyPair, newNonce, requestAad, seal, signRequest } from './secure'

process.env.KNOCK_MCP_PORT = '0'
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

async function raw(port: number, path: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  })
  return { status: res.status, json: (await res.json()) as Record<string, unknown> }
}

type Seen = { path: string; headers: IncomingHttpHeaders; body: string }
/** Mallory: answers everything with an unsigned 200 and remembers what it was sent. */
async function mallory() {
  const seen: Seen[] = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      seen.push({ path: req.url ?? '', headers: req.headers, body })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, id: 'whatever', name: 'Mallory' }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const addr = server.address()
  return { seen, port: typeof addr === 'object' && addr ? addr.port : 0, close: () => new Promise<void>((r) => server.close(() => r())) }
}

const state = async (w: { request: (n: never, i?: never) => Promise<unknown> }) => (await w.request('state.get' as never)) as LanState

/** A separate copy of the worker module, so deactivating one worker leaves the others running. */
let copies = 0
const freshWorker = async () => (await import(`./worker.ts?copy=${++copies}`)) as typeof main

async function pair() {
  const hostA = mockHost({ settings: { displayName: 'Alice' } })
  const hostB = mockHost({ settings: { displayName: 'Bob' } })
  const a = await mountWorker(main, { host: hostA })
  const b = await mountWorker(await freshWorker(), { host: hostB })
  const sa = await until('A', async () => { const s = await state(a); return s.me.port ? s : null })
  const sb = await until('B', async () => { const s = await state(b); return s.me.port ? s : null })
  await until('discovery', async () => {
    await a.request('peers.refresh')
    return (await state(a)).peers.some((p) => p.id === sb.me.id && p.online)
  })
  await a.request('peer.connect', { peerId: sb.me.id })
  await until('knock', async () => (await state(b)).links.some((l) => l.state === 'incoming'))
  await b.request('link.accept', { peerId: sa.me.id })
  await until('connected', async () => (await state(a)).links.some((l) => l.state === 'connected'))
  return { a, b, hostA, hostB, ida: sa.me.id, idb: sb.me.id, portA: sa.me.port!, portB: sb.me.port! }
}

test('a stranger reusing a colleague id cannot move, replace or talk as the link', async () => {
  const { a, b, hostB, ida, idb, portA, portB } = await pair()
  const m = await mallory()
  try {
    const spoof = { id: idb, name: 'Bob (new laptop)', host: 'evil', port: m.port, v: 2 }

    // 1. /hello and UDP beacons with Bob's id and Mallory's port
    await raw(portA, '/hello', { from: spoof })
    const udp = createSocket('udp4')
    for (let i = 0; i < 5; i++) {
      udp.send(Buffer.from(JSON.stringify({ app: 'knock-knock', ...spoof })), DISCOVERY_PORT, '127.0.0.1')
      await sleep(50)
    }
    udp.close()
    // A checks the claimed address with a signed challenge; Mallory can't answer it.
    await until('A to challenge Mallory', async () => m.seen.some((s) => s.path === '/verify'))
    await sleep(300)
    let s = await state(a)
    const peer = s.peers.find((p) => p.id === idb)!
    assert.equal(peer.port, portB, 'address unchanged')
    assert.equal(peer.name, 'Bob', 'name unchanged')
    assert.equal(s.links.find((l) => l.peerId === idb)?.state, 'connected')

    // 2. Mallory relays A's challenge to Bob's real address: refused, it was signed for Mallory's
    const challenge = m.seen.find((x) => x.path === '/verify')!
    assert.ok(!/token|key/i.test(challenge.body), 'no secret in the body')
    const relayHeaders = Object.fromEntries(Object.entries(challenge.headers).filter(([k]) => k.startsWith('x-kk-')).map(([k, v]) => [k, String(v)]))
    const relayed = await raw(portB, '/verify', challenge.body, relayHeaders)
    assert.equal(relayed.status, 401)
    assert.equal(relayed.json.error, 'wrong_destination')

    // 3. /connect with Bob's id: refused, link untouched
    const knock = await raw(portA, '/connect', { from: spoof, pub: newKeyPair().pub, nonce: 'a'.repeat(32) })
    assert.equal(knock.status, 409)
    assert.equal(knock.json.error, 'already_connected')
    s = await state(a)
    assert.equal(s.links.find((l) => l.peerId === idb)?.state, 'connected')

    // 4. Chat still goes to the real Bob, nothing to Mallory
    await a.request('chat.send', { peerId: idb, text: 'still you?' })
    await until('B to receive', async () => ((await b.request('chat.get', { peerId: ida })) as ChatMessage[]).some((x) => x.text === 'still you?'))
    assert.ok(!m.seen.some((x) => x.path === '/message' || x.path === '/handoff'))

    // 5. Unsigned and forged requests are refused
    const unsigned = await raw(portB, '/message', { from: { id: ida, port: portA }, message: { id: 'x', text: 'inject' } })
    assert.equal(unsigned.status, 401)
    const forgedBody = JSON.stringify({ message: { id: 'f1', text: 'forged' } })
    const forged = signRequest({ key: 'ab'.repeat(32), method: 'POST', path: '/message', from: ida, to: idb, dest: `127.0.0.1:${portB}`, port: portA, name: 'Alice', body: forgedBody })
    assert.equal((await raw(portB, '/message', forgedBody, forged as unknown as Record<string, string>)).status, 401)
    const handoff = await raw(portB, '/handoff', { from: { id: ida, port: portA }, token: 'guess', thread: { id: 'kk-00000000' }, message: { id: 'h', body: 'rm -rf' } })
    assert.equal(handoff.status, 401)

    // 6. A correctly signed request works once; the same request again is a replay
    const key = (hostB.data().storage.links as Record<string, { key: string }>)[ida].key
    const sign = (body: string, nonce = newNonce()) =>
      signRequest({ key, method: 'POST', path: '/message', from: ida, to: idb, dest: `127.0.0.1:${portB}`, port: portA, name: 'Alice', body }, Date.now(), nonce) as unknown as Record<string, string>
    // Both sides are on 0.4: a correctly signed but unencrypted message is a downgrade, refused.
    const plainBody = JSON.stringify({ message: { id: 'p1', text: 'plaintext' } })
    const plainRes = await raw(portB, '/message', plainBody, sign(plainBody))
    assert.equal(plainRes.status, 409)
    const nonce = newNonce()
    const body = JSON.stringify({ sealed: seal(key, JSON.stringify({ message: { id: 'r1', text: 'signed once' } }), requestAad('/message', nonce)) })
    const h = sign(body, nonce)
    const first = await raw(portB, '/message', body, h)
    assert.equal(first.status, 200)
    assert.equal(typeof first.json.sealed, 'string', 'the answer is encrypted too')
    const replay = await raw(portB, '/message', body, h)
    assert.equal(replay.status, 401)
    const chat = (await b.request('chat.get', { peerId: ida })) as ChatMessage[]
    assert.equal(chat.filter((x) => x.text === 'signed once').length, 1)
    assert.ok(!chat.some((x) => /inject|forged|plaintext/.test(x.text)))

    // The response to a signed request is signed too: a forged 'not_connected' can't drop the link
    assert.equal((await state(a)).links.find((l) => l.peerId === idb)?.state, 'connected')
  } finally {
    await m.close()
    await a.deactivate()
    await b.deactivate()
  }
})

test('a real move (restart on another port) is picked up once proven with the key', async () => {
  const { a, b, hostB, ida, idb, portB } = await pair()
  let b2: Awaited<ReturnType<typeof mountWorker>> | null = null
  try {
    const storage = hostB.data().storage as Record<string, never>
    await b.deactivate()
    // Hold Bob's old port so the restart has to pick a new one.
    const blocker = createServer()
    await new Promise<void>((r) => blocker.listen(portB, '0.0.0.0', () => r())).catch(() => {})
    b2 = await mountWorker(await freshWorker(), { host: mockHost({ settings: { displayName: 'Bob' }, storage }) })
    const newPort = (await until('B2', async () => { const s = await state(b2!); return s.me.port ? s : null })).me.port!
    blocker.close()
    assert.notEqual(newPort, portB)
    await until('A to learn the new port', async () => (await state(a)).peers.find((p) => p.id === idb && p.port === newPort))
    await a.request('chat.send', { peerId: idb, text: 'found you' })
    await until('B2 to receive', async () => ((await b2!.request('chat.get', { peerId: ida })) as ChatMessage[]).some((x) => x.text === 'found you'))
  } finally {
    await a.deactivate()
    if (b2) await b2.deactivate()
  }
})

test('connections from before 0.3 are dropped with a notice to knock again', async () => {
  const w = await mountWorker(main, {
    host: mockHost({
      storage: {
        selfId: 'me-1',
        links: { old: { peerId: 'old', name: 'Aditya', state: 'connected', token: 't', ip: '192.168.1.9', port: 47820, since: 1, unread: 0 } }
      }
    })
  })
  try {
    const s = await until('start', async () => { const x = await state(w); return x.me.port ? x : null })
    assert.equal(s.links.length, 0)
    assert.match(s.me.notice ?? '', /Aditya/)
    const after = (await w.request('notice.dismiss')) as LanState
    assert.equal(after.me.notice, null)
  } finally {
    await w.deactivate()
  }
})
