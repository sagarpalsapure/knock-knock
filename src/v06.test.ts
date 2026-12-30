// v0.6: reminders, "send when my agent finishes", notification prefs, @mentions, ask the team,
// review requests, due dates and Tailscale discovery.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { execFileSync } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as main from './worker'
import { allows, DEFAULT_NOTIFY, inQuiet } from './extras'
import { mentions } from './rooms'

const dir = mkdtempSync(join(tmpdir(), 'knock-v06-'))
process.env.KNOCK_INBOX = join(dir, 'inbox')
process.env.KNOCK_MCP_PORT = '0'
process.env.KNOCK_TICK_MS = '200'
// Off unless a test turns it on, so no worker says hello to a real Knock Knock on this laptop.
process.env.KNOCK_TAILSCALE_CLI = ''

const repo = join(dir, 'repo')
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' })
mkdirSync(repo)
g(repo, 'init', '-q', '-b', 'main')
g(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init')
writeFileSync(join(repo, 'app.ts'), 'export const a = 1\n')
g(repo, 'add', '.')
g(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'app')
writeFileSync(join(repo, 'app.ts'), 'export const a = 2\n')

// A fake `orca` CLI: one chat session whose state the test sets, and a log of what was sent to it.
const agentState = join(dir, 'agent-state')
const sentLog = join(dir, 'sent.log')
writeFileSync(agentState, 'idle')
const cli = join(dir, 'orca')
writeFileSync(
  cli,
  `#!/usr/bin/env node
const fs = require('fs')
const args = process.argv.slice(2)
let result = {}
if (args[0] === 'agent' && args[1] === 'list') result = { agents: [{ orcaSessionId: 'sess-1', kind: 'chat', agent: 'claude', state: fs.readFileSync(${JSON.stringify(agentState)}, 'utf8').trim(), title: 'Refund fix', hostId: 'local', updatedAt: 1 }] }
else if (args[0] === 'agent' && args[1] === 'send') fs.appendFileSync(${JSON.stringify(sentLog)}, args[3] + '\\n---\\n')
else if (args[0] === 'worktree') result = { worktrees: [] }
process.stdout.write(JSON.stringify({ ok: true, result }))
`
)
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
type Host = ReturnType<typeof mockHost>
const state = async (w: W) => (await w.request('state.get')) as LanState
const hs = async (w: W) => (await w.request('handoffs.get')) as HandoffState
const shown = (h: Host) => h.callsOf('notifications.show') as { title: string; body?: string }[]

let copies = 0
async function start(name: string) {
  const mod = (await import(`./worker.ts?v06=${++copies}`)) as typeof main
  const host = mockHost({ settings: { displayName: name } })
  const w = await mountWorker(mod, { host })
  const s = await until(name, async () => {
    const x = await state(w)
    return x.me.port ? x : null
  })
  return { w, host, id: s.me.id, port: s.me.port!, mod }
}
async function link(a: { w: W; id: string }, b: { w: W; id: string; port: number }) {
  const code = ((await b.w.request('invite.create')) as LanState).me.invite!.code
  await a.w.request('peer.connectAddress', { address: `127.0.0.1:${b.port}/${code.split('/')[1]}` })
  await until('connected', async () => (await state(a.w)).links.find((l) => l.peerId === b.id)?.state === 'connected')
  await until('connected back', async () => (await state(b.w)).links.find((l) => l.peerId === a.id)?.state === 'connected')
}
async function tool(w: W, name: string, args: Record<string, unknown>) {
  const port = await until('mcp', async () => (await hs(w)).agentTools.port)
  const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
  })
  const r = ((await res.json()) as { result: { content: { text: string }[]; isError?: boolean } }).result
  return { text: r.content[0].text, isError: !!r.isError }
}

test('quiet hours and the "important only" level', () => {
  const at = (h: number) => new Date(2026, 0, 5, h, 30)
  const quiet = { level: 'all' as const, quiet: { on: true, from: 19, to: 9 } }
  assert.equal(inQuiet(quiet, at(22)), true)
  assert.equal(inQuiet(quiet, at(3)), true)
  assert.equal(inQuiet(quiet, at(9)), false)
  assert.equal(inQuiet(quiet, at(18)), false)
  assert.equal(inQuiet({ ...quiet, quiet: { on: true, from: 12, to: 14 } }, at(13)), true)
  assert.equal(inQuiet({ ...quiet, quiet: { ...quiet.quiet, on: false } }, at(22)), false)
  assert.equal(allows(quiet, 'important', at(22)), false, 'quiet hours hold everything')
  assert.equal(allows(DEFAULT_NOTIFY, 'message', at(22)), true)
  const important = { ...DEFAULT_NOTIFY, level: 'important' as const }
  assert.equal(allows(important, 'message', at(12)), false)
  assert.equal(allows(important, 'important', at(12)), true)
})

test('@mentions match the first name, the whole name, and @here', () => {
  assert.equal(mentions('hey @asha can you look', 'Asha Rao'), true)
  assert.equal(mentions('ping @asharao', 'Asha Rao'), true)
  assert.equal(mentions('@Asha.', 'Asha Rao (Mac)'), true)
  assert.equal(mentions('@here standup in 5', 'Asha Rao'), true)
  assert.equal(mentions('mail asha@acme.com', 'Asha Rao'), false)
  assert.equal(mentions('@ashok', 'Asha Rao'), false)
  assert.equal(mentions('no tags', 'Asha Rao'), false)
})

test('a reminder fires once, and notification prefs persist', async () => {
  const a = await start('Asha')
  try {
    await assert.rejects(a.w.request('reminder.add', { text: 'x', due: Date.now() - 1 }), /future/)
    let s = (await a.w.request('reminder.add', { text: '  follow up on   refunds ', due: Date.now() + 500 })) as LanState
    assert.equal(s.extras!.reminders.length, 1)
    assert.equal(s.extras!.reminders[0].text, 'follow up on refunds')
    await until('reminder fired', async () => shown(a.host).some((n) => n.title === 'Reminder' && /follow up on refunds/.test(n.body ?? '')), 8000)
    assert.equal((await state(a.w)).extras!.reminders.length, 0)

    // Removing one before it's due means it never fires.
    s = (await a.w.request('reminder.add', { text: 'never', due: Date.now() + 60000 })) as LanState
    s = (await a.w.request('reminder.remove', { id: s.extras!.reminders[0].id })) as LanState
    assert.equal(s.extras!.reminders.length, 0)

    s = (await a.w.request('notify.set', { level: 'important', quiet: { on: true, from: 20, to: 8 } })) as LanState
    assert.deepEqual(s.extras!.prefs, { level: 'important', quiet: { on: true, from: 20, to: 8 } })
    assert.deepEqual(a.host.data().storage.notifyPrefs, s.extras!.prefs)
  } finally {
    await a.mod.deactivate()
  }
})

test('when a watched session stops working, it is asked to brief the colleague', async () => {
  const a = await start('Asha')
  const b = await start('Ravi')
  try {
    await link(a, b)
    writeFileSync(agentState, 'idle')
    await assert.rejects(a.w.request('watch.add', { peerId: b.id, sessionId: 'nope' }), /not running/)
    const s = (await a.w.request('watch.add', { peerId: b.id, sessionId: 'sess-1', note: 'please test it' })) as LanState
    assert.equal(s.extras!.watches.length, 1)
    assert.equal(s.extras!.watches[0].sawBusy, false)

    // Idle at the start: nothing happens until it works and then stops.
    await sleep(600)
    assert.equal(existsSync(sentLog), false)
    writeFileSync(agentState, 'working')
    await until('saw it working', async () => (await state(a.w)).extras!.watches[0]?.sawBusy)
    writeFileSync(agentState, 'done')
    await until('session asked', async () => existsSync(sentLog) && readFileSync(sentLog, 'utf8').includes('knock_share_context'))
    const prompt = readFileSync(sentLog, 'utf8')
    assert.match(prompt, /colleague Ravi/)
    assert.match(prompt, /please test it/)
    assert.equal((await state(a.w)).extras!.watches.length, 0, 'fires once')
    await until('notified', async () => shown(a.host).some((n) => n.title === 'Ravi' && /finished/.test(n.body ?? '')))
  } finally {
    writeFileSync(agentState, 'idle')
    appendFileSync(sentLog, '')
    await a.mod.deactivate()
    await b.mod.deactivate()
  }
})

test('ask the team, collect answers, request a review and set a due date', async () => {
  const a = await start('Asha')
  const b = await start('Ravi')
  const c = await start('Meera')
  try {
    await link(a, b)
    await link(a, c)
    const asked = await tool(a.w, 'knock_ask_team', { question: 'Who owns the refund service?' })
    assert.equal(asked.isError, false, asked.text)
    const q = JSON.parse(asked.text) as { question_id: string; asked: string[] }
    assert.deepEqual([...q.asked].sort(), ['Meera', 'Ravi'])

    let answers = JSON.parse((await tool(a.w, 'knock_team_answers', { question_id: q.question_id })).text) as {
      answered: string
      answers: { colleague: string; state: string }[]
    }
    assert.equal(answers.answered, '0 of 2')

    const tb = await until('ravi got it', async () => (await hs(b.w)).threads.find((t) => t.title === 'Who owns the refund service?'))
    await b.w.request('handoff.reply', { threadId: tb.id, body: 'Payments team, ask Kiran.' })
    answers = await until('answer back', async () => {
      const r = JSON.parse((await tool(a.w, 'knock_team_answers', { question_id: q.question_id })).text) as typeof answers & {
        answers: { answers: string[] }[]
      }
      return r.answered === '1 of 2' ? r : null
    })
    const ravi = answers.answers.find((x) => x.colleague === 'Ravi') as unknown as { state: string; answers: string[] }
    assert.equal(ravi.state, 'answered')
    assert.deepEqual(ravi.answers, ['Payments team, ask Kiran.'])
    assert.equal((await tool(a.w, 'knock_team_answers', { question_id: 'nope' })).isError, true)

    // A review request carries the diff and the review instructions.
    const rev = await tool(a.w, 'knock_request_review', { to: 'Ravi', repo_path: repo, title: 'Refund retries', note: 'Check the backoff.' })
    assert.equal(rev.isError, false, rev.text)
    const rt = await until('review arrived', async () => (await hs(b.w)).threads.find((t) => t.title === 'Review: Refund retries'))
    assert.equal(rt.kind, 'task')
    assert.match(rt.messages[0].body, /Check the backoff/)
    assert.match(rt.messages[0].diff!.text, /\+export const a = 2/)

    // Due dates: set, clear, and overdue shows in the thread.
    const mine = (await hs(a.w)).threads.find((t) => t.title === 'Review: Refund retries')!
    const due = Date.now() + 3600000
    let st = (await a.w.request('handoff.due', { threadId: mine.id, due })) as HandoffState
    assert.equal(st.threads.find((t) => t.id === mine.id)!.due, due)
    st = (await a.w.request('handoff.due', { threadId: mine.id, due: null })) as HandoffState
    assert.equal(st.threads.find((t) => t.id === mine.id)!.due, undefined)
    st = (await a.w.request('handoff.due', { threadId: mine.id, due: 'soon' as unknown as number })) as HandoffState
    assert.equal(st.threads.find((t) => t.id === mine.id)!.due, undefined, 'junk clears it')
  } finally {
    await a.mod.deactivate()
    await b.mod.deactivate()
    await c.mod.deactivate()
  }
})

test('colleagues on the tailnet show up without a broadcast beacon', async () => {
  const b = await start('Ravi')
  const fake = join(dir, 'tailscale')
  writeFileSync(
    fake,
    `#!/bin/sh\ncat <<'EOF'\n${JSON.stringify({
      BackendState: 'Running',
      Self: { TailscaleIPs: ['100.64.0.1'] },
      Peer: { a: { Online: true, TailscaleIPs: ['127.0.0.1', 'fd7a::1'] }, off: { Online: false, TailscaleIPs: ['100.64.0.9'] } }
    })}\nEOF\n`
  )
  chmodSync(fake, 0o755)
  process.env.KNOCK_TAILSCALE_CLI = fake
  process.env.KNOCK_TAILSCALE_PORT = String(b.port)
  const a = await start('Asha')
  try {
    const p = await until('found over tailscale', async () => (await state(a.w)).peers.find((x) => x.id === b.id && x.via === 'tailscale'))
    assert.equal(p.port, b.port)
    assert.equal(p.name, 'Ravi')
  } finally {
    process.env.KNOCK_TAILSCALE_CLI = ''
    delete process.env.KNOCK_TAILSCALE_PORT
    await a.mod.deactivate()
    await b.mod.deactivate()
  }
})
