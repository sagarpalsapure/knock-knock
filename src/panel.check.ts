// `orca plugin check` renders the panel once per scenario. `fresh`/`named` use the real worker on a
// fresh host; `chats` answers with sample data, for screenshots of the layout.
import { defineCheck } from 'orca/testing'

const now = Date.now()
const me = { id: 'me', name: 'Sagar (MBP)', ips: ['10.0.0.12'], port: 47820, error: null, notice: null }
const asha: LanLink = {
  peerId: 'asha',
  name: 'Asha (air)',
  state: 'connected',
  since: now - 86400000,
  unread: 1,
  online: true,
  code: '405 006',
  encrypted: true,
  last: { text: 'pushed the migration, can you check?', at: now - 120000, from: 'them' }
}
const ravi: LanLink = {
  peerId: 'ravi',
  name: 'Ravi (mini)',
  state: 'connected',
  since: now - 3600000,
  unread: 0,
  online: false,
  code: '118 942',
  encrypted: false,
  last: { text: 'thanks!', at: now - 3600000, from: 'me' }
}
const peers: LanPeer[] = [
  { id: 'asha', name: 'Asha (air)', host: 'air', ip: '10.0.0.21', port: 47820, lastSeen: now, online: true },
  { id: 'neha', name: 'Neha (pro)', host: 'pro', ip: '10.0.0.30', port: 47820, lastSeen: now, online: true, v: 3 }
]
const state: LanState = { me, peers, links: [asha, ravi] }
const threads: HandoffThread[] = [
  {
    id: 'kk-11112222',
    peerId: 'asha',
    peerName: 'Asha (air)',
    direction: 'in',
    kind: 'task',
    title: 'Add the refund endpoint',
    createdAt: now - 60000,
    updatedAt: now - 60000,
    status: 'pending',
    origin: null,
    messages: [
      {
        id: 'm1',
        from: 'them',
        at: now - 60000,
        body: 'Please add `POST /refunds` on branch `feat/refunds`.\n\n- reuse `PaymentService.reverse()`\n- idempotency key is required',
        files: [{ name: 'refund-spec.pdf', size: 184000, path: '/Users/me/Downloads/Knock Knock/Asha (air)/kk-11112222/refund-spec.pdf' }]
      }
    ]
  },
  {
    id: 'kk-33334444',
    peerId: 'asha',
    peerName: 'Asha (air)',
    direction: 'out',
    kind: 'question',
    title: 'Which Postgres version on staging?',
    createdAt: now - 7200000,
    updatedAt: now - 1800000,
    status: 'sent',
    remote: 'replied',
    origin: { sessionId: 's1', handle: null, title: 'Checkout refactor' },
    wasDelivered: true,
    messages: [
      { id: 'q1', from: 'me', at: now - 7200000, body: 'Which Postgres version runs on staging? Need it for the migration.' },
      { id: 'q2', from: 'them', at: now - 1800000, body: 'Staging is on **16.2**, prod on 15.6.', delivered: true }
    ]
  }
]
const handoffState: HandoffState = { threads, prefs: {}, settings: { autoReplies: true, autoFollowups: true }, agentTools: { port: 47822, error: null } }
const chat: ChatMessage[] = [
  { id: 'c1', from: 'me', text: 'morning! are you on the refunds work today?', at: now - 9000000 },
  { id: 'c2', from: 'them', text: 'yes, handing you the endpoint, spec attached', at: now - 70000 },
  { id: 'c3', from: 'them', text: 'const key = req.header("Idempotency-Key")\nif (!key) throw new BadRequest()', at: now - 65000, code: { language: 'typescript' } },
  { id: 'c4', from: 'them', text: 'pushed the migration, can you check?', at: now - 120000 + 100000 }
]
const requests = {
  'state.get': () => state,
  'handoffs.get': () => handoffState,
  'handoffs.agents': () => ({
    agents: [{ sessionId: 's1', kind: 'chat' as const, agent: 'claude', state: 'done', title: 'Checkout refactor', workspace: 'shop · main' }],
    workspaces: [{ worktreeId: 'wt1', name: 'shop · main' }]
  }),
  'chat.view': () => ({ ok: true as const }),
  'chat.get': () => chat,
  'chat.read': () => state,
  'notes.get': () => [{ id: 'n1', author: 'them' as const, authorName: 'Asha (air)', text: 'Refund API contract frozen at v2', at: now - 5000000 }],
  'history.get': () => []
}

export default defineCheck({
  fresh: {},
  named: { settings: { displayName: 'Dev (laptop)' } },
  chats: { requests }
})
