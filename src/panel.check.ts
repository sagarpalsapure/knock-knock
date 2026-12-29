// `orca plugin check` renders the panel once per scenario. `fresh`/`named` use the real worker on a
// fresh host; `chats` answers with sample data, for screenshots of the layout.
import { defineCheck } from 'orca/testing'

const extra = { status: { text: '', focus: false, until: null, shareAgents: false, shareEdits: false }, collisions: [], digest: null, rooms: [] }
const now = Date.now()
const me = { id: 'me', name: 'Sam (MBP)', ips: ['10.0.0.12'], port: 47820, error: null, notice: null }
const asha: LanLink = {
  peerId: 'asha',
  name: 'Asha (air)',
  state: 'connected',
  since: now - 86400000,
  unread: 1,
  online: true,
  code: '405 006',
  encrypted: true, pv: 4, queued: 0,
  last: { text: 'pushed the migration, can you check?', at: now - 120000, from: 'them' },
  presence: {
    text: 'On the refunds release',
    focus: false,
    at: now,
    agents: [
      { title: 'Refund endpoint', state: 'working', repo: 'shop' },
      { title: 'Flaky checkout test', state: 'done', repo: 'shop' }
    ]
  }
}
const ravi: LanLink = {
  peerId: 'ravi',
  name: 'Ravi (mini)',
  state: 'connected',
  since: now - 3600000,
  unread: 0,
  online: false,
  code: '118 942',
  encrypted: false, pv: 4, queued: 0,
  last: { text: 'thanks!', at: now - 3600000, from: 'me' },
  presence: { text: 'Design review', focus: true, until: now + 2700000, at: now }
}
const peers: LanPeer[] = [
  { id: 'asha', name: 'Asha (air)', host: 'air', ip: '10.0.0.21', port: 47820, lastSeen: now, online: true },
  { id: 'neha', name: 'Neha (pro)', host: 'pro', ip: '10.0.0.30', port: 47820, lastSeen: now, online: true, v: 3 }
]
const state: LanState = {
  ...extra,
  me,
  peers,
  links: [asha, ravi],
  digest: {
    at: now,
    lines: ['1 handoff waiting for you: "Add the refund endpoint" from Asha (air)', 'In progress for you: "Migrate refunds table" (Ravi (mini))', 'Last 24 hours: 3 handoffs sent, 2 received, 1 file shared']
  },
  collisions: [{ peerId: 'asha', name: 'Asha (air)', repo: 'shop', files: ['src/payments/refund.ts'] }],
  rooms: [
    {
      id: 'r-0000aaaa',
      name: 'Payments squad',
      hub: 'me',
      hubName: 'Sam (MBP)',
      members: [
        { peerId: 'asha', name: 'Asha (air)' },
        { peerId: 'ravi', name: 'Ravi (mini)' }
      ],
      messages: [{ id: 'rm1', author: 'Ravi (mini)', mine: false, text: 'standup moved to 11', at: now - 900000 }],
      unread: 1,
      createdAt: now - 86400000
    }
  ]
}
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
        diff: {
          text: 'diff --git a/src/payments/refund.ts b/src/payments/refund.ts\n--- a/src/payments/refund.ts\n+++ b/src/payments/refund.ts\n@@ -12,6 +12,9 @@ export async function refund(req: Request) {\n   const order = await orders.get(req.body.orderId)\n+  const key = req.header(\'Idempotency-Key\')\n+  if (!key) throw new BadRequest(\'Idempotency-Key is required\')\n+  if (await cache.get(`refund:${key}`)) return cache.get(`refund:${key}`)\n   return PaymentService.reverse(order)\n }\n',
          repo: 'shop',
          branch: 'feat/refunds',
          key: 'k'
        },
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
    ],
    reactions: { '🙏': ['me'] }
  },
  {
    id: 'kk-55556666',
    peerId: 'ravi',
    peerName: 'Ravi (mini)',
    direction: 'out',
    kind: 'task',
    title: 'Migrate refunds table',
    createdAt: now - 9000000,
    updatedAt: now - 600000,
    status: 'sent',
    remote: 'delivered',
    origin: null,
    progress: 'doing',
    progressNote: 'backfill running',
    messages: [{ id: 'r1', from: 'me', at: now - 9000000, body: 'Add `refund_reason` and backfill.' }]
  }
]
const handoffState: HandoffState = { threads, prefs: {}, settings: { autoReplies: true, autoFollowups: true }, agentTools: { port: 47822, error: null } }
const chat: ChatMessage[] = [
  { id: 'c1', from: 'me', text: 'morning! are you on the refunds work today?', at: now - 9000000, status: 'read', reactions: { '👍': ['them'] } },
  { id: 'c2', from: 'them', text: 'yes, handing you the endpoint, spec attached', at: now - 70000, replyTo: { id: 'c1', text: 'morning! are you on the refunds work today?', from: 'me' } },
  { id: 'c3', from: 'them', text: 'const key = req.header("Idempotency-Key")\nif (!key) throw new BadRequest()', at: now - 65000, code: { language: 'typescript' } },
  { id: 'c4', from: 'them', text: 'pushed the migration, can you check?', at: now - 120000 + 100000 }
]
const ev = (i: number, peer: string, event: HistoryEventKind, title: string, detail?: string, kind: HandoffKind = 'task'): HistoryEvent => ({
  id: `h${i}`,
  at: now - i * 1400000,
  peerId: peer === 'Asha (air)' ? 'asha' : 'ravi',
  peerName: peer,
  event,
  title,
  kind,
  ...(detail ? { detail } : {})
})
const history: HistoryEvent[] = [
  ev(1, 'Asha (air)', 'received', 'Add the refund endpoint', '1 file'),
  ev(2, 'Ravi (mini)', 'they_progress', 'Migrate refunds table', 'In progress: backfill running'),
  ev(3, 'Asha (air)', 'reply_received', 'Which Postgres version on staging?', undefined, 'question'),
  ev(4, 'Ravi (mini)', 'they_delivered', 'Migrate refunds table'),
  ev(5, 'Asha (air)', 'diff_applied', 'Fix checkout rounding', 'Applied cleanly in shop (main)'),
  ev(6, 'Ravi (mini)', 'sent', 'Migrate refunds table'),
  ev(7, 'Asha (air)', 'file_received', 'refund-spec.pdf', '179.7 KB'),
  ev(8, 'Asha (air)', 'sent', 'Which Postgres version on staging?', undefined, 'question')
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
  'history.get': () => history,
  'templates.get': () => [],
  'room.get': () => ({
    ...state.rooms[0],
    messages: [
      { id: 'r1', author: 'Asha (air)', mine: false, text: 'refund endpoint is up on feat/refunds', at: now - 3000000 },
      { id: 'r2', author: 'Sam (MBP)', mine: true, text: 'nice, reviewing after lunch', at: now - 2700000 },
      { id: 'r3', author: 'Ravi (mini)', mine: false, text: 'backfill is at 60%, should finish by 4', at: now - 1500000 },
      { id: 'rm1', author: 'Ravi (mini)', mine: false, text: 'standup moved to 11', at: now - 900000 }
    ]
  }),
  'room.view': () => ({ ok: true as const }),
  'room.read': () => state
}

export default defineCheck({
  fresh: {},
  named: { settings: { displayName: 'Dev (laptop)' } },
  chats: { requests, persisted: { plugin: { tab: 'chats', openChat: null, openRoom: null } } },
  conversation: { requests, persisted: { plugin: { tab: 'chats', openChat: 'asha', openRoom: null } } },
  board: { requests, persisted: { plugin: { tab: 'board', openChat: null, openRoom: null } } },
  history: { requests, persisted: { plugin: { tab: 'history', openChat: null, openRoom: null } } },
  room: { requests, persisted: { plugin: { tab: 'chats', openChat: null, openRoom: 'r-0000aaaa' } } }
})
