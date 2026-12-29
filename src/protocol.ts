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
    /** Both sides run 0.4+: bodies are encrypted, not just signed. */
    encrypted: boolean
    /** Latest chat line, for the chat list. */
    last?: { text: string; at: number; from: 'me' | 'them' } | null
  }

  /** A file sent or received. `path`: where it is on this laptop (null if unknown). */
  interface FileRef {
    name: string
    size: number
    path: string | null
  }

  interface ChatMessage {
    id: string
    from: 'me' | 'them'
    text: string
    at: number
    /** A code snippet: `text` is the code. */
    code?: { language: string }
    file?: FileRef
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
    files?: FileRef[]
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
    /** Sent to several colleagues at once: the others in the group. */
    group?: { id: string; others: string[] }
    messages: HandoffMessage[]
  }

  type HistoryEventKind =
    | 'sent'
    | 'received'
    | 'delivered'
    | 'they_delivered'
    | 'declined'
    | 'they_declined'
    | 'closed'
    | 'they_closed'
    | 'replied'
    | 'reply_received'
    | 'file_sent'
    | 'file_received'

  /** One line in the history: who handed what to whom, and what happened to it. */
  interface HistoryEvent {
    id: string
    at: number
    peerId: string
    peerName: string
    event: HistoryEventKind
    title: string
    threadId?: string
    kind?: HandoffKind
    detail?: string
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
    /** With `language`, the text is sent as a code snippet. */
    'chat.send': { input: { peerId: string; text: string; language?: string }; output: ChatMessage[] }
    /** One path per line. */
    'chat.sendFile': { input: { peerId: string; path: string }; output: ChatMessage[] }
    'file.reveal': { input: { path: string }; output: { ok: true } }
    'history.get': { input: { peerId?: string | null }; output: HistoryEvent[] }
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
    /** One colleague or several; `files` is one path per line. */
    'handoff.send': { input: { peerIds: string[]; kind: HandoffKind; title: string; body: string; files?: string }; output: HandoffState }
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
    'history.changed': { at: number }
  }
}
