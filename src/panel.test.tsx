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
        s = { ...s, links: [{ peerId, name: friend.name, state: 'outgoing', since: 1, unread: 0, online: true, code: '123 456' }] }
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
  assert.ok(view.find({ text: '1 online' }))
  await view.press({ text: 'Knock' })
  assert.deepEqual(w.calls, ['connect:f1'])
  assert.ok(view.find({ text: 'Knocked' }))
  assert.ok(view.find({ text: 'Cancel knock' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows an incoming request and accepts it, then chats', async () => {
  const w = scripted()
  w.setState({ me, peers: [friend], links: [{ peerId: 'f1', name: friend.name, state: 'incoming', since: 1, unread: 0, online: true, code: '123 456' }] })
  const view = await mount(panel, { host: w.host })
  assert.ok(view.summary().some((line) => line.includes('Someone is knocking')), view.summary().join('\n'))
  await view.press(view.findAll({ text: 'Accept' })[0])
  assert.deepEqual(w.calls, ['accept:f1'])
  await view.post('state.changed', w.get())
  await view.press({ text: 'Chat' })
  assert.ok(view.find({ text: 'No messages yet. Say hi.' }))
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

test('handoffs tab: a pending handoff is delivered to the chosen session', async () => {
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
      'state.get': () => ({ me, peers: [friend], links: [{ peerId: 'f1', name: friend.name, state: 'connected', since: 1, unread: 0, online: true, code: '123 456' }] }),
      'handoffs.get': () => hs,
      'handoffs.agents': () => ({
        agents: [{ sessionId: 's1', kind: 'chat', agent: 'claude', state: 'done', title: 'Payments API', workspace: 'api · main' }],
        workspaces: [{ worktreeId: 'wt1', name: 'api · main' }]
      }),
      'handoff.deliver': (input: unknown) => {
        delivered.push(input)
        hs = { ...hs, threads: [{ ...thread, status: 'delivered', wasDelivered: true, messages: [{ ...thread.messages[0], delivered: true }] }] }
        return hs
      }
    }
  })
  const view = await mount(panel, { host, persisted: { plugin: { tab: 'handoffs' } } })
  assert.ok(view.find({ text: 'Handoffs (1)' }) || view.summary().some((l) => l.includes('Handoffs (1)')), view.summary().join('\n'))
  assert.ok(view.find({ text: 'Add refund endpoint' }))
  assert.ok(view.find({ text: "From Asha (air)'s agent" }) || view.findAll({ text: /From Asha/ }).length > 0)
  await view.press({ text: 'Deliver' })
  assert.deepEqual(delivered, [{ threadId: 'kk-0000aaaa', target: { type: 'session', sessionId: 's1' } }])
  assert.deepEqual(view.errors, [])
  await view.unmount()
})
