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
  }

  interface ChatMessage {
    id: string
    from: 'me' | 'them'
    text: string
    at: number
  }

  interface LanState {
    me: { id: string; name: string; ips: string[]; port: number | null; error: string | null }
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
    'chat.get': { input: { peerId: string }; output: ChatMessage[] }
    'chat.send': { input: { peerId: string; text: string }; output: ChatMessage[] }
    'chat.read': { input: { peerId: string }; output: LanState }
    /** Which chat the panel has open (null when none), so the worker skips its notifications. */
    'chat.view': { input: { peerId: string | null }; output: { ok: true } }
    /** Broadcast a discovery beacon that asks every peer to answer now. */
    'peers.refresh': { output: LanState }
  }
  interface PluginPanelEvents {
    /** The whole picture, posted whenever peers, links or unread counts change. */
    'state.changed': LanState
    /** A message arrived or was sent. */
    'chat.message': { peerId: string; message: ChatMessage }
  }
}
