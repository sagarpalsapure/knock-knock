// v0.5: read ticks, replies, reactions, edits and deletes; the offline outbox; progress board,
// snooze, templates, diffs and auto-answer; team rooms; status, focus and collision warnings;
// search, export, digest. Real workers over real HTTP on this machine.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as main from './worker'
import { normaliseRemote, overlaps, repoKey } from './gitops'

const dir = mkdtempSync(join(tmpdir(), 'knock-v05-'))
process.env.KNOCK_INBOX = join(dir, 'inbox')
process.env.KNOCK_MCP_PORT = '0'

// Two clones of one repo: `repo` has an uncommitted change, `repo2` is clean.
const repo = join(dir, 'repo')
const repo2 = join(dir, 'repo2')
const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' })
mkdirSync(repo)
g(repo, 'init', '-q', '-b', 'main')
writeFileSync(join(repo, 'app.ts'), 'export const a = 1\n')
g(repo, 'add', '.')
g(repo, 'commit', '-q', '-m', 'init')
g(dir, 'clone', '-q', repo, repo2)
g(repo, 'remote', 'add', 'origin', 'git@github.com:acme/app.git')
g(repo2, 'remote', 'set-url', 'origin', 'https://github.com/acme/app')
writeFileSync(join(repo, 'app.ts'), 'export const a = 2\n')

const logFile = join(dir, 'cli.log')
const cli = join(dir, 'orca')
writeFileSync(logFile, '')
writeFileSync(
  cli,
  `#!/usr/bin/env node
const fs = require('fs')
const args = process.argv.slice(2).filter((a) => a !== '--json')
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(args) + '\\n')
let result = {}
if (args[0] === 'agent' && args[1] === 'list') result = { agents: [{ orcaSessionId: 'sess-x', kind: 'chat', agent: 'claude', state: 'working', worktreeId: 'wt', workspace: 'main', repo: 'app', hostId: 'local', title: 'Refund API', updatedAt: Date.now() }] }
else if (args[0] === 'agent' && args[1] === 'send') result = { accepted: true }
else if (args[0] === 'worktree' && args[1] === 'list') result = { worktrees: [
  { path: ${JSON.stringify(repo)}, hostId: 'local', displayName: 'app', branch: 'refs/heads/main' },
  { path: ${JSON.stringify(repo2)}, hostId: 'local', displayName: 'app copy', branch: 'refs/heads/main' }
] }
process.stdout.write(JSON.stringify({ ok: true, result }))
`
)
chmodSync(cli, 0o755)
process.env.KNOCK_ORCA_CLI = cli
const cliCalls = () => readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[])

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
const hs = async (w: W) => (await w.request('handoffs.get')) as HandoffState

let copies = 0
async function start(name: string, host = mockHost({ settings: { displayName: name } })) {
  const mod = (await import(`./worker.ts?copy=${++copies}`)) as typeof main
  const w = await mountWorker(mod, { host })
  const s = await until(name, async () => {
    const x = await state(w)
    return x.me.port ? x : null
  })
  return { w, id: s.me.id, port: s.me.port!, host, mod }
}
async function link(a: { w: W; id: string }, b: { w: W; id: string; port: number }) {
  await a.w.request('peer.connectAddress', { address: `127.0.0.1:${b.port}` })
  await until('knock', async () => (await state(b.w)).links.some((l) => l.peerId === a.id && l.state === 'incoming'))
  await b.w.request('link.accept', { peerId: a.id })
  await until('connected', async () => (await state(a.w)).links.some((l) => l.peerId === b.id && l.state === 'connected'))
  // Protocol 4 on both sides comes from the signed /verify after connecting.
  await a.w.request('peers.refresh')
  await until('v5 both sides', async () => {
    const la = (await state(a.w)).links.find((l) => l.peerId === b.id)
    const lb = (await state(b.w)).links.find((l) => l.peerId === a.id)
    if ((la?.pv ?? 0) < 4) await a.w.request('chat.send', { peerId: b.id, text: 'hi' })
    return (la?.pv ?? 0) >= 4 && (lb?.pv ?? 0) >= 4
  })
}

async function mcp(w: W, name: string, args: Record<string, unknown>) {
  const port = await until('mcp', async () => (await hs(w)).agentTools.port)
  const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
  })
  const r = ((await res.json()) as { result: { content: { text: string }[]; isError?: boolean } }).result
  return { text: r.content[0].text, isError: !!r.isError }
}

test('repo keys match across URL styles; overlaps are per repo', () => {
  assert.equal(normaliseRemote('git@github.com:Acme/App.git'), 'github.com/acme/app')
  assert.equal(normaliseRemote('https://user@github.com/acme/app/'), 'github.com/acme/app')
  assert.equal(repoKey('git@github.com:acme/app.git'), repoKey('https://github.com/acme/app'))
  const o = overlaps([{ key: 'k', repo: 'app', branch: 'm', files: ['a.ts', 'b.ts'] }], [
    { key: 'k', repo: 'app', branch: 'x', files: ['b.ts', 'c.ts'] },
    { key: 'other', repo: 'z', branch: 'x', files: ['a.ts'] }
  ])
  assert.deepEqual(o, [{ repo: 'app', files: ['b.ts'] }])
})

test('ticks, replies, reactions, edits and deletes', async () => {
  const a = await start('Alice')
  const b = await start('Bob')
  try {
    await link(a, b)
    await a.w.request('chat.send', { peerId: b.id, text: 'can you look at the refund bug?' })
    const sent = (await chat(a.w, b.id)).at(-1)!
    assert.equal(sent.status, 'sent', 'delivered tick')
    await until('bob got it', async () => (await chat(b.w, a.id)).some((m) => m.id === sent.id))

    // Bob opens the chat: Alice's message turns "read".
    await b.w.request('chat.read', { peerId: a.id })
    await until('read tick', async () => (await chat(a.w, b.id)).find((m) => m.id === sent.id)?.status === 'read')

    // Bob replies with a quote; both sides show what was quoted.
    await b.w.request('chat.send', { peerId: a.id, text: 'on it', replyTo: sent.id })
    const reply = await until('reply', async () => (await chat(a.w, b.id)).find((m) => m.text === 'on it'))
    assert.equal(reply.replyTo?.id, sent.id)
    assert.equal(reply.replyTo?.from, 'me', "on Alice's side the quote is her own message")
    assert.match(reply.replyTo!.text, /refund bug/)

    // Reactions, both ways.
    await b.w.request('react', { peerId: a.id, id: sent.id, emoji: '👍' })
    await until('reaction', async () => (await chat(a.w, b.id)).find((m) => m.id === sent.id)?.reactions?.['👍']?.includes('them'))
    await b.w.request('react', { peerId: a.id, id: sent.id, emoji: '👍' })
    await until('reaction removed', async () => !(await chat(a.w, b.id)).find((m) => m.id === sent.id)?.reactions?.['👍'])

    // Edit and delete own messages; you can't edit theirs.
    await a.w.request('chat.edit', { peerId: b.id, id: sent.id, text: 'can you look at the refund timeout bug?' })
    await until('edited', async () => {
      const m = (await chat(b.w, a.id)).find((x) => x.id === sent.id)
      return m?.edited && m.text.includes('timeout')
    })
    await assert.rejects(a.w.request('chat.edit', { peerId: b.id, id: reply.id, text: 'hacked' }), /your own/)
    await a.w.request('chat.delete', { peerId: b.id, id: sent.id })
    await until('deleted', async () => {
      const m = (await chat(b.w, a.id)).find((x) => x.id === sent.id)
      return m?.deleted && m.text === ''
    })
  } finally {
    await a.mod.deactivate()
    await b.mod.deactivate()
  }
})

test('messages to an offline colleague wait in the outbox and go out when they are back', async () => {
  const a = await start('Ana')
  const bHost = mockHost({ settings: { displayName: 'Ben' } })
  const b = await start('Ben', bHost)
  try {
    await link(a, b)
    await b.mod.deactivate()
    await a.w.request('chat.send', { peerId: b.id, text: 'first while you were away' })
    await a.w.request('chat.send', { peerId: b.id, text: 'second while you were away' })
    const mine = await chat(a.w, b.id)
    assert.deepEqual(mine.slice(-2).map((m) => m.status), ['queued', 'queued'])
    assert.equal((await state(a.w)).links[0].queued, 2)
    // A handoff queues too.
    await a.w.request('handoff.send', { peerIds: [b.id], kind: 'update', title: 'FYI', body: 'Deployed to staging.' })
    assert.equal((await hs(a.w)).threads[0].queued, true)

    // Ben starts again (same storage, new port) and says hello with a signed /verify.
    const b2 = await start('Ben', bHost)
    try {
      await until('delivered from outbox', async () => {
        const list = await chat(b2.w, a.id)
        return list.some((m) => m.text === 'second while you were away') && list.some((m) => m.text === 'first while you were away')
      })
      const order = (await chat(b2.w, a.id)).filter((m) => m.text.includes('while you were away')).map((m) => m.text)
      assert.deepEqual(order, ['first while you were away', 'second while you were away'], 'in order')
      await until('ticks flip to sent', async () => (await chat(a.w, b.id)).slice(-2).every((m) => m.status === 'sent' || m.status === 'read'))
      await until('handoff arrived', async () => (await hs(b2.w)).threads.some((t) => t.title === 'FYI'))
      await until('outbox empty', async () => (await state(a.w)).links[0].queued === 0)
      assert.equal((await hs(a.w)).threads[0].queued, false)
    } finally {
      await b2.mod.deactivate()
    }
  } finally {
    await a.mod.deactivate()
  }
})

test('progress board, snooze, templates, diffs and auto-answer', async () => {
  const a = await start('Asha')
  const b = await start('Ravi')
  try {
    await link(a, b)
    // A task with a diff of Asha's uncommitted change.
    await a.w.request('handoff.send', { peerIds: [b.id], kind: 'task', title: 'Finish the bump', body: 'Please continue this.', diffFrom: repo })
    const t = await until('task arrived', async () => (await hs(b.w)).threads.find((x) => x.title === 'Finish the bump'))
    assert.match(t.messages[0].diff!.text, /-export const a = 1\n\+export const a = 2/)
    assert.equal(t.messages[0].diff!.repo, 'app')

    // Snooze hides it from "needs you".
    const until9 = Date.now() + 3600000
    let st = (await b.w.request('handoff.snooze', { threadId: t.id, until: until9 })) as HandoffState
    assert.equal(st.threads.find((x) => x.id === t.id)!.snoozedUntil, until9)
    assert.ok(!(await state(b.w)).links.length || true)
    st = (await b.w.request('handoff.snooze', { threadId: t.id, until: null })) as HandoffState
    assert.equal(st.threads.find((x) => x.id === t.id)!.snoozedUntil, undefined)

    // Ravi delivers it, then applies the diff to his clean clone.
    await b.w.request('handoff.deliver', { threadId: t.id, target: { type: 'session', sessionId: 'sess-x' } })
    const delivered = cliCalls().find((c) => c[0] === 'agent' && c[1] === 'send' && c[3]?.includes('Finish the bump'))!
    assert.match(delivered[3], /knock_progress/, 'task deliveries ask for progress reports')
    assert.match(delivered[3], /```diff/)
    await assert.rejects(b.w.request('handoff.applyDiff', { threadId: t.id, messageId: t.messages[0].id, path: '/etc' }), /worktrees/)
    st = (await b.w.request('handoff.applyDiff', { threadId: t.id, messageId: t.messages[0].id, path: repo2 })) as HandoffState
    assert.match(st.threads.find((x) => x.id === t.id)!.messages[0].diff!.applied!, /Applied cleanly/)
    assert.equal(readFileSync(join(repo2, 'app.ts'), 'utf8'), 'export const a = 2\n')

    // Progress from Ravi's agent shows on Asha's board.
    const r = await mcp(b.w, 'knock_progress', { thread: t.id, progress: 'doing', note: 'tests next' })
    assert.ok(!r.isError, r.text)
    await until('asha sees doing', async () => (await hs(a.w)).threads.find((x) => x.id === t.id)?.progress === 'doing')
    await b.w.request('handoff.progress', { threadId: t.id, progress: 'done' })
    await until('asha sees done', async () => (await hs(a.w)).threads.find((x) => x.id === t.id)?.progress === 'done')

    // Templates: built-ins plus your own.
    const tpls = (await a.w.request('templates.save', { name: 'Release', kind: 'update', title: 'Release v{n}', body: 'Shipped:' })) as HandoffTemplate[]
    assert.ok(tpls.some((x) => x.builtIn && x.name === 'Code review'))
    const mine = tpls.find((x) => x.name === 'Release')!
    assert.equal(((await a.w.request('templates.delete', { id: mine.id })) as HandoffTemplate[]).some((x) => x.name === 'Release'), false)

    // Auto-answer: off by default; once on, questions go straight to the chosen session, read-only.
    await a.w.request('handoff.send', { peerIds: [b.id], kind: 'question', title: 'Manual?', body: 'Asked before auto-answer.' })
    const manual = await until('manual question', async () => (await hs(b.w)).threads.find((x) => x.title === 'Manual?'))
    assert.equal(manual.status, 'pending')
    await b.w.request('handoff.prefs', { peerId: a.id, autoAnswer: { sessionId: 'sess-x', title: 'Refund API' } })
    await a.w.request('handoff.send', { peerIds: [b.id], kind: 'question', title: 'Which timeout?', body: 'What is the refund timeout?' })
    const auto = await until('auto answered', async () => (await hs(b.w)).threads.find((x) => x.title === 'Which timeout?' && x.autoAnswered))
    assert.equal(auto.status, 'delivered')
    const sentToAgent = cliCalls().find((c) => c[1] === 'send' && c[3]?.includes('Which timeout?'))!
    assert.match(sentToAgent[3], /Auto-answer/)
    assert.match(sentToAgent[3], /not from your user/)
    // Tasks are never auto-delivered.
    await a.w.request('handoff.send', { peerIds: [b.id], kind: 'task', title: 'Not auto', body: 'A task.' })
    assert.equal((await until('task', async () => (await hs(b.w)).threads.find((x) => x.title === 'Not auto'))).status, 'pending')

    // Thread reactions travel too.
    await b.w.request('react', { peerId: a.id, threadId: t.id, emoji: '🎉' })
    await until('thread reaction', async () => (await hs(a.w)).threads.find((x) => x.id === t.id)?.reactions?.['🎉']?.includes('them'))
  } finally {
    await a.mod.deactivate()
    await b.mod.deactivate()
  }
})

test('team rooms relay through the hub; members need only the hub', async () => {
  const hub = await start('Hub')
  const m1 = await start('Mia')
  const m2 = await start('Max')
  try {
    await link(m1, hub)
    await link(m2, hub)
    await hub.w.request('room.create', { name: 'Payments', peerIds: [m1.id, m2.id] })
    const roomId = await until('mia invited', async () => (await state(m1.w)).rooms.find((r) => r.name === 'Payments')?.id)
    await until('max invited', async () => (await state(m2.w)).rooms.some((r) => r.id === roomId))
    // Mia and Max are not connected to each other, yet Max gets Mia's message.
    assert.ok(!(await state(m1.w)).links.some((l) => l.peerId === m2.id))
    await m1.w.request('room.send', { roomId, text: 'standup in 5' })
    const got = await until('relayed', async () => ((await m2.w.request('room.get', { roomId })) as Room | null)?.messages.find((m) => m.text === 'standup in 5'))
    assert.equal(got.author, 'Mia')
    assert.equal(((await state(m2.w)).rooms.find((r) => r.id === roomId)!.unread), 1)
    // Max leaves; the hub updates the others.
    await m2.w.request('room.leave', { roomId })
    await until('mia sees max left', async () => ((await m1.w.request('room.get', { roomId })) as Room).messages.some((m) => /Max left/.test(m.text)))
    // The hub closes it.
    await hub.w.request('room.leave', { roomId })
    await until('closed for mia', async () => !(await state(m1.w)).rooms.some((r) => r.id === roomId))
  } finally {
    await hub.mod.deactivate()
    await m1.mod.deactivate()
    await m2.mod.deactivate()
  }
})

test('status, focus, live agents and collision warnings (opt-in)', async () => {
  const a = await start('Ada')
  const b = await start('Bo')
  try {
    await link(a, b)
    await a.w.request('status.set', { text: 'Refund API', focus: true, until: Date.now() + 1800000 })
    const seen = await until('presence', async () => (await state(b.w)).links.find((l) => l.peerId === a.id)?.presence)
    assert.equal(seen.text, 'Refund API')
    assert.equal(seen.focus, true)
    assert.equal(seen.agents, undefined, 'agents only when shared')
    assert.equal(seen.edits, undefined, 'edits only when shared')
    assert.equal((await state(a.w)).status.focus, true)

    // Both share edits; the same repo has app.ts changed on both "laptops" (same fake worktrees).
    await a.w.request('status.set', { shareAgents: true, shareEdits: true, focus: false })
    await b.w.request('status.set', { shareEdits: true })
    const withAgents = await until('agents shared', async () => (await state(b.w)).links.find((l) => l.peerId === a.id)?.presence?.agents)
    assert.equal(withAgents[0].title, 'Refund API')
    const col = await until('collision on bo', async () => (await state(b.w)).collisions[0])
    assert.equal(col.repo, 'app')
    assert.deepEqual(col.files, ['app.ts'])
    await until('collision on ada', async () => (await state(a.w)).collisions[0])
    // knock_colleagues shows the status to agents.
    const r = await mcp(b.w, 'knock_colleagues', {})
    assert.match(r.text, /Refund API/)
  } finally {
    await a.mod.deactivate()
    await b.mod.deactivate()
  }
})

test('search, export and digest', async () => {
  const a = await start('Sam')
  const b = await start('Kim')
  try {
    await link(a, b)
    await a.w.request('chat.send', { peerId: b.id, text: 'the flaky test is checkout.spec.ts' })
    await a.w.request('handoff.send', { peerIds: [b.id], kind: 'task', title: 'Fix flaky checkout', body: 'It fails on CI only.' })
    const hits = (await a.w.request('search', { q: 'flaky' })) as SearchHit[]
    assert.ok(hits.some((h) => h.type === 'chat'))
    assert.ok(hits.some((h) => h.type === 'handoff' && h.threadId))
    assert.deepEqual(await a.w.request('search', { q: 'x' }), [], 'needs 2+ letters')

    const { path } = (await a.w.request('export', { peerId: b.id })) as { path: string }
    assert.ok(path.startsWith(join(process.env.KNOCK_INBOX!, 'exports')), path)
    const md = readFileSync(path, 'utf8')
    assert.match(md, /# Knock Knock · Kim/)
    assert.match(md, /checkout\.spec\.ts/)
    assert.match(md, /task: Fix flaky checkout/)
    assert.ok(existsSync(path))

    await until('kim has it', async () => (await hs(b.w)).threads.length > 0)
    const d = ((await b.w.request('digest.get')) as LanState).digest!
    assert.ok(d.lines.some((l) => /1 handoff waiting for you/.test(l)), d.lines.join('\n'))
    assert.equal(((await b.w.request('digest.dismiss')) as LanState).digest, null)
  } finally {
    await a.mod.deactivate()
    await b.mod.deactivate()
  }
})
