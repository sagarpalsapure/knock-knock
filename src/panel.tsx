// Knock Knock panel. Home is a chat list (colleagues you're connected to, team rooms, then people
// nearby to knock on). Opening a colleague shows ONE conversation: messages, code, files and
// handoffs in a single timeline, with a composer for each. Tabs add the task board and history.
// All networking happens in src/worker.ts.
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
  Switch,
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
  Board,
  FileLine,
  GroupHandoff,
  HandoffForm,
  handoffs,
  HistoryTab,
  loadAgents,
  loadHistory,
  loadNotes,
  loadTemplates,
  openThread,
  pendingCount,
  PeerSettings,
  reacting,
  ReactionRow,
  ThreadCard,
  ThreadView,
  type Colleague
} from './handoffs-panel'
import { openRoom, RoomsSection, RoomView, loadRoom } from './rooms-panel'

const lan = atom<LanState | null>(null)
/** Open conversation's peer id, or null for the home list. Keyed so a hot reload keeps it. */
const openChat = atom<string | null>('openChat', null)
const messages = atom<ChatMessage[]>([])
const draft = atom('draft', '')
/** What the composer sends: a message, a code snippet, or a handoff to their agent. */
const mode = atom<'message' | 'code' | 'ask' | 'handoff'>('composeMode', 'message')
const codeLang = atom('codeLang', 'typescript')
const attachOpen = atom('attachOpen', false)
const filePath = atom('filePath', '')
const LANGS = ['typescript', 'javascript', 'python', 'sql', 'json', 'bash', 'go', 'java', 'kotlin', 'swift', 'rust', 'ruby', 'php', 'yaml', 'html', 'css', 'markdown', 'diff', 'text']
const address = atom('address', '')
const tab = atom('tab', 'chats', { persist: 'plugin' })
/** Pinned colleagues stay at the top of the chat list. */
const pins = atom<Record<string, boolean>>('pins', {}, { persist: 'plugin' })
/** How many timeline items the conversation shows (newest last). */
const PAGE = 30
const shown = atom('shown', PAGE)
/** First message that was unread when the chat opened: the "New" divider goes above it. */
const newFrom = atom<string | null>(null)
const replyTo = atom<{ id: string; text: string; from: 'me' | 'them' } | null>(null)
const editing = atom<string | null>(null)
/** Message whose actions (reply, react, edit, delete) are showing. */
const actionsFor = atom<string | null>(null)
const query = atom('query', '')
const hits = atom<SearchHit[] | null>(null)
const statusDraft = atom<string | null>(null)

async function openChatWith(peerId: string): Promise<void> {
  const unread = read(lan)?.links.find((l) => l.peerId === peerId)?.unread ?? 0
  set(openChat, peerId)
  set(messages, [])
  set(shown, PAGE)
  set(replyTo, null)
  set(editing, null)
  set(actionsFor, null)
  await plugin.request('chat.view', { peerId })
  const list = await plugin.request('chat.get', { peerId })
  set(messages, list)
  const theirs = list.filter((m) => m.from === 'them')
  set(newFrom, unread ? (theirs[theirs.length - unread]?.id ?? null) : null)
  if (unread > PAGE - 5) set(shown, unread + 5)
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
  const editId = read(editing)
  if (editId) {
    await run('send', async () => {
      set(messages, await plugin.request('chat.edit', { peerId, id: editId, text: read(draft) }))
      set(draft, '')
      set(editing, null)
    })
    return
  }
  if (read(mode) === 'ask') {
    const text = read(draft).trim()
    const title = text.split('\n')[0].replace(/^#+\s*/, '').slice(0, 100) || 'Question'
    await run('send', async () => {
      set(handoffs, await plugin.request('handoff.send', { peerIds: [peerId], kind: 'question', title, body: text }))
      set(draft, '')
      set(mode, 'message')
    })
    return
  }
  const language = read(mode) === 'code' ? read(codeLang) : ''
  const quote = read(replyTo)
  await run('send', async () => {
    set(messages, await plugin.request('chat.send', { peerId, text: read(draft), ...(language ? { language } : {}), ...(quote ? { replyTo: quote.id } : {}) }))
    set(draft, '')
    set(replyTo, null)
  })
}

const react = (peerId: string, id: string, emoji: string) => run(`react:${id}`, () => plugin.request('react', { peerId, id, emoji }))

async function runSearch(q: string) {
  set(query, q)
  if (q.trim().length < 2) return set(hits, null)
  const res = await plugin.request('search', { q })
  if (read(query) === q) set(hits, res)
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
    }),
    plugin.on('chat.updated', ({ peerId, message: m }) => {
      if (read(openChat) !== peerId) return
      update(messages, (list) => list.map((x) => (x.id === m.id ? m : x)))
    }),
    plugin.on('room.changed', ({ roomId }) => {
      if (read(openRoom) === roomId) void loadRoom(roomId).catch(() => {})
    })
  )
  void loadTemplates().catch(() => {})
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
  const roomId = read(openRoom)
  if (roomId) void loadRoom(roomId).catch(() => set(openRoom, null))
  ctx.signal.addEventListener('abort', () => {
    void plugin.request('chat.view', { peerId: null }).catch(() => {})
    void plugin.request('room.view', { roomId: null }).catch(() => {})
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

// ---- home: status, search, chat list, rooms, nearby -------------------------------------------

const timeOf = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** One line about a colleague: focus first, then their status text. */
function presenceLine(p: Presence | null | undefined): string | null {
  if (!p) return null
  if (p.focus) return `🎯 Focusing${p.until ? ` until ${timeOf(p.until)}` : ''}${p.text ? ` · ${p.text}` : ''}`
  return p.text || null
}

function StatusPanel({ status }: { status: MyStatus }) {
  const draftText = read(statusDraft) ?? status.text
  const save = (input: Partial<MyStatus>) => run('status', async () => set(lan, await plugin.request('status.set', input)))
  const focusFor = (mins: number | null) => save({ focus: true, until: mins ? Date.now() + mins * 60000 : null })
  return (
    <Collapsible
      title={status.focus ? `🎯 Focus on${status.until ? ` until ${timeOf(status.until)}` : ''}` : status.text ? `Status: ${status.text}` : 'Set a status'}
      description="What colleagues see next to your name. Focus holds your notifications back."
    >
      <Stack gap="xs">
        <Row gap="xs" align="end">
          <Box grow>
            <Input
              label="Status"
              placeholder="e.g. On the payments refactor · back at 3"
              value={draftText}
              maxLength={120}
              onChange={(v) => set(statusDraft, v)}
              onSubmit={() => {
                void save({ text: read(statusDraft) ?? status.text })
                set(statusDraft, null)
              }}
            />
          </Box>
          <Button
            size="sm"
            disabled={(read(statusDraft) ?? status.text) === status.text}
            onPress={() => {
              void save({ text: read(statusDraft) ?? status.text })
              set(statusDraft, null)
            }}
          >
            Save
          </Button>
        </Row>
        {status.focus ? (
          <Row gap="xs" align="center">
            <Text size="sm">🎯 Focusing{status.until ? ` until ${timeOf(status.until)}` : ''}. Notifications are held; everything still shows here.</Text>
            <Button size="xs" variant="outline" onPress={() => void save({ focus: false })}>
              End focus
            </Button>
          </Row>
        ) : (
          <Row gap="xs" align="center" wrap>
            <Text size="sm">🎯 Focus for</Text>
            <Button size="xs" variant="ghost" onPress={() => void focusFor(30)}>
              30 min
            </Button>
            <Button size="xs" variant="ghost" onPress={() => void focusFor(60)}>
              1 hour
            </Button>
            <Button size="xs" variant="ghost" onPress={() => void focusFor(120)}>
              2 hours
            </Button>
            <Button size="xs" variant="ghost" onPress={() => void focusFor(null)}>
              Until I stop
            </Button>
          </Row>
        )}
        <Separator />
        <Text size="xs" muted>
          Share more with connected colleagues on 0.5 (both off by default):
        </Text>
        <Switch label="Which of my agents are working (session titles)" checked={status.shareAgents} onChange={(v) => void save({ shareAgents: v })} />
        <Switch
          label="Which files I have uncommitted changes in (warns us both when we edit the same file)"
          checked={status.shareEdits}
          onChange={(v) => void save({ shareEdits: v })}
        />
      </Stack>
    </Collapsible>
  )
}

function DigestCard({ d }: { d: Digest }) {
  return (
    <Callout tone="accent" icon="info" title="☀️ Today">
      <Stack gap="xs">
        {d.lines.map((l, i) => (
          <Text key={i} size="sm">
            {l}
          </Text>
        ))}
        <Row gap="xs">
          <Button size="xs" variant="ghost" onPress={() => run('digest', async () => set(lan, await plugin.request('digest.dismiss')))}>
            Got it
          </Button>
          <Button size="xs" variant="ghost" icon="refresh" onPress={() => run('digest', async () => set(lan, await plugin.request('digest.get')))}>
            Refresh
          </Button>
        </Row>
      </Stack>
    </Callout>
  )
}

function CollisionCallouts({ list }: { list: Collision[] }) {
  if (!list.length) return null
  return (
    <>
      {list.map((c) => (
        <Callout key={`${c.peerId}:${c.repo}`} tone="warning" icon="warning" title={`You and ${c.name} are both editing ${c.repo}`}>
          <Stack gap="xs">
            <Text size="sm">
              {c.files.slice(0, 6).join(', ')}
              {c.files.length > 6 ? ` and ${c.files.length - 6} more` : ''}
            </Text>
            <Row>
              <Button size="xs" variant="ghost" icon="next" onPress={() => run('open', () => openChatWith(c.peerId))}>
                Talk to {c.name}
              </Button>
            </Row>
          </Stack>
        </Callout>
      ))}
    </>
  )
}

const HIT_LABEL: Record<SearchHit['type'], string> = { chat: '💬', handoff: '📨', note: '📝', room: '👥' }

function SearchResults() {
  const list = read(hits)
  if (!list) return <Spinner label="Searching" />
  if (!list.length) return <Text muted size="sm">Nothing matches "{read(query)}".</Text>
  return (
    <Stack gap="xs">
      {list.map((h, i) => (
        <Box key={i} border radius="md" padding="sm">
          <Stack gap="xs">
            <Row justify="between" align="center">
              <Text size="sm" weight="medium" truncate>
                {HIT_LABEL[h.type]} {h.name}
              </Text>
              <RelativeTime at={h.at} muted />
            </Row>
            <Text size="sm" muted>
              {h.text}
            </Text>
            <Row>
              <Button
                size="xs"
                variant="ghost"
                icon="next"
                onPress={() =>
                  run('open', async () => {
                    if (h.roomId) {
                      await loadRoom(h.roomId)
                    } else if (h.threadId) set(openThread, h.threadId)
                    else if (h.peerId) await openChatWith(h.peerId)
                  })
                }
              >
                Open
              </Button>
            </Row>
          </Stack>
        </Box>
      ))}
    </Stack>
  )
}

function ChatRow({ l }: { l: LanLink }) {
  const waiting = pendingCount(read(handoffs), l.peerId)
  const pinned = !!read(pins)[l.peerId]
  const status = presenceLine(l.presence)
  return (
    <Box border={waiting || l.unread ? 'accent' : true} radius="md" padding="sm">
      <Stack gap="xs">
        <Row justify="between" align="center" gap="xs">
          <Row gap="sm" align="center">
            <Avatar name={l.name} />
            <Stack gap="none">
              <Text weight="semibold" truncate>
                {pinned ? '📌 ' : ''}
                {l.name}
              </Text>
              <Text size="xs" tone={l.presence?.focus ? 'warning' : l.online ? 'success' : undefined} muted={!l.online && !l.presence?.focus}>
                {l.online ? '● online' : '○ offline'}
                {status ? ` · ${status}` : ''}
              </Text>
            </Stack>
          </Row>
          {l.last ? <RelativeTime at={l.last.at} muted /> : null}
        </Row>
        <Text muted size="sm" truncate>
          {l.last ? `${l.last.from === 'me' ? 'You: ' : ''}${l.last.text}` : l.encrypted ? '🔒 Connected. Say hi.' : 'Connected. Say hi.'}
        </Text>
        <Row justify="between" align="center">
          <Row gap="xs" wrap>
            {waiting ? <Badge tone="accent">{waiting === 1 ? '1 handoff for you' : `${waiting} handoffs for you`}</Badge> : null}
            {l.unread ? <Badge tone="accent">{`${l.unread} new`}</Badge> : null}
            {l.queued ? <Badge tone="warning">{`⏳ ${l.queued} queued`}</Badge> : null}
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
  const p = read(pins)
  // Pinned first, then a waiting handoff, then the latest activity.
  const lastActivity = (l: LanLink) =>
    Math.max(l.last?.at ?? 0, l.since, ...(h?.threads.filter((t) => t.peerId === l.peerId).map((t) => t.updatedAt) ?? []))
  const chats = [...connected].sort(
    (a, b) => Number(!!p[b.peerId]) - Number(!!p[a.peerId]) || pendingCount(h, b.peerId) - pendingCount(h, a.peerId) || lastActivity(b) - lastActivity(a)
  )
  const nearby = s.peers.filter((x) => x.online && !s.links.some((l) => l.peerId === x.id && l.state !== 'outgoing'))
  const searching = read(query).trim().length >= 2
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
      <Input
        type="search"
        label="Search chats, handoffs, notes and rooms"
        labelHidden
        placeholder="🔍 Search chats, handoffs, notes and rooms"
        value={read(query)}
        onChange={(v) => void runSearch(v).catch(() => {})}
      />
      {searching ? (
        <SearchResults />
      ) : (
        <>
          <StatusPanel status={s.status} />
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
          {s.digest ? <DigestCard d={s.digest} /> : null}
          <CollisionCallouts list={s.collisions} />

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

          <RoomsSection rooms={s.rooms} colleagues={colleagues} />

          <Stack gap="sm">
            <Row justify="between" align="center">
              <Heading level={3}>Nearby</Heading>
              <Badge tone={nearby.length ? 'success' : 'neutral'}>{`${nearby.length} to knock on`}</Badge>
            </Row>
            {nearby.length ? (
              nearby.map((x) => <NearbyRow key={x.id} peer={x} link={s.links.find((l) => l.peerId === x.id)} />)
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
        </>
      )}
    </Stack>
  )
}

// ---- one conversation -------------------------------------------------------------------------

type Item = { at: number; key: string; msg?: ChatMessage; thread?: HandoffThread }

const TICK: Record<NonNullable<ChatMessage['status']>, string> = { queued: '⏳ queued', sent: '✓ delivered', read: '✓✓ read' }

function Bubble({ m, name, peerId, v5 }: { m: ChatMessage; name: string; peerId: string; v5: boolean }) {
  const mine = m.from === 'me'
  const open = read(actionsFor) === m.id
  if (m.deleted) {
    return (
      <Box direction="column" align={mine ? 'end' : 'start'}>
        <Text muted size="xs">
          {mine ? 'You' : name} deleted a message · <RelativeTime at={m.at} muted />
        </Text>
      </Box>
    )
  }
  return (
    <Box direction="column" align={mine ? 'end' : 'start'} gap="xs">
      {m.replyTo ? (
        <Box paddingX="sm" border radius="sm" maxWidth="85%">
          <Text muted size="xs" truncate>
            ↩ {m.replyTo.from === 'me' ? 'You' : name}: {m.replyTo.text}
          </Text>
        </Box>
      ) : null}
      {m.code ? (
        <Box maxWidth="100%">
          <CodeView code={m.text} language={m.code.language} label={m.code.language} maxHeight="md" lineNumbers />
        </Box>
      ) : (
        <Box padding="sm" radius="md" background={mine ? 'accent' : 'card'} maxWidth="85%">
          {m.file ? <FileLine f={m.file} /> : <Text size="sm">{m.text}</Text>}
        </Box>
      )}
      <ReactionRow id={m.id} reactions={m.reactions} onReact={(e) => react(peerId, m.id, e)} />
      <Row gap="xs" align="center">
        <Text muted size="xs">
          {mine ? 'You' : name} · <RelativeTime at={m.at} muted />
          {m.edited ? ' · edited' : ''}
          {mine && m.status ? ` · ${TICK[m.status]}` : ''}
        </Text>
        <IconButton icon="more" label="Message actions" size="xs" variant="ghost" onPress={() => set(actionsFor, open ? null : m.id)} />
      </Row>
      {open ? (
        <Row gap="xs" wrap>
          <Button
            size="xs"
            variant="ghost"
            onPress={() => {
              set(replyTo, { id: m.id, text: m.file ? `📎 ${m.file.name}` : m.text.split('\n')[0].slice(0, 120), from: m.from })
              set(editing, null)
              set(actionsFor, null)
              if (read(mode) !== 'code') set(mode, 'message')
            }}
          >
            ↩ Reply
          </Button>
          {v5 ? (
            <Button size="xs" variant="ghost" onPress={() => set(reacting, read(reacting) === m.id ? null : m.id)}>
              😀 React
            </Button>
          ) : null}
          {mine && v5 && !m.file ? (
            <Button
              size="xs"
              variant="ghost"
              icon="edit"
              onPress={() => {
                set(editing, m.id)
                set(replyTo, null)
                set(draft, m.text)
                set(mode, m.code ? 'code' : 'message')
                set(actionsFor, null)
              }}
            >
              Edit
            </Button>
          ) : null}
          {mine && v5 ? (
            <Button
              size="xs"
              variant="ghost"
              tone="danger"
              icon="delete"
              onPress={() =>
                run(`delete:${m.id}`, async () => {
                  set(messages, await plugin.request('chat.delete', { peerId, id: m.id }))
                  set(actionsFor, null)
                })
              }
            >
              Delete
            </Button>
          ) : null}
        </Row>
      ) : null}
    </Box>
  )
}

function Composer({ peerId, name, link }: { peerId: string; name: string; link: LanLink }) {
  const m = read(mode)
  const quote = read(replyTo)
  const editId = read(editing)
  return (
    <Stack gap="xs">
      <Row gap="xs" align="center" wrap>
        <Button size="xs" variant={m === 'message' ? 'solid' : 'ghost'} onPress={() => set(mode, 'message')}>
          💬 Message
        </Button>
        <Button size="xs" variant={m === 'code' ? 'solid' : 'ghost'} icon="code" onPress={() => set(mode, 'code')}>
          Code
        </Button>
        <Button size="xs" variant={m === 'ask' ? 'solid' : 'ghost'} onPress={() => set(mode, 'ask')}>
          ❓ Ask their agent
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
            <HandoffForm
              peerIds={[peerId]}
              blockedNames={link.encrypted ? [] : [name]}
              oldNames={link.pv >= 4 ? [] : [name]}
              onSent={() => set(mode, 'message')}
            />
          </Stack>
        </Box>
      ) : (
        <Stack gap="xs">
          {quote ? (
            <Row justify="between" align="center" gap="xs">
              <Text muted size="xs" truncate>
                ↩ Replying to {quote.from === 'me' ? 'yourself' : name}: {quote.text}
              </Text>
              <IconButton icon="close" label="Cancel reply" size="xs" variant="ghost" onPress={() => set(replyTo, null)} />
            </Row>
          ) : null}
          {editId ? (
            <Row justify="between" align="center">
              <Text muted size="xs">
                ✏️ Editing your message
              </Text>
              <IconButton
                icon="close"
                label="Cancel edit"
                size="xs"
                variant="ghost"
                onPress={() => {
                  set(editing, null)
                  set(draft, '')
                }}
              />
            </Row>
          ) : null}
          {m === 'ask' ? (
            <Text muted size="xs">
              A question for {name}'s agent. {name} approves it (or has auto-answer on), and the answer comes back here.
            </Text>
          ) : null}
          {m === 'code' ? (
            <Select label="Language" labelHidden options={LANGS.map((l) => ({ value: l, label: l }))} value={read(codeLang)} onChange={(v) => set(codeLang, v)} />
          ) : null}
          <Textarea
            label="Message"
            labelHidden
            rows={m === 'code' ? 8 : 3}
            placeholder={
              m === 'code' ? 'Paste code, then press Send' : m === 'ask' ? `e.g. Which env var sets the refund timeout?` : `Message ${name} (Enter to send)`
            }
            value={read(draft)}
            onChange={(v) => set(draft, v)}
            onSubmit={m === 'code' ? undefined : () => void send()}
          />
          <Row justify="between" align="center">
            {link.queued ? (
              <Text muted size="xs">
                ⏳ {link.queued} waiting to go out when {name} is back
              </Text>
            ) : (
              <Box />
            )}
            <Button size="sm" icon="next" disabled={!read(draft).trim() || read(busy) === 'send'} onPress={() => void send()}>
              {editId ? 'Save' : m === 'ask' ? 'Ask' : link.online ? 'Send' : 'Send (queues)'}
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
  const v5 = (link?.pv ?? 0) >= 4
  const threads = (read(handoffs)?.threads ?? []).filter((t) => t.peerId === peerId)
  // One timeline: chat lines where they were said, handoffs where they were last active.
  const items: Item[] = [
    ...read(messages).map((m) => ({ at: m.at, key: `m:${m.id}`, msg: m })),
    ...threads.map((t) => ({ at: t.updatedAt, key: `t:${t.id}`, thread: t }))
  ].sort((a, b) => a.at - b.at)
  const limit = read(shown)
  const visible = items.slice(-limit)
  const hidden = items.length - visible.length
  const divider = read(newFrom)
  const waiting = threads.filter((t) => t.status === 'pending' && !(t.snoozedUntil && t.snoozedUntil > Date.now()))
  const pinned = !!read(pins)[peerId]
  const pres = link?.presence
  const status = presenceLine(pres)
  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Row gap="xs" align="center">
          <IconButton icon="collapse" label="Back to chats" size="sm" variant="ghost" onPress={() => run('back', closeChat)} />
          <Avatar name={name} size={30} />
          <Heading level={3}>{name}</Heading>
        </Row>
        <Row gap="xs" align="center">
          {link?.online ? <Badge tone="success">online</Badge> : <Badge tone="neutral">offline</Badge>}
          {connected ? link.encrypted ? <Badge tone="success">🔒 Encrypted</Badge> : <Badge tone="warning">Not encrypted</Badge> : null}
          <IconButton
            icon="star"
            label={pinned ? `Unpin ${name}` : `Pin ${name} to the top`}
            size="sm"
            variant={pinned ? 'solid' : 'ghost'}
            onPress={() => set(pins, { ...read(pins), [peerId]: !pinned })}
          />
          <IconButton icon="download" label="Export this chat as Markdown" size="sm" variant="ghost" onPress={() => run('export', () => plugin.request('export', { peerId }))} />
        </Row>
      </Row>
      {status ? (
        <Text size="sm" tone={pres?.focus ? 'warning' : undefined}>
          {status}
        </Text>
      ) : null}
      {pres?.agents?.length ? (
        <Collapsible title={`${name}'s agents: ${pres.agents.filter((a) => a.state === 'working').length} working`}>
          <Stack gap="xs">
            {pres.agents.map((a, i) => (
              <Text key={i} size="xs">
                {a.state === 'working' ? '🟢' : '⚪'} {a.title}
                {a.repo ? ` · ${a.repo}` : ''} · {a.state}
              </Text>
            ))}
          </Stack>
        </Collapsible>
      ) : null}
      <CollisionCallouts list={s.collisions.filter((c) => c.peerId === peerId)} />
      {link?.code ? <PairingCode code={link.code} state={link.state} /> : null}
      {connected && !link.encrypted ? (
        <Text muted size="xs">
          Signed but readable on the network until {name} updates to Knock Knock 0.4.
        </Text>
      ) : connected && !v5 ? (
        <Text muted size="xs">
          {name} runs an older Knock Knock: reactions, read ticks, edits and diffs need 0.5 on their side too.
        </Text>
      ) : null}
      <ErrorLine />
      {waiting.length ? (
        <Callout tone="accent" icon="agent" title={waiting.length === 1 ? `1 handoff from ${name} needs you` : `${waiting.length} handoffs from ${name} need you`}>
          <Text size="sm">Pick one of your sessions on the card below and press Deliver, snooze it, or decline it.</Text>
        </Callout>
      ) : null}
      <Box border radius="md" padding="sm" maxHeight={520} scroll="y" background="muted">
        {items.length ? (
          <Stack gap="sm">
            {hidden ? (
              <Button size="xs" variant="ghost" onPress={() => set(shown, limit + PAGE)}>
                {`Show ${Math.min(PAGE, hidden)} earlier (${hidden} more)`}
              </Button>
            ) : null}
            {visible.map((it) => (
              <Stack key={it.key} gap="sm">
                {divider && it.msg?.id === divider ? (
                  <Row gap="xs" align="center">
                    <Box grow>
                      <Separator />
                    </Box>
                    <Badge tone="accent">New</Badge>
                    <Box grow>
                      <Separator />
                    </Box>
                  </Row>
                ) : null}
                {it.thread ? <ThreadCard t={it.thread} /> : <Bubble m={it.msg!} name={name} peerId={peerId} v5={v5 && connected} />}
              </Stack>
            ))}
          </Stack>
        ) : (
          <Text muted size="sm">
            Nothing here yet. Say hi, share some code, ask their agent something, or hand it a task.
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
  const roomId = read(openRoom)
  if (roomId) return <RoomView roomId={roomId} />
  const peerId = read(openChat)
  if (peerId) return <Conversation s={s} peerId={peerId} />
  const h = read(handoffs)
  const waiting = pendingCount(h)
  const unread = s.links.reduce((n, l) => n + l.unread, 0) + s.rooms.reduce((n, r) => n + r.unread, 0)
  const attention = waiting + unread + s.links.filter((l) => l.state === 'incoming').length
  const doing = (h?.threads ?? []).filter((t) => t.kind === 'task' && t.progress === 'doing' && t.status !== 'closed').length
  const colleagues: Colleague[] = s.links
    .filter((l) => l.state === 'connected')
    .map((l) => ({ peerId: l.peerId, name: l.name, online: l.online, encrypted: l.encrypted, pv: l.pv }))
  const current = read(tab)
  return (
    <Tabs
      label="Knock Knock"
      value={current === 'history' || current === 'board' ? current : 'chats'}
      onChange={(v) => {
        set(tab, v)
        if (v === 'history') void loadHistory().catch(() => {})
      }}
    >
      <Tab value="chats" label={attention ? `💬 Chats (${attention})` : '💬 Chats'}>
        <Home s={s} colleagues={colleagues} />
      </Tab>
      <Tab value="board" label={doing ? `📋 Board (${doing})` : '📋 Board'}>
        <Board onOpen={(id) => void run('open', () => openChatWith(id))} />
      </Tab>
      <Tab value="history" label="🕘 History">
        <HistoryTab colleagues={colleagues} />
      </Tab>
    </Tabs>
  )
}
