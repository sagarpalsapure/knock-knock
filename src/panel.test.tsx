// Panel behaviour against a scripted worker (no network): list, connect, accept, chat.
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'

const me = { id: 'me', name: 'Dev (laptop)', ips: ['192.168.1.10'], port: 47820, error: null, notice: null }
const friend: LanPeer = { id: 'f1', name: 'Asha (air)', host: 'air', ip: '192.168.1.22', port: 47820, lastSeen: 1, online: true }

function scripted() {
  let s: LanState = { me, peers: [friend], links: [] }
  let chat: ChatMessage[] = []
  const calls: string[] = []
  const host = mockHost({
    requests: {
      'state.get': () => s,
      'peers.refresh': () => s,
      'peer.connect': ({ peerId }: { peerId: string }) => {
        calls.push(`connect:${peerId}`)
        s = { ...s, links: [{ peerId, name: friend.name, state: 'outgoing', since: 1, unread: 0, online: true, code: '123 456', encrypted: true }] }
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
  assert.ok(view.find({ text: '1 to knock on' }))
  await view.press({ text: '✊ Knock' })
  assert.deepEqual(w.calls, ['connect:f1'])
  assert.ok(view.find({ text: 'Knocked' }))
  assert.ok(view.find({ text: 'Cancel knock' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows an incoming request and accepts it, then chats', async () => {
  const w = scripted()
  w.setState({ me, peers: [friend], links: [{ peerId: 'f1', name: friend.name, state: 'incoming', since: 1, unread: 0, online: true, code: '123 456', encrypted: true }] })
  const view = await mount(panel, { host: w.host })
  assert.ok(view.summary().some((line) => line.includes('Asha (air) is knocking')), view.summary().join('\n'))
  await view.press({ text: '🚪 Let them in' })
  assert.deepEqual(w.calls, ['accept:f1'])
  await view.post('state.changed', w.get())
  await view.press({ text: 'Open chat' })
  assert.ok(view.findAll({ text: /Nothing here yet/ }).length > 0, view.summary().join('\n'))
  await view.type({ label: 'Message' }, 'hello from Orca')
  await view.press({ text: 'Send' })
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
  w.setState({ me, peers: [], links: [] })
  const view = await mount(panel, { host: w.host })
  assert.ok(view.summary().some((line) => line.includes('Looking for other Orca')), view.summary().join('\n'))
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
      'state.get': () => ({ me, peers: [friend], links: [{ peerId: 'f1', name: friend.name, state: 'connected', since: 1, unread: 0, online: true, code: '123 456', encrypted: true }] }),
      'handoffs.get': () => hs,
      'handoffs.agents': () => ({
        agents: [{ sessionId: 's1', kind: 'chat', agent: 'claude', state: 'done', title: 'Payments API', workspace: 'api · main' }],
        workspaces: [{ worktreeId: 'wt1', name: 'api · main' }]
      }),
      'chat.view': () => ({ ok: true as const }),
      'chat.get': () => [{ id: 'c1', from: 'them' as const, text: 'sending you the refund task', at: 0 }],
      'chat.read': () => ({ me, peers: [friend], links: [{ peerId: 'f1', name: friend.name, state: 'connected' as const, since: 1, unread: 0, online: true, code: '123 456', encrypted: true }] }),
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
  assert.ok(view.find({ text: '1 handoff for you' }), view.summary().join('\n'))
  await view.press({ text: 'Open chat' })
  // One timeline: the chat line and the handoff card
  assert.ok(view.find({ text: 'sending you the refund task' }))
  assert.ok(view.find({ text: 'Add refund endpoint' }))
  assert.ok(view.findAll({ text: /Handoff from Asha/ }).length > 0)
  await view.press({ text: 'Deliver to my agent' })
  assert.deepEqual(delivered, [{ threadId: 'kk-0000aaaa', target: { type: 'session', sessionId: 's1' } }])
  assert.ok(view.find({ text: 'With your agent' }))
  // Handoff mode in the same composer
  await view.press({ text: 'Handoff to their agent' })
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
    me,
    peers: [friend],
    links: [{ peerId: 'f1', name: friend.name, state: 'connected', since: 1, unread: 0, online: true, code: '123 456', encrypted: true }]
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
  await chatView.press({ text: 'Open chat' })
  assert.ok(chatView.find({ text: '🔒 Encrypted' }), chatView.summary().join('\n'))
  assert.ok(chatView.findAll({ text: /spec\.pdf/ }).length > 0, chatView.summary().join('\n'))
  await chatView.press({ text: 'Show in Finder' })
  assert.deepEqual(revealed, [{ path: '/tmp/Knock Knock/Asha/spec.pdf' }])
  assert.deepEqual(chatView.errors, [])
  await chatView.unmount()
})
