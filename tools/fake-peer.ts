// A stand-in friend for trying Knock Knock alone: `node tools/fake-peer.ts [name]`.
// Announces itself on the network, auto-accepts knocks after 2 s, and replies to every message.
// It can also knock on you: `node tools/fake-peer.ts Asha --ask [--only "Your Name"]`.
// Handoffs: it answers every handoff it receives after 1.5 s, as a colleague's agent would.
// `--handoff` makes it send you one handoff once you are connected.
// Speaks protocol 3: X25519 knock, then every request and answer signed with the link key and,
// when the other side is on 0.4+, encrypted.
import { randomBytes, randomUUID } from 'node:crypto'
import { registerHooks } from 'node:module'
import { hostname } from 'node:os'
import type { PeerSeen, Signer } from '../src/lan.ts'

// src/ uses extensionless imports (Orca resolves them); plain Node needs the .ts added.
registerHooks({
  resolve: (spec, ctx, next) => (spec.startsWith('./') && ctx.parentURL?.includes('/src/') && !/\.\w+$/.test(spec) ? next(`${spec}.ts`, ctx) : next(spec, ctx))
})
const { LanNode, PROTOCOL, postJson, postJsonRaw, signedPost, SignedReply } = await import('../src/lan.ts')
const { deriveLinkKey, isPublicKey, newKeyPair, NonceCache, pairingCode, verifyRequest, verifyResponse } = await import('../src/secure.ts')

const name = process.argv[2] ?? 'Test Friend'
const ask = process.argv.includes('--ask')
const sendHandoff = process.argv.includes('--handoff')
const onlyAt = process.argv.indexOf('--only')
const only = onlyAt > 0 ? process.argv[onlyAt + 1] : null
const id = randomUUID()
const host = `${hostname().replace(/\.local$/, '')}-fake`
const peers = new Map<string, PeerSeen>()
type Link = { ip: string; port: number; state: string; name: string; key?: string; myPub: string; myPriv?: string; theirPub?: string; pv?: number }
const links = new Map<string, Link>()
const nonces = new NonceCache()
let node: InstanceType<typeof LanNode>
const from = () => ({ id, name, host, port: node.port, v: PROTOCOL })
const signer = (peerId: string, l: Link, withPub = false): Signer => ({ key: l.key!, from: id, to: peerId, port: node.port!, name, pub: withPub ? l.myPub : undefined, seal: (l.pv ?? 0) >= 3 })

function connected(l: Link, peerId: string) {
  l.state = 'connected'
  delete l.myPriv
  console.log(`connected to ${l.name} · code ${pairingCode(l.key!)}`)
  if (sendHandoff) setTimeout(() => void handoffTo(peerId, l), 1000)
}

async function knock(p: PeerSeen) {
  const kp = newKeyPair()
  const nonce = randomBytes(16).toString('hex')
  const l: Link = { ip: p.ip, port: p.port, state: 'outgoing', name: p.name, myPub: kp.pub, myPriv: kp.priv, pv: p.v }
  links.set(p.id, l)
  const a = await postJsonRaw(p.ip, p.port, '/connect', { from: from(), pub: kp.pub, nonce })
  console.log(`knocked on ${p.name}:`, a.json.status ?? a.json.error)
  if (a.json.status === 'connected' && isPublicKey(a.json.pub)) {
    const key = deriveLinkKey(kp.priv, a.json.pub, id, p.id, kp.pub)
    if (!verifyResponse(key, '/connect', nonce, a.status, a.text, a.headers['x-kk-sig'])) throw new Error('bad signature')
    Object.assign(l, { key, theirPub: a.json.pub })
    connected(l, p.id)
  }
}

node = new LanNode(
  () => ({ id, name, host }),
  (p) => {
    if (links.has(p.id)) return // a linked peer's address only changes with proof
    const isNew = !peers.has(p.id)
    peers.set(p.id, p)
    if (isNew) {
      console.log(`saw ${p.name} at ${p.ip}:${p.port} (v${p.v ?? 0})`)
      void postJson(p.ip, p.port, '/hello', { from: from() }).catch(() => {})
      if (ask && (p.v ?? 0) >= PROTOCOL && (!only || p.name === only)) void knock(p).catch((e) => console.log('knock failed', e.message))
    }
  },
  (m) => console.log(m)
)

node.setAuthenticator(({ method, path, ip, signed, raw }) => {
  if (signed.to !== id) return null
  const l = links.get(signed.from)
  if (!l) return null
  let key = l.key
  if (!key && l.state === 'outgoing' && (path === '/accept' || path === '/decline') && l.myPriv && isPublicKey(signed.pub) && ip === l.ip) {
    key = deriveLinkKey(l.myPriv, signed.pub, id, signed.from, l.myPub)
  }
  if (!key || !verifyRequest(key, method, path, signed, raw) || !nonces.use(signed.from, signed.nonce, signed.ts)) return null
  return key
})

const live = (peerId: string) => {
  const l = links.get(peerId)
  if (!l || l.state !== 'connected') throw new Error('not_connected')
  return l
}

node.handle('/hello', async (b, { ip }) => {
  const p = b.from as { id: string; name: string; port: number; v?: number }
  if (p?.id && !peers.has(p.id) && !links.has(p.id)) peers.set(p.id, { id: p.id, name: p.name, host: '', ip, port: p.port, v: p.v })
  return { ok: true, from: from() }
})
node.handle('/connect', async (b, { ip }) => {
  const p = b.from as { id: string; name: string; port: number; v?: number }
  if (!isPublicKey(b.pub) || typeof b.nonce !== 'string') throw new Error('bad_knock')
  const existing = links.get(p.id)
  if (existing?.state === 'connected') {
    if (existing.theirPub === b.pub) return new SignedReply({ ok: true, status: 'connected', pub: existing.myPub }, existing.key!, b.nonce)
    throw new Error('already_connected')
  }
  if (existing?.state === 'outgoing') {
    if (ip !== existing.ip || !existing.myPriv) throw new Error('busy')
    existing.key = deriveLinkKey(existing.myPriv, b.pub, id, p.id, existing.myPub)
    existing.theirPub = b.pub
    connected(existing, p.id)
    return new SignedReply({ ok: true, status: 'connected', pub: existing.myPub }, existing.key, b.nonce)
  }
  const kp = newKeyPair()
  const l: Link = { ip, port: p.port, state: 'incoming', name: p.name, pv: p.v, myPub: kp.pub, theirPub: b.pub, key: deriveLinkKey(kp.priv, b.pub, id, p.id, kp.pub) }
  links.set(p.id, l)
  console.log(`${p.name} is knocking (code ${pairingCode(l.key!)}); accepting in 2 s`)
  setTimeout(() => {
    signedPost(l.ip, l.port, '/accept', { v: PROTOCOL }, signer(p.id, l, true))
      .then(() => connected(l, p.id))
      .catch((e) => console.log('accept failed', e.message))
  }, 2000)
  return { ok: true, status: 'pending' }
})
node.handle('/cancel', async (b) => {
  links.delete((b.from as { id: string }).id)
  return { ok: true }
})
node.handleSigned('/accept', async (_b, f) => {
  const l = links.get(f.peerId)
  if (l && Number(_b.v) > (l.pv ?? 0)) l.pv = Number(_b.v)
  if (!l || l.state !== 'outgoing' || !l.myPriv || !f.pub) throw new Error('no_knock')
  l.key = deriveLinkKey(l.myPriv, f.pub, id, f.peerId, l.myPub)
  l.theirPub = f.pub
  connected(l, f.peerId)
  return { ok: true }
})
node.handleSigned('/decline', async (_b, f) => {
  links.delete(f.peerId)
  console.log(`${f.name} declined`)
  return { ok: true }
})
node.handleSigned('/disconnect', async (_b, f) => {
  links.delete(f.peerId)
  console.log(`${f.name} disconnected`)
  return { ok: true }
})
node.handleSigned('/verify', async (_b, f) => {
  const l = live(f.peerId)
  Object.assign(l, { ip: f.ip, port: f.port })
  if (f.sealed) l.pv = Math.max(l.pv ?? 0, 3)
  return { ok: true, id, name, v: PROTOCOL }
})

async function handoffTo(peerId: string, l: Link) {
  const thread = `kk-${randomBytes(4).toString('hex')}`
  await signedPost(l.ip, l.port, '/handoff', {
    thread: { id: thread, kind: 'context', title: 'Checkout API contract v2' },
    message: {
      id: randomUUID(),
      body: '## Context from my side\n\n- `POST /checkout` now needs `idempotencyKey`\n- Refunds go through `POST /refunds` (branch `feat/refunds`)\n- Please update the web client calls; I am not touching the frontend.'
    }
  }, signer(peerId, l))
    .then((r) => console.log('sent a handoff:', r.status))
    .catch((e) => console.log('handoff failed', e.message))
}

node.handleSigned('/handoff', async (b, f) => {
  const l = live(f.peerId)
  const th = b.thread as { id: string; title: string }
  const m = b.message as { id: string; body: string }
  console.log(`handoff from ${l.name}: ${th.title}\n${m.body}`)
  setTimeout(() => {
    void signedPost(l.ip, l.port, '/handoff', {
      thread: th,
      message: { id: randomUUID(), body: `Got it (${name}'s agent). Working on "${th.title}". I will report back in this thread.` }
    }, signer(f.peerId, l)).catch((e) => console.log('handoff reply failed', e.message))
  }, 1500)
  return { ok: true, status: 'delivered' }
})
node.handleSigned('/handoff-status', async (_b, f) => {
  live(f.peerId)
  return { ok: true }
})
node.handleSigned('/note', async (b, f) => {
  console.log(`note from ${live(f.peerId).name}: ${(b.note as { text: string }).text}`)
  return { ok: true }
})
node.handleSigned('/file', async (b, f) => {
  const l = live(f.peerId)
  const file = (b.message as { file: { name: string; size: number } }).file
  console.log(`file from ${l.name}: ${file.name} (${file.size} bytes, ${f.sealed ? 'encrypted' : 'NOT encrypted'})`)
  return { ok: true }
})
node.handleSigned('/message', async (b, f) => {
  const l = live(f.peerId)
  const text = String((b.message as { text: string }).text)
  console.log(`${l.name}${f.sealed ? ' 🔒' : ''}: ${text}`)
  setTimeout(() => {
    void signedPost(l.ip, l.port, '/message', { message: { id: randomUUID(), text: `👋 ${name} got: "${text}"` } }, signer(f.peerId, l))
      .catch((e) => console.log('reply failed', e.message))
  }, 800)
  return { ok: true }
})

await node.start()
console.log(`${name} is on the network (port ${node.port}). Ctrl-C to stop.`)
