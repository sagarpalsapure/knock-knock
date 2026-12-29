// Knock Knock panel: who is nearby, knocks, a chat per colleague, and agent handoffs.
// All networking happens in src/worker.ts; this file only renders and calls it.
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  CodeView,
  Collapsible,
  EmptyState,
  Heading,
  IconButton,
  Input,
  plugin,
  read,
  RelativeTime,
  Row,
  Select,
  Separator,
  set,
  Spinner,
  Tab,
  Tabs,
  Stack,
  Text,
  Textarea,
  update,
  type PanelContext
} from 'orca'
import { busy, error, ErrorLine, message, run } from './shared'
import {
  ColleagueTools,
  FileLine,
  handoffs,
  HandoffsTab,
  HistoryTab,
  loadAgents,
  loadHistory,
  loadNotes,
  openThread,
  pendingCount,
  ThreadView,
  type Colleague
} from './handoffs-panel'

const lan = atom<LanState | null>(null)
/** Open chat's peer id, or null for the home list. Keyed so a hot reload keeps it. */
const openChat = atom<string | null>('openChat', null)
const messages = atom<ChatMessage[]>([])
const draft = atom('draft', '')
/** 'message' = plain message; otherwise the snippet's language. */
const snippetLang = atom('snippetLang', 'message')
const langOf = () => (read(snippetLang) === 'message' ? '' : read(snippetLang))
const filePath = atom('filePath', '')
const LANGS = ['text', 'typescript', 'javascript', 'python', 'sql', 'json', 'bash', 'go', 'java', 'kotlin', 'swift', 'rust', 'ruby', 'php', 'yaml', 'html', 'css', 'markdown', 'diff']
const address = atom('address', '')
const tab = atom('tab', 'people', { persist: 'plugin' })
async function openChatWith(peerId: string): Promise<void> {
  set(openChat, peerId)
  set(messages, [])
  await plugin.request('chat.view', { peerId })
  set(messages, await plugin.request('chat.get', { peerId }))
  set(lan, await plugin.request('chat.read', { peerId }))
  void loadNotes(peerId).catch(() => {})
}

async function closeChat(): Promise<void> {
  set(openChat, null)
  set(error, null)
  await plugin.request('chat.view', { peerId: null })
}

async function send(): Promise<void> {
  const peerId = read(openChat)
  const text = read(draft).trim()
  if (!peerId || !text) return
  const language = langOf()
  await run('send', async () => {
    set(messages, await plugin.request('chat.send', { peerId, text: read(draft), ...(language ? { language } : {}) }))
    set(draft, '')
  })
}

async function sendFile(): Promise<void> {
  const peerId = read(openChat)
  const path = read(filePath).trim()
  if (!peerId || !path) return
  await run('file', async () => {
    set(messages, await plugin.request('chat.sendFile', { peerId, path }, { timeoutMs: 120000 }))
    set(filePath, '')
  })
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('state.changed', (s) => set(lan, s)),
    plugin.on('handoffs.changed', (h) => {
      const before = pendingCount(read(handoffs))
      set(handoffs, h)
      if (pendingCount(h) > before) void loadAgents()
    }),
    plugin.on('history.changed', () => {
      if (read(tab) === 'history') void loadHistory().catch(() => {})
    }),
    plugin.on('notes.changed', ({ peerId }) => {
      if (read(openChat) === peerId) void loadNotes(peerId).catch(() => {})
    }),
    plugin.on('chat.message', ({ peerId, message: m }) => {
      if (read(openChat) !== peerId) return
      update(messages, (list) => (list.some((x) => x.id === m.id) ? list : [...list, m]))
      if (m.from === 'them') void plugin.request('chat.read', { peerId })
    })
  )
  void plugin
    .request('handoffs.get')
    .then((h) => {
      set(handoffs, h)
      if (pendingCount(h) || read(tab) === 'handoffs') void loadAgents()
    })
    .catch(() => {})
  void plugin
    .request('state.get')
    .then((s) => set(lan, s))
    .catch((e) => set(error, message(e)))
  if (read(tab) === 'history') void loadHistory().catch(() => {})
  const peerId = read(openChat)
  if (peerId) void openChatWith(peerId).catch((e) => set(error, message(e)))
  ctx.signal.addEventListener('abort', () => {
    void plugin.request('chat.view', { peerId: null }).catch(() => {})
  })
}

function stateBadge(link: LanLink | undefined, online: boolean, outdated = false) {
  if (link?.state === 'connected') return <Badge tone="success">Connected</Badge>
  if (link?.state === 'outgoing') return <Badge tone="warning">Knocked</Badge>
  if (link?.state === 'incoming') return <Badge tone="accent">Knocking</Badge>
  if (outdated) return <Badge tone="warning">Needs update</Badge>
  return online ? <Badge tone="neutral">Online</Badge> : <Badge tone="neutral">Offline</Badge>
}

function PeerRow({ peer, link }: { peer: LanPeer; link: LanLink | undefined }) {
  const b = read(busy)
  const working = b === `connect:${peer.id}`
  return (
    <Box border radius="md" padding="sm">
      <Stack gap="xs">
        <Row justify="between" align="center">
          <Text weight="semibold" truncate>
            {peer.name}
          </Text>
          {stateBadge(link, peer.online, peer.outdated)}
        </Row>
        <Text muted size="xs" truncate>
          {peer.host ? `${peer.host} · ` : ''}
          {peer.ip}:{peer.port}
        </Text>
        {link?.code ? <CodeLine code={link.code} state={link.state} /> : null}
        {link?.state === 'connected' && !link.encrypted ? (
          <Text muted size="xs">
            Messages are signed but not encrypted until {peer.name} updates to Knock Knock 0.4.
          </Text>
        ) : null}
        {peer.outdated && !link ? (
          <Text muted size="xs">
            They need Knock Knock 0.3 or later before you can connect.
          </Text>
        ) : null}
        <Row gap="xs">
          {link?.state === 'connected' ? (
            <Button size="sm" icon="next" onPress={() => run('open', () => openChatWith(peer.id))}>
              {link.unread ? `Chat (${link.unread} new)` : 'Chat'}
            </Button>
          ) : link?.state === 'incoming' ? (
            <>
              <Button size="sm" tone="success" icon="check" onPress={() => run(`accept:${peer.id}`, async () => set(lan, await plugin.request('link.accept', { peerId: peer.id })))}>
                Accept
              </Button>
              <Button size="sm" variant="outline" onPress={() => run(`decline:${peer.id}`, async () => set(lan, await plugin.request('link.decline', { peerId: peer.id })))}>
                Decline
              </Button>
            </>
          ) : link?.state === 'outgoing' ? (
            <Button size="sm" variant="outline" onPress={() => run(`cancel:${peer.id}`, async () => set(lan, await plugin.request('link.disconnect', { peerId: peer.id })))}>
              Cancel knock
            </Button>
          ) : (
            <Button
              size="sm"
              tone="accent"
              icon="link"
              disabled={!peer.online || working || peer.outdated}
              onPress={() => run(`connect:${peer.id}`, async () => set(lan, await plugin.request('peer.connect', { peerId: peer.id })))}
            >
              {working ? 'Knocking…' : 'Knock'}
            </Button>
          )}
        </Row>
      </Stack>
    </Box>
  )
}

/** Both screens show the same code only if nobody sits between the two laptops. */
function SecurityBadge({ link }: { link: LanLink }) {
  if (link.state !== 'connected') return null
  return link.encrypted ? (
    <Badge tone="success">🔒 Encrypted</Badge>
  ) : (
    <Badge tone="warning">Signed, not encrypted</Badge>
  )
}

function CodeLine({ code, state }: { code: string; state: LinkState }) {
  return (
    <Text muted size="xs">
      {state === 'incoming' ? 'Before accepting, check' : 'Check'} code <Text weight="semibold">{code}</Text> matches on their
      screen
    </Text>
  )
}

function Home({ s }: { s: LanState }) {
  const linkById = new Map(s.links.map((l) => [l.peerId, l]))
  const online = s.peers.filter((p) => p.online)
  const incoming = s.links.filter((l) => l.state === 'incoming')
  // Linked peers that dropped off the network still show, so you can see or end the link.
  const offlineLinked = s.links.filter((l) => !s.peers.some((p) => p.id === l.peerId))
  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Heading level={2}>Nearby Orca</Heading>
        <Row gap="xs" align="center">
          <Badge tone={online.length ? 'success' : 'neutral'}>{online.length} online</Badge>
          <IconButton
            icon="refresh"
            label="Search again"
            size="sm"
            variant="ghost"
            disabled={read(busy) === 'refresh'}
            onPress={() => run('refresh', async () => set(lan, await plugin.request('peers.refresh')))}
          />
        </Row>
      </Row>
      <Text muted size="xs">
        You appear as <Text weight="medium">{s.me.name}</Text>
        {s.me.ips.length ? ` · ${s.me.ips.join(', ')}:${s.me.port ?? '-'}` : ' · no network'}
      </Text>
      {s.me.error ? (
        <Callout tone="warning" icon="warning" title="Network problem">
          <Text size="sm">{s.me.error}</Text>
        </Callout>
      ) : null}
      <ErrorLine />
      {s.me.notice ? (
        <Callout tone="warning" icon="warning" title="Knock again">
          <Stack gap="xs">
            <Text size="sm">{s.me.notice}</Text>
            <Row>
              <Button size="xs" variant="ghost" onPress={() => run('notice', async () => set(lan, await plugin.request('notice.dismiss')))}>
                Got it
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}

      {incoming.length ? (
        <Callout tone="accent" icon="bell" title={incoming.length === 1 ? 'Someone is knocking' : `${incoming.length} people are knocking`}>
          <Stack gap="xs">
            {incoming.map((l) => (
              <Row key={l.peerId} justify="between" align="center">
                <Text size="sm" truncate>
                  {l.name}
                  {l.code ? ` · code ${l.code}` : ''}
                </Text>
                <Row gap="xs">
                  <Button size="xs" tone="success" onPress={() => run(`accept:${l.peerId}`, async () => set(lan, await plugin.request('link.accept', { peerId: l.peerId })))}>
                    Accept
                  </Button>
                  <Button size="xs" variant="ghost" onPress={() => run(`decline:${l.peerId}`, async () => set(lan, await plugin.request('link.decline', { peerId: l.peerId })))}>
                    Decline
                  </Button>
                </Row>
              </Row>
            ))}
          </Stack>
        </Callout>
      ) : null}

      {s.peers.length ? (
        <Stack gap="sm">
          {s.peers.map((p) => (
            <PeerRow key={p.id} peer={p} link={linkById.get(p.id)} />
          ))}
        </Stack>
      ) : (
        <EmptyState icon="search" title="Looking for other Orca…" description="Laptops on the same Wi-Fi with Knock Knock installed show up here within a few seconds.">
          <Spinner label="Searching" labelHidden />
        </EmptyState>
      )}

      {offlineLinked.length ? (
        <Stack gap="xs">
          <Text muted size="xs" weight="medium">
            Offline connections
          </Text>
          {offlineLinked.map((l) => (
            <Row key={l.peerId} justify="between" align="center">
              <Text size="sm" muted truncate>
                {l.name}
              </Text>
              <Row gap="xs">
                <Button size="xs" variant="ghost" onPress={() => run('open', () => openChatWith(l.peerId))}>
                  History
                </Button>
                <Button size="xs" variant="ghost" tone="danger" onPress={() => run(`drop:${l.peerId}`, async () => set(lan, await plugin.request('link.disconnect', { peerId: l.peerId })))}>
                  Remove
                </Button>
              </Row>
            </Row>
          ))}
        </Stack>
      ) : null}

      <Separator />
      <Collapsible title="Not showing up?" description="Connect by IP address instead">
        <Stack gap="sm">
          <Row gap="xs" align="end">
            <Box grow>
              <Input
                label="Their address"
                placeholder="192.168.1.20 or 192.168.1.20:47820"
                value={read(address)}
                onChange={(v) => set(address, v)}
                onSubmit={() => run('address', async () => set(lan, await plugin.request('peer.connectAddress', { address: read(address) })))}
              />
            </Box>
            <Button
              size="sm"
              disabled={!read(address).trim() || read(busy) === 'address'}
              onPress={() => run('address', async () => set(lan, await plugin.request('peer.connectAddress', { address: read(address) })))}
            >
              Connect
            </Button>
          </Row>
          <Text muted size="xs">
            Both laptops need Knock Knock enabled. Guest and office Wi-Fi often block devices from seeing each other
            (client isolation); a phone hotspot or Tailscale works around it. macOS may ask once to allow incoming
            connections for Orca: choose Allow.
          </Text>
        </Stack>
      </Collapsible>
    </Stack>
  )
}

function Chat({ s, peerId }: { s: LanState; peerId: string }) {
  const link = s.links.find((l) => l.peerId === peerId)
  const peer = s.peers.find((p) => p.id === peerId)
  const name = peer?.name ?? link?.name ?? 'Orca'
  const list = read(messages)
  const connected = link?.state === 'connected'
  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Row gap="xs" align="center">
          <IconButton icon="collapse" label="Back" size="sm" variant="ghost" onPress={() => run('back', closeChat)} />
          <Heading level={3}>{name}</Heading>
        </Row>
        {stateBadge(link, !!peer?.online)}
      </Row>
      <Row gap="xs" align="center">
        {link ? <SecurityBadge link={link} /> : null}
        {link?.code ? <CodeLine code={link.code} state={link.state} /> : null}
      </Row>
      <ErrorLine />
      <Box border radius="md" padding="sm" maxHeight={360} scroll="y" background="muted">
        {list.length ? (
          <Stack gap="sm">
            {list.map((m) => (
              <Box key={m.id} direction="column" align={m.from === 'me' ? 'end' : 'start'}>
                {m.code ? (
                  <Box maxWidth="100%">
                    <CodeView code={m.text} language={m.code.language} label={m.code.language} maxHeight="md" lineNumbers />
                  </Box>
                ) : m.file ? (
                  <Box padding="sm" radius="md" background={m.from === 'me' ? 'accent' : 'card'} maxWidth="85%">
                    <FileLine f={m.file} />
                  </Box>
                ) : (
                  <Box padding="sm" radius="md" background={m.from === 'me' ? 'accent' : 'card'} maxWidth="85%">
                    <Text size="sm">{m.text}</Text>
                  </Box>
                )}
                <Text muted size="xs">
                  {m.from === 'me' ? 'You' : name} · <RelativeTime at={m.at} muted />
                </Text>
              </Box>
            ))}
          </Stack>
        ) : (
          <Text muted size="sm">
            No messages yet. Say hi.
          </Text>
        )}
      </Box>
      {connected ? (
        <Stack gap="xs">
          <Select
            label="Send as"
            labelHidden
            options={[{ value: 'message', label: 'Message' }, ...LANGS.map((l) => ({ value: l, label: `Code snippet · ${l}` }))]}
            value={read(snippetLang)}
            onChange={(v) => set(snippetLang, v)}
          />
          <Textarea
            label="Message"
            labelHidden
            rows={langOf() ? 8 : 3}
            placeholder={langOf() ? 'Paste code, then press Send' : `Message ${name} (Enter to send)`}
            value={read(draft)}
            onChange={(v) => set(draft, v)}
            onSubmit={langOf() ? undefined : () => void send()}
          />
          <Row justify="between" align="center">
            <Button size="xs" variant="ghost" tone="danger" onPress={() => run('drop', async () => { set(lan, await plugin.request('link.disconnect', { peerId })); await closeChat() })}>
              Disconnect
            </Button>
            <Button size="sm" icon="next" disabled={!read(draft).trim() || read(busy) === 'send'} onPress={() => void send()}>
              Send
            </Button>
          </Row>
        </Stack>
      ) : (
        <Text muted size="sm">
          Not connected. Go back and press Knock to talk again.
        </Text>
      )}
      {connected ? (
        <Collapsible title="Send a file" description={link?.encrypted ? 'Up to 8 MB, encrypted on the way' : `${name} needs Knock Knock 0.4 for files`}>
          <Row gap="xs" align="end">
            <Box grow>
              <Input
                label="File path"
                placeholder="~/Desktop/report.pdf"
                value={read(filePath)}
                onChange={(v) => set(filePath, v)}
                onSubmit={() => void sendFile()}
              />
            </Box>
            <Button size="sm" icon="upload" disabled={!link?.encrypted || !read(filePath).trim() || read(busy) === 'file'} onPress={() => void sendFile()}>
              {read(busy) === 'file' ? 'Sending…' : 'Send'}
            </Button>
          </Row>
          <Text muted size="xs">
            Tip: in Finder, select the file and press ⌥⌘C to copy its path. It lands in their Downloads › Knock Knock folder.
          </Text>
        </Collapsible>
      ) : null}
      {connected ? <ColleagueTools peerId={peerId} name={name} encrypted={!!link?.encrypted} /> : null}
    </Stack>
  )
}

export default function Panel() {
  const s = read(lan)
  if (!s) return <Spinner label="Starting Knock Knock" />
  const threadId = read(openThread)
  if (threadId) return <ThreadView threadId={threadId} />
  const peerId = read(openChat)
  if (peerId) return <Chat s={s} peerId={peerId} />
  const waiting = pendingCount(read(handoffs))
  const colleagues: Colleague[] = s.links
    .filter((l) => l.state === 'connected')
    .map((l) => ({ peerId: l.peerId, name: l.name, online: l.online, encrypted: l.encrypted }))
  return (
    <Tabs
      label="Knock Knock"
      value={read(tab)}
      onChange={(v) => {
        set(tab, v)
        if (v === 'handoffs') void loadAgents()
        if (v === 'history') void loadHistory().catch(() => {})
      }}
    >
      <Tab value="people" label="People" icon="link">
        <Home s={s} />
      </Tab>
      <Tab value="handoffs" label={waiting ? `Handoffs (${waiting})` : 'Handoffs'} icon="agent">
        <HandoffsTab colleagues={colleagues} />
      </Tab>
      <Tab value="history" label="History" icon="calendar">
        <HistoryTab colleagues={colleagues} />
      </Tab>
    </Tabs>
  )
}
