// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
export {}

declare global {
  /** Another Orca running Knock Knock on the same network. */
  interface LanPeer {
    id: string
    name: string
    host: string
    ip: string
    port: number
    lastSeen: number
    online: boolean
    /** Protocol version from its beacon. */
    v?: number
    /** Runs a Knock Knock too old to connect to (before 0.3). */
    outdated?: boolean
  }

  type LinkState = 'outgoing' | 'incoming' | 'connected'

  /** A connection (or a request for one) with a peer. */
  interface LanLink {
    peerId: string
    name: string
    state: LinkState
    since: number
    unread: number
    online: boolean
    /** Six digits both sides derive from the link key: equal codes mean nobody is in the middle. */
    code: string | null
  }

  interface ChatMessage {
    id: string
    from: 'me' | 'them'
    text: string
    at: number
  }

  type HandoffKind = 'task' | 'context' | 'question' | 'update'
  /** sent: yours, nothing waiting. pending: waiting for your decision. delivered: theirs, in one of your sessions. */
  type HandoffStatus = 'sent' | 'pending' | 'delivered' | 'declined' | 'failed' | 'closed'

  interface HandoffMessage {
    id: string
    from: 'me' | 'them'
    body: string
    at: number
    delivered?: boolean
    dismissed?: boolean
  }

  /** A handoff conversation between this person's agents and one colleague's agents. */
  interface HandoffThread {
    id: string
    peerId: string
    peerName: string
    /** out: started here. in: a colleague started it. */
    direction: 'out' | 'in'
    kind: HandoffKind
    title: string
    createdAt: number
    updatedAt: number
    status: HandoffStatus
    /** What the colleague did with a thread you started. */
    remote?: 'waiting' | 'delivered' | 'replied' | 'declined' | 'closed'
    /** The local session that started (out) or received (in) the thread; replies and follow-ups go there. */
    origin: { sessionId: string | null; handle: string | null; title: string } | null
    wasDelivered?: boolean
    error?: string
    messages: HandoffMessage[]
  }

  interface SharedNote {
    id: string
    author: 'me' | 'them'
    authorName: string
    text: string
    at: number
  }

  interface HandoffState {
    threads: HandoffThread[]
    prefs: Record<string, { allow: boolean }>
    settings: { autoReplies: boolean; autoFollowups: boolean }
    agentTools: { port: number | null; error: string | null }
  }

  interface LocalAgentRow {
    sessionId: string
    kind: 'chat' | 'terminal'
    agent: string
    state: string
    title: string
    workspace: string
  }

  type HandoffTarget = { type: 'session'; sessionId: string } | { type: 'new'; worktreeId: string; agent?: string }

  interface LanState {
    me: { id: string; name: string; ips: string[]; port: number | null; error: string | null; notice: string | null }
    peers: LanPeer[]
    links: LanLink[]
  }
}

declare module 'orca' {
  interface PluginRequests {
    'state.get': { output: LanState }
    'peer.connect': { input: { peerId: string }; output: LanState }
    'peer.connectAddress': { input: { address: string }; output: LanState }
    'link.accept': { input: { peerId: string }; output: LanState }
    'link.decline': { input: { peerId: string }; output: LanState }
    'link.disconnect': { input: { peerId: string }; output: LanState }
    'notice.dismiss': { output: LanState }
    'chat.get': { input: { peerId: string }; output: ChatMessage[] }
    'chat.send': { input: { peerId: string; text: string }; output: ChatMessage[] }
    'chat.read': { input: { peerId: string }; output: LanState }
    /** Which chat the panel has open (null when none), so the worker skips its notifications. */
    'chat.view': { input: { peerId: string | null }; output: { ok: true } }
    /** Broadcast a discovery beacon that asks every peer to answer now. */
    'peers.refresh': { output: LanState }
    'handoffs.get': { output: HandoffState }
    /** This laptop's agent sessions and workspaces, to pick where a handoff goes. */
    'handoffs.agents': { output: { agents: LocalAgentRow[]; workspaces: { worktreeId: string; name: string }[] } }
    'handoff.deliver': { input: { threadId: string; target: HandoffTarget }; output: HandoffState }
    /** Decline a new handoff, or dismiss new messages in a thread without delivering them. */
    'handoff.dismiss': { input: { threadId: string }; output: HandoffState }
    'handoff.close': { input: { threadId: string }; output: HandoffState }
    'handoff.reply': { input: { threadId: string; body: string }; output: HandoffState }
    'handoff.send': { input: { peerId: string; kind: HandoffKind; title: string; body: string }; output: HandoffState }
    'handoff.prefs': { input: { peerId: string; allow: boolean }; output: HandoffState }
    'notes.get': { input: { peerId: string }; output: SharedNote[] }
    'notes.add': { input: { peerId: string; text: string }; output: SharedNote[] }
  }
  interface PluginPanelEvents {
    /** The whole picture, posted whenever peers, links or unread counts change. */
    'state.changed': LanState
    /** A message arrived or was sent. */
    'chat.message': { peerId: string; message: ChatMessage }
    'handoffs.changed': HandoffState
    'notes.changed': { peerId: string }
  }
}
