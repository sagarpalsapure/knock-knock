// v0.5.1: knock_message (agents send plain chat) and one-time invite codes.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as main from './worker'
import { postJson } from './lan'
import { inviteProof, newKeyPair } from './secure'

const dir = mkdtempSync(join(tmpdir(), 'knock-v051-'))
process.env.KNOCK_INBOX = join(dir, 'inbox')
process.env.KNOCK_MCP_PORT = '0'
const cli = join(dir, 'orca')
writeFileSync(cli, `#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify({ ok: true, result: { agents: [], worktrees: [] } }))\n`)
chmodSync(cli, 0o755)
process.env.KNOCK_ORCA_CLI = cli

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until<T>(what: string, fn: () => Promise<T | undefined | null | false>, ms = 10000): Promise<T> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await fn()
    if (v) return v
    await sleep(120)
  }
  throw new Error(`timed out waiting for ${what}`)
}
type W = Awaited<ReturnType<typeof mountWorker>>
const state = async (w: W) => (await w.request('state.get')) as LanState
const chat = async (w: W, peerId: string) => (await w.request('chat.get', { peerId })) as ChatMessage[]

let copies = 0
async function start(name: string) {
  const mod = (await import(`./worker.ts?v051=${++copies}`)) as typeof main
  const w = await mountWorker(mod, { host: mockHost({ settings: { displayName: name } }) })
  const s = await until(name, async () => {
    const x = await state(w)
    return x.me.port ? x : null
  })
  return { w, id: s.me.id, port: s.me.port!, mod }
}
const linkOf = async (w: W, peerId: string) => (await state(w)).links.find((l) => l.peerId === peerId)
const tokenOf = (code: string) => code.split('/')[1]

async function mcp(w: W, method: string, params: Record<string, unknown> = {}) {
  const port = await until('mcp', async () => ((await w.request('handoffs.get')) as HandoffState).agentTools.port)
  const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  })
  return ((await res.json()) as { result: Record<string, unknown> }).result
}
async function tool(w: W, name: string, args: Record<string, unknown>) {
  const r = (await mcp(w, 'tools/call', { name, arguments: args })) as { content: { text: string }[]; isError?: boolean }
  return { text: r.content[0].text, isError: !!r.isError }
}

test('an invite code connects in one step, works once, and a wrong code is an ordinary knock', async () => {
  const a = await start('Alice')
  const b = await start('Bob')
  const c = await start('Cara')
  try {
    const sb = (await b.w.request('invite.create')) as LanState
    const code = sb.me.invite!.code
    assert.match(code, /^[^/]+:\d+\/[0-9a-f]{12}$/)
    assert.ok(sb.me.invite!.until > Date.now() + 50 * 60 * 1000, 'valid for about an hour')

    // Alice pastes it (pointed at this machine): Bob never presses Accept.
    await a.w.request('peer.connectAddress', { address: `127.0.0.1:${b.port}/${tokenOf(code)}` })
    await until('connected without accept', async () => (await linkOf(a.w, b.id))?.state === 'connected')
    await until('host side connected', async () => (await linkOf(b.w, a.id))?.state === 'connected')
    assert.equal((await state(b.w)).me.invite, null, 'used up')

    // The same code again is just a knock that waits for Bob.
    await c.w.request('peer.connectAddress', { address: `127.0.0.1:${b.port}/${tokenOf(code)}` })
    await until('plain knock', async () => (await linkOf(b.w, c.id))?.state === 'incoming')
    await sleep(400)
    assert.equal((await linkOf(c.w, b.id))?.state, 'outgoing', 'still waiting for Accept')
    await b.w.request('link.decline', { peerId: c.id })

    // Wrong guesses burn the invite.
    const fresh = ((await b.w.request('invite.create')) as LanState).me.invite!
    await c.w.request('peer.connectAddress', { address: `127.0.0.1:${b.port}/000000000000` }).catch(() => {})
    await until('wrong code knock', async () => (await linkOf(b.w, c.id))?.state === 'incoming')
    assert.equal((await state(b.w)).me.invite?.code, fresh.code, 'one miss keeps it')
    await b.w.request('link.decline', { peerId: c.id })
    await b.w.request('invite.cancel')
    assert.equal((await state(b.w)).me.invite, null)

    // Someone who intercepts a knock can't swap in their own key: the proof covers the key.
    const token = tokenOf(((await b.w.request('invite.create')) as LanState).me.invite!.code)
    const seen = newKeyPair().pub
    const mallory = newKeyPair().pub
    const knock = (id: string, pub: string, proofPub: string) => {
      const nonce = randomBytes(16).toString('hex')
      return postJson('127.0.0.1', b.port, '/connect', {
        from: { id, name: 'Mallory', port: a.port, v: 4 },
        pub,
        nonce,
        invite: inviteProof(token, proofPub, nonce, id)
      })
    }
    await knock('mallory-1', mallory, seen)
    await until('swapped key is a plain knock', async () => (await linkOf(b.w, 'mallory-1'))?.state === 'incoming')
    await sleep(300)
    assert.equal((await linkOf(b.w, 'mallory-1'))?.state, 'incoming', 'not auto-accepted')
    assert.ok((await state(b.w)).me.invite, 'one miss keeps the invite')

    // Five misses burn it.
    for (let i = 2; i <= 5; i++) await knock(`mallory-${i}`, mallory, seen)
    assert.equal((await state(b.w)).me.invite, null, 'burnt after five misses')
    await assert.rejects(a.w.request('peer.connectAddress', { address: '127.0.0.1:1/xyz' }), /invite code/)
  } finally {
    await a.mod.deactivate()
    await b.mod.deactivate()
    await c.mod.deactivate()
  }
})

test('knock_message sends a plain chat message, as if typed', async () => {
  const a = await start('Alice')
  const b = await start('Bob')
  try {
    const code = ((await b.w.request('invite.create')) as LanState).me.invite!.code
    await a.w.request('peer.connectAddress', { address: `127.0.0.1:${b.port}/${tokenOf(code)}` })
    await until('connected', async () => (await linkOf(a.w, b.id))?.state === 'connected')

    const tools = ((await mcp(a.w, 'tools/list')) as { tools: { name: string }[] }).tools.map((t) => t.name)
    assert.ok(tools.includes('knock_message'))

    const r = await tool(a.w, 'knock_message', { to: 'bob', text: '  build is fixed  ' })
    assert.equal(r.isError, false, r.text)
    assert.match(r.text, /Sent to Bob/)
    const mine = (await chat(a.w, b.id)).at(-1)!
    assert.equal(mine.from, 'me')
    assert.equal(mine.text, 'build is fixed')
    await until('bob got it', async () => (await chat(b.w, a.id)).some((m) => m.text === 'build is fixed' && m.from === 'them'))

    assert.equal((await tool(a.w, 'knock_message', { to: 'Bob', text: '   ' })).isError, true)
    const nobody = await tool(a.w, 'knock_message', { to: 'Zed', text: 'hi' })
    assert.equal(nobody.isError, true)
    assert.match(nobody.text, /No connected colleague/)
  } finally {
    await a.mod.deactivate()
    await b.mod.deactivate()
  }
})

test('a second copy of Knock Knock says so instead of a bare port error', async () => {
  const { McpServer } = await import('./mcp')
  const first = new McpServer({ name: 'knock-knock', version: 't', instructions: '' })
  await first.start(0)
  try {
    const second = new McpServer({ name: 'knock-knock', version: 't', instructions: '' })
    await second.start(first.port!)
    assert.equal(second.port, null)
    assert.match(second.error ?? '', /Another copy of Knock Knock/)
  } finally {
    await first.stop()
  }
})
