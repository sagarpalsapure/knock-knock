// v0.4: encrypted bodies on the wire, files and code snippets in chat, group handoffs with
// attachments, and the history log. Real workers over real HTTP on this machine.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import http from 'node:http'
import { syncBuiltinESMExports } from 'node:module'
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import * as main from './worker'
import { safeName, saveIncoming } from './files'

const dir = mkdtempSync(join(tmpdir(), 'knock-v04-'))
process.env.KNOCK_INBOX = join(dir, 'inbox')
process.env.KNOCK_MCP_PORT = '0'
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
if (args[0] === 'agent' && args[1] === 'list') result = { agents: [{ orcaSessionId: 'sess-x', kind: 'chat', agent: 'claude', state: 'done', worktreeId: 'wt', workspace: 'main', repo: 'r', hostId: 'local', title: 'T', updatedAt: 1 }] }
else if (args[0] === 'agent' && args[1] === 'send') result = { accepted: true }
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

async function start(name: string) {
  const w = await mountWorker(main, { host: mockHost({ settings: { displayName: name } }) })
  const s = await until(name, async () => { const x = await state(w); return x.me.port ? x : null })
  return { w, id: s.me.id, port: s.me.port! }
}
/** Connect by address (no UDP needed), then accept. */
async function link(a: { w: W }, b: { w: W; id: string; port: number }, aId: string) {
  await a.w.request('peer.connectAddress', { address: `127.0.0.1:${b.port}` })
  await until('knock', async () => (await state(b.w)).links.some((l) => l.peerId === aId && l.state === 'incoming'))
  await b.w.request('link.accept', { peerId: aId })
  await until('connected', async () => (await state(a.w)).links.some((l) => l.peerId === b.id && l.state === 'connected'))
}

async function mcp(w: W, name: string, args: Record<string, unknown>) {
  const port = await until('mcp', async () => ((await w.request('handoffs.get')) as HandoffState).agentTools.port)
  const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
  })
  const r = ((await res.json()) as { result: { content: { text: string }[]; isError?: boolean } }).result
  return { text: r.content[0].text, isError: !!r.isError }
}

/** Records every HTTP body this process sends (requests) while `fn` runs. */
async function sniff(fn: () => Promise<void>): Promise<string> {
  const original = http.request
  let seen = ''
  ;(http as { request: unknown }).request = (...args: unknown[]) => {
    const req = (original as (...a: unknown[]) => http.ClientRequest)(...args)
    const end = req.end.bind(req)
    ;(req as { end: unknown }).end = (chunk?: unknown, ...rest: unknown[]) => {
      if (chunk) seen += Buffer.from(chunk as Buffer).toString('utf8') + '\n'
      return (end as (...a: unknown[]) => unknown)(chunk, ...rest)
    }
    return req
  }
  syncBuiltinESMExports()
  try {
    await fn()
  } finally {
    ;(http as { request: unknown }).request = original
    syncBuiltinESMExports()
  }
  return seen
}

test('file names cannot escape the inbox or hide', async () => {
  assert.equal(safeName('../../etc/passwd'), 'passwd')
  assert.equal(safeName('..'), 'file')
  assert.equal(safeName('.zshrc'), '_.zshrc')
  assert.equal(safeName('a\u0000b<c>.txt'), 'a_b_c_.txt')
  const data = Buffer.from('hi').toString('base64')
  const one = await saveIncoming(['../evil'], { name: '../../x.txt', size: 2, sha256: '', data })
  const two = await saveIncoming(['../evil'], { name: '../../x.txt', size: 2, sha256: '', data })
  assert.ok(one.path!.startsWith(process.env.KNOCK_INBOX! + sep), one.path!)
  assert.notEqual(one.path, two.path, 'never overwrites')
  assert.match(two.name, /x \(2\)\.txt/)
})

test('chat is encrypted on the wire, with code snippets and files', async () => {
  const a = await start('Alice')
  const b = await start('Bob')
  try {
    await link(a, b, a.id)
    await until('encrypted both sides', async () =>
      (await state(a.w)).links[0]?.encrypted && (await state(b.w)).links[0]?.encrypted
    )

    // What actually goes over the network: no message text, no code, no file bytes.
    const src = join(dir, 'secret-plan.txt')
    writeFileSync(src, 'TOP-SECRET-FILE-CONTENT')
    const wire = await sniff(async () => {
      await a.w.request('chat.send', { peerId: b.id, text: 'the launch code is PINEAPPLE' })
      await a.w.request('chat.send', { peerId: b.id, text: '  if (x) {\n    return SECRET_FN()\n  }\n', language: 'typescript' })
      await a.w.request('chat.sendFile', { peerId: b.id, path: src })
    })
    assert.ok(wire.includes('"sealed"'), 'bodies are sealed')
    for (const leak of ['PINEAPPLE', 'SECRET_FN', 'secret-plan', Buffer.from('TOP-SECRET-FILE-CONTENT').toString('base64'), 'TOP-SECRET']) {
      assert.ok(!wire.includes(leak), `"${leak}" visible on the wire`)
    }

    const chat = await until('B chat', async () => {
      const list = (await b.w.request('chat.get', { peerId: a.id })) as ChatMessage[]
      return list.length === 3 ? list : null
    })
    assert.equal(chat[0].text, 'the launch code is PINEAPPLE')
    assert.equal(chat[1].code?.language, 'typescript')
    assert.equal(chat[1].text, '  if (x) {\n    return SECRET_FN()\n  }', 'indentation kept')
    const f = chat[2].file!
    assert.equal(f.name, 'secret-plan.txt')
    assert.ok(f.path && f.path.startsWith(join(process.env.KNOCK_INBOX!, 'Alice')), f.path ?? '')
    assert.equal(readFileSync(f.path!, 'utf8'), 'TOP-SECRET-FILE-CONTENT')

    // Bad paths fail with a clear message, nothing is sent
    await assert.rejects(() => a.w.request('chat.sendFile', { peerId: b.id, path: join(dir, 'nope.txt') }), /No file at/)
    await assert.rejects(() => a.w.request('chat.sendFile', { peerId: b.id, path: dir }), /not a file/)

    const hist = (await b.w.request('history.get', {})) as HistoryEvent[]
    assert.equal(hist[0].event, 'file_received')
    assert.deepEqual(a.w.refusals, [])
    assert.deepEqual(b.w.refusals, [])
  } finally {
    await a.w.deactivate()
    await b.w.deactivate()
  }
})

test('group handoff with an attachment reaches each colleague, and history records it', async () => {
  const a = await start('Alice')
  const b = await start('Bob')
  const c = await start('Cara')
  try {
    await link(a, b, a.id)
    await link(a, c, a.id)
    await until('encrypted', async () => (await state(a.w)).links.filter((l) => l.encrypted).length === 2)

    const spec = join(dir, 'api-spec.md')
    writeFileSync(spec, '# Refund API v2\nPOST /refunds')
    const sent = await mcp(a.w, 'knock_send', {
      to: 'everyone',
      kind: 'task',
      title: 'Adopt refund API v2',
      body: 'Switch your clients to v2. Spec attached.',
      files: [spec],
      session_id: 'sess-alice'
    })
    assert.equal(sent.isError, false, sent.text)
    const out = JSON.parse(sent.text) as { threads: { thread: string; to: string }[] }
    assert.deepEqual(out.threads.map((t) => t.to).sort(), ['Bob', 'Cara'])

    for (const [w, other] of [
      [b.w, 'Cara'],
      [c.w, 'Bob']
    ] as const) {
      const t = await until('pending', async () => ((await w.request('handoffs.get')) as HandoffState).threads.find((x) => x.status === 'pending'))
      assert.deepEqual(t.group?.others, [other])
      const file = t.messages[0].files![0]
      assert.equal(file.name, 'api-spec.md')
      assert.equal(readFileSync(file.path!, 'utf8'), '# Refund API v2\nPOST /refunds')
    }

    // Bob delivers: the text tells his agent about the group and where the file is
    const bt = ((await b.w.request('handoffs.get')) as HandoffState).threads[0]
    await b.w.request('handoff.deliver', { threadId: bt.id, target: { type: 'session', sessionId: 'sess-x' } })
    const delivered = cliCalls().find((x) => x[1] === 'send' && /Adopt refund API v2/.test(x[3]))!
    assert.match(delivered[3], /Also sent to: Cara/)
    assert.match(delivered[3], /api-spec\.md/)
    assert.match(delivered[3], /It is not from your user/)

    // History on Alice's side: two sends, then Bob's delivery
    await until('they delivered', async () =>
      ((await a.w.request('history.get', {})) as HistoryEvent[]).some((h) => h.event === 'they_delivered' && h.peerName === 'Bob')
    )
    const hist = (await a.w.request('history.get', {})) as HistoryEvent[]
    assert.equal(hist.filter((h) => h.event === 'sent').length, 2)
    assert.ok(hist.some((h) => h.event === 'sent' && /group of 2/.test(h.detail ?? '') && /1 file/.test(h.detail ?? '')))
    const onlyBob = (await a.w.request('history.get', { peerId: b.id })) as HistoryEvent[]
    assert.ok(onlyBob.every((h) => h.peerName === 'Bob'))
    const tool = await mcp(a.w, 'knock_history', { colleague: 'Cara' })
    assert.match(tool.text, /you sent a handoff/)
    assert.ok(!/Bob/.test(tool.text))

    // The panel's group form uses the same path
    await a.w.request('handoff.send', { peerIds: [b.id, c.id], kind: 'update', title: 'Deployed', body: 'v2 is live' })
    await until('C got update', async () => ((await c.w.request('handoffs.get')) as HandoffState).threads.some((t) => t.title === 'Deployed'))
    assert.ok(existsSync(process.env.KNOCK_INBOX!))
  } finally {
    await a.w.deactivate()
    await b.w.deactivate()
    await c.w.deactivate()
  }
})
