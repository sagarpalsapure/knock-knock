// Knock Knock panel. Home is a chat list (colleagues you're connected to, then people nearby to
// knock on). Opening a colleague shows ONE conversation: messages, code, files and handoffs in a
// single timeline, with a composer for each. All networking happens in src/worker.ts.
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
  Stack,
  Tab,
  Tabs,
  Text,
  Textarea,
  update,
  type PanelContext
} from 'orca'
import { busy, error, ErrorLine, message, run } from './shared'
import {
  FileLine,
  GroupHandoff,
  HandoffForm,
  handoffs,
  HistoryTab,
  loadAgents,
  loadHistory,
  loadNotes,
  openThread,
  pendingCount,
  PeerSettings,
  ThreadCard,
  ThreadView,
  type Colleague
} from './handoffs-panel'

const lan = atom<LanState | null>(null)
/** Open conversation's peer id, or null for the home list. Keyed so a hot reload keeps it. */
const openChat = atom<string | null>('openChat', null)
const messages = atom<ChatMessage[]>([])
const draft = atom('draft', '')
/** What the composer sends: a message, a code snippet, or a handoff to their agent. */
const mode = atom<'message' | 'code' | 'handoff'>('composeMode', 'message')
const codeLang = atom('codeLang', 'typescript')
const attachOpen = atom('attachOpen', false)
const filePath = atom('filePath', '')
const LANGS = ['typescript', 'javascript', 'python', 'sql', 'json', 'bash', 'go', 'java', 'kotlin', 'swift', 'rust', 'ruby', 'php', 'yaml', 'html', 'css', 'markdown', 'diff', 'text']
const address = atom('address', '')
const tab = atom('tab', 'chats', { persist: 'plugin' })

async function openChatWith(peerId: string): Promise<void> {
  set(openChat, peerId)
  set(messages, [])
  await plugin.request('chat.view', { peerId })
  set(messages, await plugin.request('chat.get', { peerId }))
  set(lan, await plugin.request('chat.read', { peerId }))
  void loadNotes(peerId).catch(() => {})
  if (pendingCount(read(handoffs), peerId)) void loadAgents()
}

async function closeChat(): Promise<void> {
  set(openChat, null)
  set(error, null)
  await plugin.request('chat.view', { peerId: null })
}

async function send(): Promise<void> {
  const peerId = read(openChat)
  if (!peerId || !read(draft).trim()) return
  const language = read(mode) === 'code' ? read(codeLang) : ''
  await run('send', async () => {
    set(messages, await plugin.request('chat.send', { peerId, text: read(draft), ...(language ? { language } : {}) }))
    set(draft, '')
  })
}

async function sendFile(): Promise<void> {
  const peerId = read(openChat)
  if (!peerId || !read(filePath).trim()) return
  await run('file', async () => {
    set(messages, await plugin.request('chat.sendFile', { peerId, path: read(filePath) }, { timeoutMs: 120000 }))
    set(filePath, '')
    set(attachOpen, false)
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
      if (pendingCount(h)) void loadAgents()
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

const acceptKnock = (peerId: string) => run(`accept:${peerId}`, async () => set(lan, await plugin.request('link.accept', { peerId })))
const dropLink = (peerId: string) => run(`drop:${peerId}`, async () => set(lan, await plugin.request('link.disconnect', { peerId })))

/** Both screens show the same code only if nobody sits between the two laptops. */
function PairingCode({ code, state }: { code: string; state: LinkState }) {
  return (
    <Text muted size="xs">
      {state === 'incoming' ? 'Before accepting, check' : 'Check'} code <Text weight="semibold">{code}</Text> matches on their screen
    </Text>
  )
}

const AVATAR_TONES = ['accent', 'success', 'warning', 'neutral'] as const
/** Initials on a colour picked from the name, so each colleague is easy to spot. */
function Avatar({ name, size = 36 }: { name: string; size?: number }) {
  const clean = name.replace(/\(.*?\)/g, '').trim() || name
  const initials = clean.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase()
  let h = 0
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return (
    <Box width={size} height={size} radius="full" background={AVATAR_TONES[h % AVATAR_TONES.length]} align="center" justify="center" shrink={false}>
      <Text weight="semibold" size={size > 30 ? 'sm' : 'xs'}>
        {initials}
      </Text>
    </Box>
  )
}

// ---- home: chat list + nearby -----------------------------------------------------------------

function ChatRow({ l }: { l: LanLink }) {
  const waiting = pendingCount(read(handoffs), l.peerId)
  return (
    <Box border={waiting || l.unread ? 'accent' : true} radius="md" padding="sm">
      <Stack gap="xs">
        <Row justify="between" align="center" gap="xs">
          <Row gap="sm" align="center">
            <Avatar name={l.name} />
            <Stack gap="none">
              <Text weight="semibold" truncate>
                {l.name}
              </Text>
              <Text size="xs" tone={l.online ? 'success' : undefined} muted={!l.online}>
                {l.online ? '● online' : '○ offline'}
              </Text>
            </Stack>
          </Row>
          {l.last ? <RelativeTime at={l.last.at} muted /> : null}
        </Row>
        <Text muted size="sm" truncate>
          {l.last ? `${l.last.from === 'me' ? 'You: ' : ''}${l.last.text}` : l.encrypted ? '🔒 Connected. Say hi.' : 'Connected. Say hi.'}
        </Text>
        <Row justify="between" align="center">
          <Row gap="xs">
            {waiting ? <Badge tone="accent">{waiting === 1 ? '1 handoff for you' : `${waiting} handoffs for you`}</Badge> : null}
            {l.unread ? <Badge tone="accent">{`${l.unread} new`}</Badge> : null}
            {!l.encrypted ? <Badge tone="warning">Not encrypted</Badge> : null}
          </Row>
          <Button size="sm" icon="next" onPress={() => run('open', () => openChatWith(l.peerId))}>
            Open chat
          </Button>
        </Row>
      </Stack>
    </Box>
  )
}

function NearbyRow({ peer, link }: { peer: LanPeer; link: LanLink | undefined }) {
  const working = read(busy) === `connect:${peer.id}`
  return (
    <Box border radius="md" padding="sm">
      <Stack gap="xs">
        <Row justify="between" align="center">
          <Row gap="sm" align="center">
            <Avatar name={peer.name} size={28} />
            <Text weight="semibold" truncate>
              {peer.name}
            </Text>
          </Row>
          {link?.state === 'outgoing' ? (
            <Badge tone="warning">Knocked</Badge>
          ) : peer.outdated ? (
            <Badge tone="warning">Needs update</Badge>
          ) : (
            <Badge tone="neutral">Online</Badge>
          )}
        </Row>
        <Text muted size="xs" truncate>
          {peer.host ? `${peer.host} · ` : ''}
          {peer.ip}:{peer.port}
        </Text>
        {link?.code ? <PairingCode code={link.code} state={link.state} /> : null}
        {peer.outdated && !link ? (
          <Text muted size="xs">
            They need Knock Knock 0.3 or later before you can connect.
          </Text>
        ) : null}
        <Row gap="xs">
          {link?.state === 'outgoing' ? (
            <Button size="sm" variant="outline" onPress={() => dropLink(peer.id)}>
              Cancel knock
            </Button>
          ) : (
            <Button
              size="sm"
              tone="accent"
              disabled={!peer.online || working || peer.outdated}
              onPress={() => run(`connect:${peer.id}`, async () => set(lan, await plugin.request('peer.connect', { peerId: peer.id })))}
            >
              {working ? '✊ Knocking…' : '✊ Knock'}
            </Button>
          )}
        </Row>
      </Stack>
    </Box>
  )
}

function Home({ s, colleagues }: { s: LanState; colleagues: Colleague[] }) {
  const connected = s.links.filter((l) => l.state === 'connected')
  const incoming = s.links.filter((l) => l.state === 'incoming')
  const h = read(handoffs)
  // Most recent activity first: a waiting handoff, then the latest message.
  const lastActivity = (l: LanLink) =>
    Math.max(l.last?.at ?? 0, l.since, ...(h?.threads.filter((t) => t.peerId === l.peerId).map((t) => t.updatedAt) ?? []))
  const chats = [...connected].sort((a, b) => pendingCount(h, b.peerId) - pendingCount(h, a.peerId) || lastActivity(b) - lastActivity(a))
  const nearby = s.peers.filter((p) => p.online && !s.links.some((l) => l.peerId === p.id && l.state !== 'outgoing'))
  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Text muted size="xs">
          You are <Text weight="medium">{s.me.name}</Text>
          {s.me.ips.length ? ` · ${s.me.ips.join(', ')}:${s.me.port ?? '-'}` : ' · no network'}
        </Text>
        <IconButton
          icon="refresh"
          label="Search again"
          size="sm"
          variant="ghost"
          disabled={read(busy) === 'refresh'}
          onPress={() => run('refresh', async () => set(lan, await plugin.request('peers.refresh')))}
        />
      </Row>
      {s.me.error ? (
        <Callout tone="warning" icon="warning" title="Network problem">
          <Text size="sm">{s.me.error}</Text>
        </Callout>
      ) : null}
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
      <ErrorLine />

      {incoming.map((l) => (
        <Callout key={l.peerId} tone="accent" icon="bell" title={`${l.name} is knocking`}>
          <Stack gap="xs">
            {l.code ? <PairingCode code={l.code} state={l.state} /> : null}
            <Row gap="xs">
              <Button size="sm" tone="success" onPress={() => acceptKnock(l.peerId)}>
                🚪 Let them in
              </Button>
              <Button size="sm" variant="ghost" onPress={() => dropLink(l.peerId)}>
                Decline
              </Button>
            </Row>
          </Stack>
        </Callout>
      ))}

      <Stack gap="sm">
        <Heading level={2}>Chats</Heading>
        {chats.length ? (
          chats.map((l) => <ChatRow key={l.peerId} l={l} />)
        ) : (
          <Text muted size="sm">
            No one yet. Knock on someone below; once they let you in, your chat with them shows here.
          </Text>
        )}
        {colleagues.length > 1 ? <GroupHandoff colleagues={colleagues} /> : null}
      </Stack>

      <Stack gap="sm">
        <Row justify="between" align="center">
          <Heading level={3}>Nearby</Heading>
          <Badge tone={nearby.length ? 'success' : 'neutral'}>{`${nearby.length} to knock on`}</Badge>
        </Row>
        {nearby.length ? (
          nearby.map((p) => <NearbyRow key={p.id} peer={p} link={s.links.find((l) => l.peerId === p.id)} />)
        ) : (
          <EmptyState icon="search" title="Looking for other Orca…" description="Laptops on the same Wi-Fi with Knock Knock show up here within a few seconds.">
            <Spinner label="Searching" labelHidden />
          </EmptyState>
        )}
      </Stack>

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
            Both laptops need Knock Knock enabled. Guest and office Wi-Fi often block devices from seeing each other (client
            isolation); a phone hotspot or Tailscale works around it. macOS may ask once to allow incoming connections for Orca:
            choose Allow.
          </Text>
        </Stack>
      </Collapsible>
    </Stack>
  )
}

// ---- one conversation -------------------------------------------------------------------------

type Item = { at: number; key: string; msg?: ChatMessage; thread?: HandoffThread }

function Bubble({ m, name }: { m: ChatMessage; name: string }) {
  const mine = m.from === 'me'
  return (
    <Box direction="column" align={mine ? 'end' : 'start'}>
      {m.code ? (
        <Box maxWidth="100%">
          <CodeView code={m.text} language={m.code.language} label={m.code.language} maxHeight="md" lineNumbers />
        </Box>
      ) : (
        <Box padding="sm" radius="md" background={mine ? 'accent' : 'card'} maxWidth="85%">
          {m.file ? <FileLine f={m.file} /> : <Text size="sm">{m.text}</Text>}
        </Box>
      )}
      <Text muted size="xs">
        {mine ? 'You' : name} · <RelativeTime at={m.at} muted />
      </Text>
    </Box>
  )
}

function Composer({ peerId, name, link }: { peerId: string; name: string; link: LanLink }) {
  const m = read(mode)
  return (
    <Stack gap="xs">
      <Row gap="xs" align="center">
        <Button size="xs" variant={m === 'message' ? 'solid' : 'ghost'} onPress={() => set(mode, 'message')}>
          💬 Message
        </Button>
        <Button size="xs" variant={m === 'code' ? 'solid' : 'ghost'} icon="code" onPress={() => set(mode, 'code')}>
          Code
        </Button>
        <Button size="xs" variant={m === 'handoff' ? 'solid' : 'ghost'} icon="agent" onPress={() => set(mode, 'handoff')}>
          Handoff to their agent
        </Button>
        <Box grow />
        <IconButton
          icon="upload"
          label={link.encrypted ? 'Send a file' : `${name} needs Knock Knock 0.4 for files`}
          size="sm"
          variant={read(attachOpen) ? 'solid' : 'ghost'}
          disabled={!link.encrypted}
          onPress={() => set(attachOpen, !read(attachOpen))}
        />
      </Row>
      {read(attachOpen) ? (
        <Stack gap="xs">
          <Row gap="xs" align="end">
            <Box grow>
              <Input
                label="File to send"
                placeholder="~/Desktop/report.pdf"
                value={read(filePath)}
                onChange={(v) => set(filePath, v)}
                onSubmit={() => void sendFile()}
              />
            </Box>
            <Button size="sm" icon="upload" disabled={!read(filePath).trim() || read(busy) === 'file'} onPress={() => void sendFile()}>
              {read(busy) === 'file' ? 'Sending…' : 'Send file'}
            </Button>
          </Row>
          <Text muted size="xs">
            In Finder, select the file and press ⌥⌘C to copy its path. Up to 8 MB; it lands in their Downloads › Knock Knock.
          </Text>
        </Stack>
      ) : null}
      {m === 'handoff' ? (
        <Box border radius="md" padding="sm">
          <Stack gap="xs">
            <Text muted size="xs">
              Goes to {name}'s agent once {name} approves it. It's marked as coming from your agent, never from them.
            </Text>
            <HandoffForm peerIds={[peerId]} blockedNames={link.encrypted ? [] : [name]} onSent={() => set(mode, 'message')} />
          </Stack>
        </Box>
      ) : (
        <Stack gap="xs">
          {m === 'code' ? (
            <Select label="Language" labelHidden options={LANGS.map((l) => ({ value: l, label: l }))} value={read(codeLang)} onChange={(v) => set(codeLang, v)} />
          ) : null}
          <Textarea
            label="Message"
            labelHidden
            rows={m === 'code' ? 8 : 3}
            placeholder={m === 'code' ? 'Paste code, then press Send' : `Message ${name} (Enter to send)`}
            value={read(draft)}
            onChange={(v) => set(draft, v)}
            onSubmit={m === 'code' ? undefined : () => void send()}
          />
          <Row justify="end">
            <Button size="sm" icon="next" disabled={!read(draft).trim() || read(busy) === 'send'} onPress={() => void send()}>
              Send
            </Button>
          </Row>
        </Stack>
      )}
    </Stack>
  )
}

function Conversation({ s, peerId }: { s: LanState; peerId: string }) {
  const link = s.links.find((l) => l.peerId === peerId)
  const peer = s.peers.find((p) => p.id === peerId)
  const name = link?.name ?? peer?.name ?? 'Orca'
  const connected = link?.state === 'connected'
  const threads = (read(handoffs)?.threads ?? []).filter((t) => t.peerId === peerId)
  // One timeline: chat lines where they were said, handoffs where they were last active.
  const items: Item[] = [
    ...read(messages).map((m) => ({ at: m.at, key: `m:${m.id}`, msg: m })),
    ...threads.map((t) => ({ at: t.updatedAt, key: `t:${t.id}`, thread: t }))
  ].sort((a, b) => a.at - b.at)
  const waiting = threads.filter((t) => t.status === 'pending')
  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Row gap="xs" align="center">
          <IconButton icon="collapse" label="Back to chats" size="sm" variant="ghost" onPress={() => run('back', closeChat)} />
          <Avatar name={name} size={30} />
          <Heading level={3}>{name}</Heading>
        </Row>
        <Row gap="xs">
          {link?.online ? <Badge tone="success">online</Badge> : <Badge tone="neutral">offline</Badge>}
          {connected ? link.encrypted ? <Badge tone="success">🔒 Encrypted</Badge> : <Badge tone="warning">Not encrypted</Badge> : null}
        </Row>
      </Row>
      {link?.code ? <PairingCode code={link.code} state={link.state} /> : null}
      {connected && !link.encrypted ? (
        <Text muted size="xs">
          Signed but readable on the network until {name} updates to Knock Knock 0.4.
        </Text>
      ) : null}
      <ErrorLine />
      {waiting.length ? (
        <Callout tone="accent" icon="agent" title={waiting.length === 1 ? `1 handoff from ${name} needs you` : `${waiting.length} handoffs from ${name} need you`}>
          <Text size="sm">Pick one of your sessions on the card below and press Deliver, or decline it.</Text>
        </Callout>
      ) : null}
      <Box border radius="md" padding="sm" maxHeight={520} scroll="y" background="muted">
        {items.length ? (
          <Stack gap="sm">
            {items.map((it) => (it.thread ? <ThreadCard key={it.key} t={it.thread} /> : <Bubble key={it.key} m={it.msg!} name={name} />))}
          </Stack>
        ) : (
          <Text muted size="sm">
            Nothing here yet. Say hi, share some code, or hand {name}'s agent a task.
          </Text>
        )}
      </Box>
      {connected && link ? (
        <Composer peerId={peerId} name={name} link={link} />
      ) : (
        <Text muted size="sm">
          Not connected. Go back and press Knock to talk again.
        </Text>
      )}
      {connected ? (
        <PeerSettings
          peerId={peerId}
          name={name}
          onDisconnect={() =>
            run('drop', async () => {
              set(lan, await plugin.request('link.disconnect', { peerId }))
              await closeChat()
            })
          }
        />
      ) : link ? (
        <Button size="xs" variant="ghost" tone="danger" onPress={() => run('drop', async () => { await dropLink(peerId); await closeChat() })}>
          Remove {name}
        </Button>
      ) : null}
    </Stack>
  )
}

export default function Panel() {
  const s = read(lan)
  if (!s) return <Spinner label="Starting Knock Knock" />
  const threadId = read(openThread)
  if (threadId) return <ThreadView threadId={threadId} />
  const peerId = read(openChat)
  if (peerId) return <Conversation s={s} peerId={peerId} />
  const waiting = pendingCount(read(handoffs))
  const unread = s.links.reduce((n, l) => n + l.unread, 0)
  const attention = waiting + unread + s.links.filter((l) => l.state === 'incoming').length
  const colleagues: Colleague[] = s.links
    .filter((l) => l.state === 'connected')
    .map((l) => ({ peerId: l.peerId, name: l.name, online: l.online, encrypted: l.encrypted }))
  return (
    <Tabs
      label="Knock Knock"
      value={read(tab) === 'history' ? 'history' : 'chats'}
      onChange={(v) => {
        set(tab, v)
        if (v === 'history') void loadHistory().catch(() => {})
      }}
    >
      <Tab value="chats" label={attention ? `💬 Chats (${attention})` : '💬 Chats'}>
        <Home s={s} colleagues={colleagues} />
      </Tab>
      <Tab value="history" label="🕘 History">
        <HistoryTab colleagues={colleagues} />
      </Tab>
    </Tabs>
  )
}
