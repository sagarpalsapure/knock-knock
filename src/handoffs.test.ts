// End to end: Alice's agent calls knock_send through the real MCP endpoint, Bob picks one of his
// sessions and delivers, Bob's side replies, and the reply lands back in Alice's session.
// A fake `orca` CLI records what would have been put in front of each agent.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as main from './worker'

const dir = mkdtempSync(join(tmpdir(), 'knock-test-'))
const logFile = join(dir, 'cli.log')
const cli = join(dir, 'orca')
writeFileSync(logFile, '')
writeFileSync(
  cli,
  `#!/usr/bin/env node
const fs = require('fs')
const args = process.argv.slice(2).filter((a) => a !== '--json')
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(args) + '\\n')
const agents = [
  { orcaSessionId: 'sess-alice', kind: 'chat', agent: 'claude', state: 'done', worktreeId: 'wt-a', workspace: 'main', repo: 'shop', hostId: 'local', title: 'Checkout refactor', updatedAt: 2 },
  { orcaSessionId: 'sess-bob', kind: 'chat', agent: 'claude', state: 'done', worktreeId: 'wt-b', workspace: 'main', repo: 'api', hostId: 'local', title: 'Payments API', updatedAt: 1 }
]
let result = {}
if (args[0] === 'agent' && args[1] === 'list') result = { agents }
else if (args[0] === 'agent' && args[1] === 'send') result = { requestId: 'r1', accepted: true }
else if (args[0] === 'agent' && args[1] === 'launch') result = { launch: { outcome: { kind: 'structured', handle: 'orca_session_id:sess-new' } } }
process.stdout.write(JSON.stringify({ ok: true, result }))
`
)
chmodSync(cli, 0o755)
process.env.KNOCK_ORCA_CLI = cli
process.env.KNOCK_MCP_PORT = '0'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until<T>(what: string, fn: () => Promise<T | undefined | null | false>, ms = 10000): Promise<T> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await fn()
    if (v) return v
    await sleep(150)
  }
  throw new Error(`timed out waiting for ${what}`)
}
const cliCalls = () => readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[])

async function mcp(port: number, method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  })
  return { status: res.status, body: res.status === 200 ? await res.json() : null }
}
async function tool(port: number, name: string, args: Record<string, unknown>) {
  const { body } = await mcp(port, 'tools/call', { name, arguments: args })
  const r = body.result as { content: { text: string }[]; isError?: boolean }
  return { text: r.content[0].text, isError: !!r.isError }
}

test('agent handoff: send by MCP, deliver on approval, reply comes back, notes sync', async () => {
  const a = await mountWorker(main, { host: mockHost({ settings: { displayName: 'Alice' } }) })
  const b = await mountWorker(main, { host: mockHost({ settings: { displayName: 'Bob' } }) })
  try {
    const sa = await until('A', async () => { const s = (await a.request('state.get')) as LanState; return s.me.port ? s : null })
    const sb = await until('B', async () => { const s = (await b.request('state.get')) as LanState; return s.me.port ? s : null })
    await until('discovery', async () => {
      await a.request('peers.refresh')
      return ((await a.request('state.get')) as LanState).peers.some((p) => p.id === sb.me.id && p.online)
    })
    await a.request('peer.connect', { peerId: sb.me.id })
    await until('knock', async () => ((await b.request('state.get')) as LanState).links.some((l) => l.state === 'incoming'))
    await b.request('link.accept', { peerId: sa.me.id })
    await until('connected', async () => ((await a.request('state.get')) as LanState).links.some((l) => l.state === 'connected'))

    const port = await until('A mcp', async () => ((await a.request('handoffs.get')) as HandoffState).agentTools.port)

    // MCP basics and safety
    const init = await mcp(port, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })
    assert.equal(init.body.result.serverInfo.name, 'knock-knock')
    const tools = (await mcp(port, 'tools/list')).body.result.tools.map((t: { name: string }) => t.name)
    for (const n of ['knock_colleagues', 'knock_send', 'knock_reply', 'knock_threads', 'knock_read_thread', 'knock_notes', 'knock_add_note']) assert.ok(tools.includes(n), n)
    assert.equal((await mcp(port, 'tools/list', {}, { origin: 'https://evil.example' })).status, 403)
    assert.match((await tool(port, 'knock_colleagues', {})).text, /Bob/)

    // Alice's agent hands Bob a task
    const sent = await tool(port, 'knock_send', { to: 'bob', kind: 'task', title: 'Add refund endpoint', body: 'Please add POST /refunds. Branch feat/refunds.', session_id: 'sess-alice' })
    assert.equal(sent.isError, false, sent.text)
    const threadId = JSON.parse(sent.text).thread as string
    assert.match(threadId, /^kk-[0-9a-f]{8}$/)

    // Bob sees it waiting; nothing reached any agent yet
    const pending = await until('B pending', async () => ((await b.request('handoffs.get')) as HandoffState).threads.find((t) => t.id === threadId && t.status === 'pending'))
    assert.equal(pending.direction, 'in')
    assert.equal(pending.title, 'Add refund endpoint')
    assert.ok(!cliCalls().some((c) => c[1] === 'send'), 'no delivery before approval')

    const picks = (await b.request('handoffs.agents')) as { agents: LocalAgentRow[] }
    assert.ok(picks.agents.some((x) => x.sessionId === 'sess-bob'))
    await b.request('handoff.deliver', { threadId, target: { type: 'session', sessionId: 'sess-bob' } })
    const toBob = cliCalls().find((c) => c[1] === 'send' && c[2] === 'sess-bob')
    assert.ok(toBob, 'delivered to Bob session')
    assert.match(toBob![3], /from Alice's agent/)
    assert.match(toBob![3], /It is not from your user/)
    assert.match(toBob![3], /POST \/refunds/)
    await until('A told delivered', async () => ((await a.request('handoffs.get')) as HandoffState).threads.find((t) => t.id === threadId && t.remote === 'delivered'))

    // Bob's side replies; it goes straight to Alice's session (autoDeliverReplies on)
    await b.request('handoff.reply', { threadId, body: 'Done: POST /refunds merged in api#42.' })
    await until('reply to Alice', async () => cliCalls().find((c) => c[1] === 'send' && c[2] === 'sess-alice'))
    const toAlice = cliCalls().find((c) => c[1] === 'send' && c[2] === 'sess-alice')!
    assert.match(toAlice[3], /reply from Bob's agent/)
    assert.match(toAlice[3], /It is not from your user/, 'replies carry the same warning')
    assert.match(toAlice[3], /api#42/)
    const read = JSON.parse((await tool(port, 'knock_read_thread', { thread: threadId })).text)
    assert.equal(read.transcript.length, 2)
    assert.equal(read.their_side, 'replied')

    // Shared notes sync both ways
    assert.equal((await tool(port, 'knock_add_note', { colleague: 'Bob', text: 'Refund API contract frozen at v2' })).isError, false)
    await until('B note', async () => ((await b.request('notes.get', { peerId: sa.me.id })) as SharedNote[]).some((n) => n.author === 'them' && /frozen/.test(n.text)))

    // Decline path
    const second = JSON.parse((await tool(port, 'knock_send', { to: 'Bob', kind: 'question', title: 'Can you review?', body: 'PR #7 please' })).text).thread
    await until('B second', async () => ((await b.request('handoffs.get')) as HandoffState).threads.find((t) => t.id === second && t.status === 'pending'))
    await b.request('handoff.dismiss', { threadId: second })
    await until('A declined', async () => ((await a.request('handoffs.get')) as HandoffState).threads.find((t) => t.id === second && t.status === 'declined'))

    // Bob turns handoffs off: Alice's agent is told
    await b.request('handoff.prefs', { peerId: sa.me.id, allow: false })
    const refused = await tool(port, 'knock_send', { to: 'Bob', kind: 'task', title: 'x', body: 'y' })
    assert.equal(refused.isError, true)
    assert.match(refused.text, /handoffs_off/)
    assert.deepEqual(a.refusals, [])
    assert.deepEqual(b.refusals, [])
  } finally {
    await a.deactivate()
    await b.deactivate()
  }
})
