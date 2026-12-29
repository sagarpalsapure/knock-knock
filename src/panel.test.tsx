// Panel behaviour against a scripted worker (no network): list, connect, accept, chat.
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'

/** Press the sidebar row (a whole-row ListItem) whose text matches. */
const row = (view: { findAll(q: { type: string }): { text: string }[] }, name: RegExp) => {
  const hit = view.findAll({ type: 'ListItem' }).find((e) => name.test(e.text))
  if (!hit) throw new Error(`no sidebar row matching ${name}`)
  return hit as never
}

const extra = { status: { text: '', focus: false, until: null, shareAgents: false, shareEdits: false }, collisions: [], digest: null, rooms: [] }
const me = { id: 'me', name: 'Dev (laptop)', ips: ['192.168.1.10'], port: 47820, error: null, notice: null }
const friend: LanPeer = { id: 'f1', name: 'Asha (air)', host: 'air', ip: '192.168.1.22', port: 47820, lastSeen: 1, online: true }

function scripted() {
  let s: LanState = { ...extra, me, peers: [friend], links: [] }
  let chat: ChatMessage[] = []
  const calls: string[] = []
  const host = mockHost({
    requests: {
      'state.get': () => s,
      'peers.refresh': () => s,
      'peer.connect': ({ peerId }: { peerId: string }) => {
        calls.push(`connect:${peerId}`)
        s = {
          ...s,
          links: [{ peerId, name: friend.name, state: 'outgoing', since: 1, unread: 0, online: true, code: '123 456', encrypted: true, pv: 4, queued: 0 }]
        }
        return s
      },
      'link.accept': ({ peerId }: { peerId: string }) => {
        calls.push(`accept:${peerId}`)
        s = { ...s, links: s.links.map((l) => ({ ...l, state: 'connected' as const })) }
        return s
      },
      'chat.view': () => ({ ok: true }),
      'chat.get': () => chat,
      'chat.read': () => s,
      'chat.send': ({ text }: { text: string }) => {
        chat = [...chat, { id: String(chat.length), from: 'me', text, at: 1 }]
        return chat
      }
    }
  })
  return { host, calls, setState: (next: LanState) => (s = next), get: () => s }
}

test('lists nearby Orca and sends a connect request', async () => {
  const w = scripted()
  const view = await mount(panel, { host: w.host })
  assert.ok(view.find({ text: 'Asha (air)' }), 'friend listed')
  assert.ok(view.find({ text: '1 on this Wi-Fi' }))
  await view.press({ text: 'Knock' })
  assert.deepEqual(w.calls, ['connect:f1'])
  assert.ok(view.find({ text: 'Cancel knock' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows an incoming request and accepts it, then chats', async () => {
  const w = scripted()
  w.setState({
    ...extra,
    me,
    peers: [friend],
    links: [{ peerId: 'f1', name: friend.name, state: 'incoming', since: 1, unread: 0, online: true, code: '123 456', encrypted: true, pv: 4, queued: 0 }]
  })
  const view = await mount(panel, { host: w.host })
  assert.ok(view.find({ text: 'KNOCKING' }), view.summary().join('\n'))
  assert.ok(view.find({ text: 'Wants to connect · code 123 456' }))
  await view.press({ text: 'Accept' })
  assert.deepEqual(w.calls, ['accept:f1'])
  await view.post('state.changed', w.get())
  await view.press(row(view, /Asha \(air\)/))
  assert.ok(view.findAll({ text: /very beginning/ }).length > 0, view.summary().join('\n'))
  await view.type({ label: 'Message' }, 'hello from Orca')
  await view.press({ label: /^Send/ })
  assert.ok(view.find({ text: 'hello from Orca' }))
  // A reply arrives while the chat is open
  await view.post('chat.message', { peerId: 'f1', message: { id: 'r1', from: 'them', text: 'got it', at: 2 } })
  assert.ok(view.find({ text: 'got it' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('empty network shows the searching state', async () => {
  const w = scripted()
  w.setState({ ...extra, me, peers: [], links: [] })
  const view = await mount(panel, { host: w.host })
  assert.ok(
    view.summary().some((line) => line.includes('Looking for Orca')),
    view.summary().join('\n')
  )
  await view.unmount()
})

test('a handoff shows inside the conversation and is delivered from its card', async () => {
  const thread: HandoffThread = {
    id: 'kk-0000aaaa',
    peerId: 'f1',
    peerName: 'Asha (air)',
    direction: 'in',
    kind: 'task',
    title: 'Add refund endpoint',
    createdAt: 1,
    updatedAt: 1,
    status: 'pending',
    origin: null,
    messages: [{ id: 'm1', from: 'them', body: 'Please add **POST /refunds**', at: 1 }]
  }
  let hs: HandoffState = { threads: [thread], prefs: {}, settings: { autoReplies: true, autoFollowups: true }, agentTools: { port: 47822, error: null } }
  const delivered: unknown[] = []
  const host = mockHost({
    requests: {
      'state.get': () => ({
        ...extra,
        me,
        peers: [friend],
        links: [{ peerId: 'f1', name: friend.name, state: 'connected', since: 1, unread: 0, online: true, code: '123 456', encrypted: true, pv: 4, queued: 0 }]
      }),
      'handoffs.get': () => hs,
      'handoffs.agents': () => ({
        agents: [{ sessionId: 's1', kind: 'chat', agent: 'claude', state: 'done', title: 'Payments API', workspace: 'api · main' }],
        workspaces: [{ worktreeId: 'wt1', name: 'api · main' }]
      }),
      'chat.view': () => ({ ok: true as const }),
      'chat.get': () => [{ id: 'c1', from: 'them' as const, text: 'sending you the refund task', at: 0 }],
      'chat.read': () => ({
        ...extra,
        me,
        peers: [friend],
        links: [
          {
            peerId: 'f1',
            name: friend.name,
            state: 'connected' as const,
            since: 1,
            unread: 0,
            online: true,
            code: '123 456',
            encrypted: true,
            pv: 4,
            queued: 0
          }
        ]
      }),
      'notes.get': () => [],
      'handoff.deliver': (input: unknown) => {
        delivered.push(input)
        hs = { ...hs, threads: [{ ...thread, status: 'delivered', wasDelivered: true, messages: [{ ...thread.messages[0], delivered: true }] }] }
        return hs
      }
    }
  })
  const view = await mount(panel, { host })
  // Home: the chat row says a handoff is waiting
  assert.ok(view.findAll({ text: /1 handoff waiting/ }).length > 0, view.summary().join('\n'))
  await view.press(row(view, /Asha \(air\)/))
  // One timeline: the chat line and the handoff card
  assert.ok(view.find({ text: 'sending you the refund task' }))
  assert.ok(view.find({ text: 'Add refund endpoint' }))
  assert.ok(view.findAll({ text: /Asha \(air\)'s agent/ }).length > 0)
  await view.press({ text: 'Deliver to my agent' })
  assert.deepEqual(delivered, [{ threadId: 'kk-0000aaaa', target: { type: 'session', sessionId: 's1' } }])
  assert.ok(view.find({ text: 'With your agent' }))
  // Handoff mode in the same composer
  await view.press({ label: /^Hand off to/ })
  assert.ok(view.find({ label: 'Details for their agent' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('history tab lists who handed off what; chat shows code, files and the lock', async () => {
  const events: HistoryEvent[] = [
    { id: 'h2', at: 2, peerId: 'f1', peerName: 'Asha (air)', event: 'they_delivered', title: 'Adopt refund API v2', threadId: 'kk-1' },
    { id: 'h1', at: 1, peerId: 'f1', peerName: 'Asha (air)', event: 'sent', title: 'Adopt refund API v2', threadId: 'kk-1', detail: 'group of 2 · 1 file' }
  ]
  const chat: ChatMessage[] = [
    { id: 'c1', from: 'them', text: 'const x = 1', at: 1, code: { language: 'typescript' } },
    { id: 'c2', from: 'them', text: 'spec.pdf', at: 2, file: { name: 'spec.pdf', size: 2048, path: '/tmp/Knock Knock/Asha/spec.pdf' } }
  ]
  const revealed: unknown[] = []
  const lanState: LanState = {
    ...extra,
    me,
    peers: [friend],
    links: [{ peerId: 'f1', name: friend.name, state: 'connected', since: 1, unread: 0, online: true, code: '123 456', encrypted: true, pv: 4, queued: 0 }]
  }
  const host = mockHost({
    requests: {
      'state.get': () => lanState,
      'handoffs.get': () => ({ threads: [], prefs: {}, settings: { autoReplies: true, autoFollowups: true }, agentTools: { port: 1, error: null } }),
      'history.get': () => events,
      'chat.view': () => ({ ok: true as const }),
      'chat.get': () => chat,
      'chat.read': () => lanState,
      'notes.get': () => [],
      'file.reveal': (input: unknown) => {
        revealed.push(input)
        return { ok: true as const }
      }
    }
  })
  const view = await mount(panel, { host, persisted: { plugin: { tab: 'history' } } })
  const text = view.summary().join('\n')
  assert.match(text, /Table "Handoff history": 2 row\(s\)/, text)
  await view.unmount()

  const chatView = await mount(panel, { host, persisted: { plugin: { tab: 'chats' } } })
  await chatView.press(row(chatView, /Asha \(air\)/))
  await chatView.press({ label: 'Details' })
  assert.ok(chatView.find({ text: 'End-to-end encrypted' }), chatView.summary().join('\n'))
  assert.ok(chatView.findAll({ text: /spec\.pdf/ }).length > 0, chatView.summary().join('\n'))
  await chatView.press({ text: 'Show in Finder' })
  assert.deepEqual(revealed, [{ path: '/tmp/Knock Knock/Asha/spec.pdf' }])
  assert.deepEqual(chatView.errors, [])
  await chatView.unmount()
})

test('board tab, search results, message actions and rooms', async () => {
  const lanState: LanState = {
    ...extra,
    me,
    peers: [friend],
    links: [
      {
        peerId: 'f1',
        name: friend.name,
        state: 'connected',
        since: 1,
        unread: 0,
        online: true,
        code: '123 456',
        encrypted: true,
        pv: 4,
        queued: 1,
        presence: { text: 'On refunds', focus: true, until: null, at: 1 }
      }
    ],
    rooms: [
      {
        id: 'r-0000aaaa',
        name: 'Payments',
        hub: 'f1',
        hubName: friend.name,
        members: [{ peerId: 'f1', name: friend.name }],
        messages: [],
        unread: 0,
        createdAt: 1
      }
    ]
  }
  const thread: HandoffThread = {
    id: 'kk-00000001',
    peerId: 'f1',
    peerName: friend.name,
    direction: 'out',
    kind: 'task',
    title: 'Ship refunds',
    createdAt: 1,
    updatedAt: 2,
    status: 'sent',
    remote: 'delivered',
    origin: null,
    progress: 'doing',
    messages: [{ id: 'm1', from: 'me', body: 'go', at: 1 }]
  }
  const calls: unknown[] = []
  const host = mockHost({
    requests: {
      'state.get': () => lanState,
      'handoffs.get': () => ({ threads: [thread], prefs: {}, settings: { autoReplies: true, autoFollowups: true }, agentTools: { port: 1, error: null } }),
      'templates.get': () => [],
      search: ({ q }: { q: string }) => [{ type: 'chat' as const, peerId: 'f1', name: friend.name, text: `…${q}…`, at: 1 }],
      'chat.view': () => ({ ok: true as const }),
      'chat.get': () => [{ id: 'x1', from: 'me' as const, text: 'hello there', at: 1, status: 'read' as const }],
      'chat.read': () => lanState,
      'notes.get': () => [],
      react: (input: unknown) => {
        calls.push(input)
        return { ok: true as const }
      }
    }
  })
  const view = await mount(panel, { host })
  assert.ok(view.findAll({ text: /Notifications paused/ }).length > 0, 'focus shown on the chat row')
  assert.ok(view.find({ text: 'payments' }), 'channel in the inbox')
  assert.ok(view.find({ text: '2 members' }))

  await view.press(row(view, /On refunds/))
  assert.ok(view.find({ text: '1 queued' }), 'queued count by the Send button')
  assert.ok(view.findAll({ text: /seen/ }).length > 0, view.summary().join('\n'))
  await view.press({ label: 'Message actions' })
  await view.press({ text: 'React' })
  await view.press({ text: '👍' })
  assert.deepEqual(calls, [{ peerId: 'f1', id: 'x1', emoji: '👍' }])
  assert.ok(view.find({ text: 'Edit' }))
  await view.press({ label: 'Back' })
  await view.type({ label: 'Search chats, handoffs, notes and rooms' }, 'refund')
  assert.ok(view.findAll({ text: /…refund…/ }).length > 0, view.summary().join('\n'))
  assert.deepEqual(view.errors, [])
  await view.unmount()

  const board = await mount(panel, { host, persisted: { plugin: { tab: 'board' } } })
  assert.ok(board.find({ text: 'Ship refunds' }), board.summary().join('\n'))
  assert.ok(board.find({ text: 'IN PROGRESS' }))
  assert.ok(board.find({ text: 'Tasks' }) && board.find({ text: '1' }))
  await board.unmount()
})
