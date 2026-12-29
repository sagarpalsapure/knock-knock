// A stand-in friend for trying Knock Knock alone: `node tools/fake-peer.ts [name]`.
// Announces itself on the network, auto-accepts connection requests after 2 s, and replies to
// every message. It can also ask to connect to you: `node tools/fake-peer.ts Asha --ask`.
// Handoffs: it answers every handoff it receives after 1.5 s, as a colleague's agent would.
// `--handoff` makes it send you one handoff once you are connected.
import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { LanNode, postJson, type PeerSeen } from '../src/lan.ts'

const name = process.argv[2] ?? 'Test Friend'
const ask = process.argv.includes('--ask')
const sendHandoff = process.argv.includes('--handoff')
const id = randomUUID()
const host = `${hostname().replace(/\.local$/, '')}-fake`
const peers = new Map<string, PeerSeen>()
const links = new Map<string, { token: string; ip: string; port: number; state: string }>()
let node: LanNode
const from = () => ({ id, name, host, port: node.port })

node = new LanNode(
  () => ({ id, name, host }),
  (p) => {
    const isNew = !peers.has(p.id)
    peers.set(p.id, p)
    if (isNew) {
      console.log(`saw ${p.name} at ${p.ip}:${p.port}`)
      void postJson(p.ip, p.port, '/hello', { from: from() }).catch(() => {})
      if (ask && !links.has(p.id)) {
        const token = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '')
        links.set(p.id, { token, ip: p.ip, port: p.port, state: 'outgoing' })
        postJson(p.ip, p.port, '/connect', { from: from(), token })
          .then((r) => console.log(`asked ${p.name} to connect:`, r.status))
          .catch((e) => console.log('connect failed', e.message))
      }
    }
  },
  (m) => console.log(m)
)

const f = (b: Record<string, unknown>) => b.from as { id: string; name: string; port: number }

node.handle('/hello', async (b, { ip }) => {
  const p = f(b)
  if (p?.id && !peers.has(p.id)) peers.set(p.id, { id: p.id, name: p.name, host: '', ip, port: p.port })
  return { ok: true, from: from() }
})
node.handle('/connect', async (b, { ip }) => {
  const p = f(b)
  links.set(p.id, { token: String(b.token), ip, port: p.port, state: 'incoming' })
  console.log(`${p.name} wants to connect; accepting in 2 s`)
  setTimeout(() => {
    postJson(ip, p.port, '/accept', { from: from(), token: b.token })
      .then(() => {
        links.get(p.id)!.state = 'connected'
        console.log(`connected to ${p.name}`)
        if (sendHandoff) setTimeout(() => void handoffTo(links.get(p.id)!), 1000)
      })
      .catch((e) => console.log('accept failed', e.message))
  }, 2000)
  return { ok: true, status: 'pending' }
})
node.handle('/accept', async (b) => {
  const l = links.get(f(b).id)
  if (l) l.state = 'connected'
  console.log(`${f(b).name} accepted`)
  if (l && sendHandoff) setTimeout(() => void handoffTo(l), 1000)
  return { ok: true }
})

async function handoffTo(l: { token: string; ip: string; port: number }) {
  const id = `kk-${randomUUID().replace(/-/g, '').slice(0, 8)}`
  await postJson(l.ip, l.port, '/handoff', {
    from: from(),
    token: l.token,
    thread: { id, kind: 'context', title: 'Checkout API contract v2' },
    message: {
      id: randomUUID(),
      body: '## Context from my side\n\n- `POST /checkout` now needs `idempotencyKey`\n- Refunds go through `POST /refunds` (branch `feat/refunds`)\n- Please update the web client calls; I am not touching the frontend.'
    }
  })
    .then((r) => console.log('sent a handoff:', r.status))
    .catch((e) => console.log('handoff failed', e.message))
}

node.handle('/handoff', async (b, { ip }) => {
  const p = f(b)
  const l = links.get(p.id)
  if (!l || l.token !== b.token || l.state !== 'connected') throw new Error('not_connected')
  const th = b.thread as { id: string; title: string }
  const m = b.message as { id: string; body: string }
  console.log(`handoff from ${p.name}: ${th.title}\n${m.body}`)
  setTimeout(() => {
    void postJson(ip, p.port, '/handoff', {
      from: from(),
      token: l.token,
      thread: th,
      message: { id: randomUUID(), body: `Got it (${name}'s agent). Working on "${th.title}". I will report back in this thread.` }
    }).catch((e) => console.log('handoff reply failed', e.message))
  }, 1500)
  return { ok: true, status: 'delivered' }
})
node.handle('/handoff-status', async () => ({ ok: true }))
node.handle('/note', async (b) => {
  console.log(`note from ${f(b).name}: ${(b.note as { text: string }).text}`)
  return { ok: true }
})
node.handle('/decline', async (b) => {
  links.delete(f(b).id)
  console.log(`${f(b).name} declined`)
  return { ok: true }
})
node.handle('/disconnect', async (b) => {
  links.delete(f(b).id)
  console.log(`${f(b).name} disconnected`)
  return { ok: true }
})
node.handle('/message', async (b, { ip }) => {
  const p = f(b)
  const l = links.get(p.id)
  if (!l || l.token !== b.token || l.state !== 'connected') throw new Error('not_connected')
  const text = String((b.message as { text: string }).text)
  console.log(`${p.name}: ${text}`)
  setTimeout(() => {
    void postJson(ip, p.port, '/message', {
      from: from(),
      token: l.token,
      message: { id: randomUUID(), text: `👋 ${name} got: "${text}"` }
    }).catch((e) => console.log('reply failed', e.message))
  }, 800)
  return { ok: true }
})

await node.start()
console.log(`${name} is on the network (port ${node.port}). Ctrl-C to stop.`)
