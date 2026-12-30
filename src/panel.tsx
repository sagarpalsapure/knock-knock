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
  Heading,
  IconButton,
  Input,
  List,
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
  Text,
  Textarea,
  Toolbar,
  update,
  type PanelContext
} from 'orca'
import {
  Avatar,
  busy,
  ChannelTile,
  Segmented,
  dayLabel,
  Divider,
  EmptyLine,
  error,
  ErrorLine,
  message,
  MessageRow,
  run,
  Section,
  SidebarRow,
  timeOf,
  ViewHeader
} from './shared'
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
  prefillHandoff,
  reacting,
  ReactionRow,
  ThreadCard,
  ThreadView,
  type Colleague
} from './handoffs-panel'
import { loadRoom, NewChannelForm, openRoom, RoomView, slug } from './rooms-panel'

const lan = atom<LanState | null>(null)
/** Open conversation's peer id, or null for the home list. Keyed so a hot reload keeps it. */
const openChat = atom<string | null>('openChat', null, { persist: 'plugin' })
const messages = atom<ChatMessage[]>([])
const draft = atom('draft', '')
/** What the composer sends: a message, a code snippet, or a handoff to their agent. */
const details = atom('peerDetails', false)
const mode = atom<'message' | 'code' | 'ask' | 'handoff'>('composeMode', 'message')
const codeLang = atom('codeLang', 'typescript')
const attachOpen = atom('attachOpen', false)
const filePath = atom('filePath', '')
const LANGS = [
  'typescript',
  'javascript',
  'python',
  'sql',
  'json',
  'bash',
  'go',
  'java',
  'kotlin',
  'swift',
  'rust',
  'ruby',
  'php',
  'yaml',
  'html',
  'css',
  'markdown',
  'diff',
  'text'
]
const address = atom('address', '')

/** One code a colleague pastes to connect without waiting for Accept. */
function InviteBox({ invite }: { invite: { code: string; until: number } | null }) {
  if (!invite) {
    return (
      <Row gap="sm" align="center">
        <Box grow>
          <Text muted size="sm">
            Skip the wait: share a one-time code and they join without you pressing Accept.
          </Text>
        </Box>
        <Button
          size="sm"
          variant="outline"
          disabled={read(busy) === 'invite'}
          onPress={() => run('invite', async () => set(lan, await plugin.request('invite.create')))}
        >
          Create invite code
        </Button>
      </Row>
    )
  }
  return (
    <Box radius="md" padding="sm" background="card" border gap="xs">
      <Row gap="sm" align="center">
        <Box grow>
          <Text size="sm" weight="semibold">
            Invite code
          </Text>
        </Box>
        <Button size="xs" variant="ghost" onPress={() => run('invite', async () => set(lan, await plugin.request('invite.cancel')))}>
          Cancel
        </Button>
      </Row>
      <CodeView code={invite.code} label="Invite code" />
      <Text muted size="xs">
        Send it to one colleague. They paste it below on their laptop. Works once, until {timeOf(invite.until)}.
      </Text>
    </Box>
  )
}
const tab = atom('tab', 'chats', { persist: 'plugin' })
/** Pinned colleagues stay at the top of the chat list. */
const inboxFilter = atom<'all' | 'unread' | 'dms' | 'channels'>('inboxFilter', 'all', { persist: 'plugin' })
const newChannel = atom('newChannel', false)
const groupOpen = atom('groupOpen', false)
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
    const title =
      text
        .split('\n')[0]
        .replace(/^#+\s*/, '')
        .slice(0, 100) || 'Question'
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

// ---- home: a Slack-style sidebar ----------------------------------------------------------------

/** One line about a colleague: focus first, then their status text. */
function presenceLine(p: Presence | null | undefined): string | null {
  if (!p) return null
  if (p.focus) return `Notifications paused${p.until ? ` until ${timeOf(p.until)}` : ''}${p.text ? ` · ${p.text}` : ''}`
  return p.text || null
}

/** Your status, Slack style: one line that opens to edit it or pause notifications. */
function StatusLine({ s }: { s: LanState }) {
  const status = s.status
  const draftText = read(statusDraft) ?? status.text
  const save = (input: Partial<MyStatus>) => run('status', async () => set(lan, await plugin.request('status.set', input)))
  const pauseFor = (mins: number | null) => save({ focus: true, until: mins ? Date.now() + mins * 60000 : null })
  const summary = status.focus
    ? `Paused${status.until ? ` until ${timeOf(status.until)}` : ''}${status.text ? ` · ${status.text}` : ''}`
    : status.text
      ? status.text
      : 'Active · set a status'
  return (
    <Stack gap="xs">
      <Collapsible title={summary}>
        <Box radius="lg" padding="md" background="muted" direction="column" gap="md">
          <Row gap="sm" align="center">
            <Box grow>
              <Input
                label="Status"
                labelHidden
                placeholder="What are you working on?"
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
            <Row gap="xs" align="center" justify="between">
              <Text size="sm">
                Notifications paused
                {status.until ? ` until ${timeOf(status.until)}` : ''}
              </Text>
              <Button size="xs" variant="outline" onPress={() => void save({ focus: false })}>
                Resume
              </Button>
            </Row>
          ) : (
            <Row gap="sm" align="center" justify="between" wrap>
              <Text size="sm">Pause notifications</Text>
              <Row gap="xs">
                <Button size="xs" variant="outline" onPress={() => void pauseFor(60)}>
                  1 hour
                </Button>
                <Button size="xs" variant="outline" onPress={() => void pauseFor(null)}>
                  Until I resume
                </Button>
              </Row>
            </Row>
          )}
          <NotifyPrefsBox prefs={s.extras?.prefs ?? null} />
          <Separator />
          <Stack gap="sm">
            <Switch label="Share which of my agents are working" checked={status.shareAgents} onChange={(v) => void save({ shareAgents: v })} />
            <Switch label="Share files I'm changing" checked={status.shareEdits} onChange={(v) => void save({ shareEdits: v })} />
          </Stack>
        </Box>
      </Collapsible>
    </Stack>
  )
}

const HOURS = Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: `${String(h).padStart(2, '0')}:00` }))

/** What to be told about, and hours when nothing should ping. */
function NotifyPrefsBox({ prefs }: { prefs: NotifyPrefs | null }) {
  if (!prefs) return null
  const save = (input: { level?: NotifyPrefs['level']; quiet?: Partial<NotifyPrefs['quiet']> }) =>
    run('notify', async () => set(lan, await plugin.request('notify.set', input)))
  return (
    <Stack gap="sm">
      <Select
        label="Notify me about"
        value={prefs.level}
        options={[
          { value: 'all', label: 'Everything' },
          { value: 'important', label: 'Handoffs, knocks, mentions and reminders' }
        ]}
        onChange={(v) => void save({ level: v as NotifyPrefs['level'] })}
      />
      <Switch label="Quiet hours" checked={prefs.quiet.on} onChange={(v) => void save({ quiet: { on: v } })} />
      {prefs.quiet.on ? (
        <Row gap="sm">
          <Box grow>
            <Select label="From" value={String(prefs.quiet.from)} options={HOURS} onChange={(v) => void save({ quiet: { from: Number(v) } })} />
          </Box>
          <Box grow>
            <Select label="To" value={String(prefs.quiet.to)} options={HOURS} onChange={(v) => void save({ quiet: { to: Number(v) } })} />
          </Box>
        </Row>
      ) : null}
    </Stack>
  )
}

/** Reminders you set on messages, and agents you asked to report to someone when they finish. */
function PendingCard({ x }: { x: ExtrasState }) {
  if (!x.reminders.length && !x.watches.length) return null
  return (
    <Section title="COMING UP">
      <Stack gap="xs">
        {x.reminders.map((r) => (
          <Row key={r.id} gap="sm" align="center">
            <Box grow paddingX="sm">
              <Text size="sm">{r.peerName ? `${r.peerName}: ${r.text}` : r.text}</Text>
              <Text size="xs" muted>
                Reminder · {dayLabel(r.due) === 'Today' ? timeOf(r.due) : `${dayLabel(r.due)} ${timeOf(r.due)}`}
              </Text>
            </Box>
            <IconButton icon="close" label="Remove reminder" size="sm" variant="ghost" onPress={() => run('rem', async () => set(lan, await plugin.request('reminder.remove', { id: r.id })))} />
          </Row>
        ))}
        {x.watches.map((w) => (
          <Row key={w.id} gap="sm" align="center">
            <Box grow paddingX="sm">
              <Text size="sm">
                When "{w.title}" finishes, send its summary to {w.peerName}
              </Text>
              <Text size="xs" muted>
                {w.sawBusy ? 'Working now' : 'Waiting for it to start'}
                {w.note ? ` · ${w.note}` : ''}
              </Text>
            </Box>
            <IconButton icon="close" label="Cancel" size="sm" variant="ghost" onPress={() => run('watch', async () => set(lan, await plugin.request('watch.remove', { id: w.id })))} />
          </Row>
        ))}
      </Stack>
    </Section>
  )
}

/** The daily catch-up, at the top of Activity. */
function DigestCard({ d }: { d: Digest }) {
  return (
    <Section
      title={d.kind === 'evening' ? 'END OF DAY' : 'CATCH UP'}
      note={
        <Button size="xs" variant="ghost" onPress={() => run('digest', async () => set(lan, await plugin.request('digest.dismiss')))}>
          Dismiss
        </Button>
      }
    >
      <Box paddingX="sm" direction="column" gap="xs">
        {d.lines.map((l, i) => (
          <Text key={i} size="sm">
            {l}
          </Text>
        ))}
      </Box>
    </Section>
  )
}

/** "You're both editing shop: refund.ts" as one quiet line, not an alert box. */
function collisionText(c: Collision): string {
  return `Both editing ${c.repo}: ${c.files.slice(0, 2).join(', ')}${c.files.length > 2 ? ` +${c.files.length - 2}` : ''}`
}

/** A knock waiting for you, as an inbox row with the two choices on it. */
function KnockRow({ l }: { l: LanLink }) {
  return (
    <Box paddingX="sm" paddingY="xs">
      <Row gap="sm" align="center" justify="between">
        <Row gap="sm" align="center">
          <Avatar name={l.name} size={36} />
          <Box direction="column" minWidth={0}>
            <Text size="sm" weight="semibold" truncate>
              {l.name}
            </Text>
            <Text size="xs" muted truncate>
              {l.code ? `Wants to connect · code ${l.code}` : 'Wants to connect'}
            </Text>
          </Box>
        </Row>
        <Row gap="xs" align="center">
          <Button size="xs" variant="ghost" onPress={() => dropLink(l.peerId)}>
            Decline
          </Button>
          <Button size="xs" variant="solid" tone="accent" onPress={() => acceptKnock(l.peerId)}>
            Accept
          </Button>
        </Row>
      </Row>
    </Box>
  )
}

/** A problem worth a line: warning text with an optional action, no box. */
function NoticeLine({ text, action, onAction }: { text: string; action?: string; onAction?: () => void }) {
  return (
    <Row gap="xs" align="center" justify="between">
      <Text size="xs" tone="warning">
        {text}
      </Text>
      {action ? (
        <Button size="xs" variant="ghost" onPress={onAction}>
          {action}
        </Button>
      ) : null}
    </Row>
  )
}

const HIT_LABEL: Record<SearchHit['type'], string> = { chat: 'chat', handoff: 'agent', note: 'note', room: '#' }

function SearchResults() {
  const list = read(hits)
  if (!list) return <Spinner label="Searching" />
  if (!list.length)
    return (
      <Text muted size="sm">
        No results for "{read(query)}".
      </Text>
    )
  return (
    <List label="Search results">
      {list.map((h, i) => (
        <SidebarRow
          key={i}
          prefix={<Text size="sm">{HIT_LABEL[h.type]}</Text>}
          label={`${h.name} · ${dayLabel(h.at)} ${timeOf(h.at)}`}
          hint={h.text}
          onPress={() =>
            void run('open', async () => {
              if (h.roomId) await loadRoom(h.roomId)
              else if (h.threadId) set(openThread, h.threadId)
              else if (h.peerId) await openChatWith(h.peerId)
            })
          }
        />
      ))}
    </List>
  )
}

function NearbyRow({ peer, link }: { peer: LanPeer; link: LanLink | undefined }) {
  const working = read(busy) === `connect:${peer.id}`
  return (
    <Box paddingX="sm" paddingY="xs" direction="column" gap="xs">
      <Row justify="between" align="center" gap="sm">
        <Row gap="md" align="center">
          <Avatar name={peer.name} size={36} />
          <Box direction="column" minWidth={0}>
            <Text size="sm" truncate>
              {peer.name}
            </Text>
            <Text muted size="xs" truncate>
              {peer.outdated ? 'needs Knock Knock 0.3 or later' : `${peer.via === 'tailscale' ? 'Tailscale · ' : ''}${peer.ip}:${peer.port}`}
            </Text>
          </Box>
        </Row>
        {link?.state === 'outgoing' ? (
          <Button size="xs" variant="outline" onPress={() => dropLink(peer.id)}>
            Cancel knock
          </Button>
        ) : (
          <Button
            size="xs"
            tone="accent"
            disabled={!peer.online || working || peer.outdated}
            onPress={() => run(`connect:${peer.id}`, async () => set(lan, await plugin.request('peer.connect', { peerId: peer.id })))}
          >
            {working ? 'Knocking…' : 'Knock'}
          </Button>
        )}
      </Row>
      {link?.code ? <PairingCode code={link.code} state={link.state} /> : null}
    </Box>
  )
}

type InboxRow = {
  key: string
  kind: 'dm' | 'channel'
  at: number
  unread: number
  pinned: boolean
  open: () => Promise<void>
  node: (unread: number) => unknown
}

function Home({ s, colleagues }: { s: LanState; colleagues: Colleague[] }) {
  const connected = s.links.filter((l) => l.state === 'connected')
  const incoming = s.links.filter((l) => l.state === 'incoming')
  const h = read(handoffs)
  const p = read(pins)
  const filter = read(inboxFilter)
  const nearby = s.peers.filter((x) => x.online && !s.links.some((l) => l.peerId === x.id && l.state !== 'outgoing'))
  const searching = read(query).trim().length >= 2

  // One inbox, like Slack's Home: people and channels together, newest first, pinned on top.
  const rows: InboxRow[] = [
    ...connected.map((l): InboxRow => {
      const threads = h?.threads.filter((t) => t.peerId === l.peerId) ?? []
      const waiting = pendingCount(h, l.peerId)
      const at = Math.max(l.last?.at ?? 0, l.since, ...threads.map((t) => t.updatedAt))
      const status = l.online ? presenceLine(l.presence) : 'Away'
      const preview = l.last ? `${l.last.from === 'me' ? 'You: ' : ''}${l.last.text}` : null
      const clash = s.collisions.find((c) => c.peerId === l.peerId)
      const hint = waiting ? `${waiting} handoff${waiting > 1 ? 's' : ''} waiting for you` : clash ? collisionText(clash) : (preview ?? status ?? 'Say hi')
      return {
        key: `dm:${l.peerId}`,
        kind: 'dm',
        at,
        unread: l.unread + waiting,
        pinned: !!p[l.peerId],
        open: () => openChatWith(l.peerId),
        node: (unread) => (
          <SidebarRow
            key={l.peerId}
            prefix={<Avatar name={l.name} size={36} />}
            label={l.name}
            hint={hint}
            time={at}
            unread={unread}
            bold={unread > 0}
            pinned={!!p[l.peerId]}
            onPress={() => void run('open', () => openChatWith(l.peerId))}
          />
        )
      }
    }),
    ...s.rooms.map((r): InboxRow => {
      const last = r.messages[0]
      return {
        key: `room:${r.id}`,
        kind: 'channel',
        at: last?.at ?? r.createdAt,
        unread: r.unread,
        pinned: false,
        open: () => loadRoom(r.id),
        node: (unread) => (
          <SidebarRow
            key={r.id}
            prefix={<ChannelTile />}
            label={slug(r.name)}
            hint={last ? `${last.mine ? 'You' : last.author}: ${last.text}` : `${r.members.length + 1} members`}
            time={last?.at ?? r.createdAt}
            unread={unread}
            bold={unread > 0}
            onPress={() => void run('room', () => loadRoom(r.id))}
          />
        )
      }
    })
  ].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.at - a.at)
  const unreadRows = rows.filter((r) => r.unread > 0)
  const shown = rows.filter((r) =>
    filter === 'unread' ? r.unread > 0 : filter === 'dms' ? r.kind === 'dm' : filter === 'channels' ? r.kind === 'channel' : true
  )
  const markAllRead = () =>
    run('readall', async () => {
      let next: LanState | null = null
      for (const l of connected.filter((x) => x.unread)) next = await plugin.request('chat.read', { peerId: l.peerId })
      for (const r of s.rooms.filter((x) => x.unread)) next = await plugin.request('room.read', { roomId: r.id })
      if (next) set(lan, next)
    })
  const chip = (value: typeof filter, label: string) => (
    <Button key={value} size="xs" variant={filter === value ? 'solid' : 'ghost'} onPress={() => set(inboxFilter, value)}>
      {label}
    </Button>
  )

  return (
    <Stack gap="lg">
      <Stack gap="md">
        <Row justify="between" align="center">
          <Row gap="sm" align="center">
            <Avatar name={s.me.name} size={32} />
            <Text weight="semibold" truncate>
              {s.me.name}
            </Text>
          </Row>
          <Row gap="none" align="center">
            <IconButton
              icon="refresh"
              label="Look for people nearby again"
              size="sm"
              variant="ghost"
              disabled={read(busy) === 'refresh'}
              onPress={() => run('refresh', async () => set(lan, await plugin.request('peers.refresh')))}
            />
            <Button size="sm" variant={read(newChannel) ? 'solid' : 'outline'} icon="add" onPress={() => set(newChannel, !read(newChannel))}>
              New channel
            </Button>
          </Row>
        </Row>
        <StatusLine s={s} />
        <Input
          type="search"
          label="Search chats, handoffs, notes and rooms"
          labelHidden
          placeholder="Search messages, handoffs and notes"
          value={read(query)}
          onChange={(v) => void runSearch(v).catch(() => {})}
        />
      </Stack>
      {read(newChannel) ? (
        <Section title="NEW CHANNEL">
          <Box paddingX="sm">
            <NewChannelForm colleagues={colleagues} onDone={() => set(newChannel, false)} />
          </Box>
        </Section>
      ) : null}
      {searching ? (
        <SearchResults />
      ) : (
        <>
          {s.me.error ? <NoticeLine text={s.me.error} /> : null}
          {read(handoffs)?.agentTools.error ? <NoticeLine text={read(handoffs)!.agentTools.error!} /> : null}
          {s.me.notice ? (
            <NoticeLine text={s.me.notice} action="Got it" onAction={() => void run('notice', async () => set(lan, await plugin.request('notice.dismiss')))} />
          ) : null}
          <ErrorLine />
          {incoming.length ? (
            <Section title="KNOCKING">
              {incoming.map((l) => (
                <KnockRow key={l.peerId} l={l} />
              ))}
            </Section>
          ) : null}

          <Stack gap="sm">
            <Row justify="between" align="center">
              <Toolbar label="Filter conversations" gap="none">
                {chip('all', 'All')}
                {chip('unread', unreadRows.length ? `Unread ${unreadRows.length}` : 'Unread')}
                {chip('dms', 'DMs')}
                {chip('channels', 'Channels')}
              </Toolbar>
              {unreadRows.length ? (
                <Button size="xs" variant="ghost" icon="check" onPress={() => void markAllRead()}>
                  Mark all read
                </Button>
              ) : null}
            </Row>
            {shown.length ? (
              <Section>
                <List label="Conversations">{shown.map((r) => r.node(r.unread) as never)}</List>
              </Section>
            ) : (
              <Box padding="md" align="center" radius="lg" background="muted">
                <Text muted size="sm">
                  {filter === 'unread'
                    ? "You're all caught up."
                    : filter === 'channels'
                      ? 'No channels yet. Use New channel to start one.'
                      : 'No one yet. Knock on someone nearby; once they let you in, they show up here.'}
                </Text>
              </Box>
            )}
          </Stack>

          <Section
            title="PEOPLE NEARBY"
            note={
              nearby.length ? (
                <Text muted size="xs">
                  {`${nearby.length} on this Wi-Fi`}
                </Text>
              ) : null
            }
          >
            {nearby.length ? (
              nearby.map((x) => <NearbyRow key={x.id} peer={x} link={s.links.find((l) => l.peerId === x.id)} />)
            ) : (
              <Row gap="xs" align="center">
                <Spinner label="Looking for Orca on this Wi-Fi" labelHidden />
                <Text muted size="sm">
                  Looking for Orca on this Wi-Fi…
                </Text>
              </Row>
            )}
            <Collapsible title="Connect by address or invite code">
              <Stack gap="sm">
                <InviteBox invite={s.me.invite ?? null} />
                <Row gap="xs" align="end">
                  <Box grow>
                    <Input
                      label="Their address or invite code"
                      placeholder="192.168.1.20 or an invite code"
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
                  Your address: {s.me.ips.length ? s.me.ips.map((ip) => `${ip}:${s.me.port ?? '-'}`).join(', ') : 'no network'}. Both laptops need Knock Knock
                  enabled. Guest and office Wi-Fi often block devices from seeing each other; a phone hotspot or Tailscale works around it. If macOS asks to
                  allow incoming connections for Orca, choose Allow.
                </Text>
              </Stack>
            </Collapsible>
          </Section>
        </>
      )}
    </Stack>
  )
}

// ---- one conversation, Slack style --------------------------------------------------------------

type Item = { at: number; key: string; msg?: ChatMessage; thread?: HandoffThread }

/** Tomorrow at this hour, local time. */
function tomorrowAt(hour: number): number {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  d.setHours(hour, 0, 0, 0)
  return d.getTime()
}

function remindMe(peerId: string, m: ChatMessage, due: number) {
  const text = m.file ? `File: ${m.file.name}` : m.text.split('\n')[0].slice(0, 200)
  return run('remind', async () => {
    set(lan, await plugin.request('reminder.add', { text, due, peerId, messageId: m.id }))
    set(actionsFor, null)
  })
}

const TICK: Record<NonNullable<ChatMessage['status']>, string> = { queued: 'queued', sent: 'sent', read: 'seen' }

function MessageBody({ m, name, peerId, v5 }: { m: ChatMessage; name: string; peerId: string; v5: boolean }) {
  const mine = m.from === 'me'
  const open = read(actionsFor) === m.id
  if (m.deleted) {
    return (
      <Text muted size="sm">
        <Text muted size="sm">
          This message was deleted.
        </Text>
      </Text>
    )
  }
  return (
    <Stack gap="xs">
      {m.replyTo ? (
        <Box border radius="sm" paddingX="sm" paddingY="xs" background="muted">
          <Text muted size="xs" truncate>
            {m.replyTo.from === 'me' ? 'You' : name}: {m.replyTo.text}
          </Text>
        </Box>
      ) : null}
      {m.code ? (
        <CodeView code={m.text} language={m.code.language} label={m.code.language} maxHeight="md" lineNumbers />
      ) : m.file ? (
        <Box border radius="md" padding="sm">
          <FileLine f={m.file} />
        </Box>
      ) : (
        <Text size="sm">
          {m.text}
          {m.edited ? (
            <Text muted size="xs">
              {' '}
              (edited)
            </Text>
          ) : null}
        </Text>
      )}
      <ReactionRow id={m.id} reactions={m.reactions} onReact={(e) => react(peerId, m.id, e)} />
      {open ? (
        <Row gap="xs" wrap>
          <Button
            size="xs"
            variant="ghost"
            onPress={() => {
              set(replyTo, { id: m.id, text: m.file ? `File: ${m.file.name}` : m.text.split('\n')[0].slice(0, 120), from: m.from })
              set(editing, null)
              set(actionsFor, null)
              if (read(mode) !== 'code') set(mode, 'message')
            }}
          >
            Reply
          </Button>
          {v5 ? (
            <Button size="xs" variant="ghost" onPress={() => set(reacting, read(reacting) === m.id ? null : m.id)}>
              React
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
          <Button size="xs" variant="ghost" onPress={() => remindMe(peerId, m, Date.now() + 3600000)}>
            Remind me in 1 hour
          </Button>
          <Button size="xs" variant="ghost" onPress={() => remindMe(peerId, m, tomorrowAt(9))}>
            Tomorrow 9:00
          </Button>
          {mine && v5 ? (
            <Button
              size="xs"
              variant="ghost"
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
    </Stack>
  )
}

const MoreButton = ({ id }: { id: string }) => (
  <IconButton icon="more" label="Message actions" size="xs" variant="ghost" onPress={() => set(actionsFor, read(actionsFor) === id ? null : id)} />
)

function Composer({ peerId, name, link }: { peerId: string; name: string; link: LanLink }) {
  const m = read(mode)
  const quote = read(replyTo)
  const editId = read(editing)
  const toggle = (next: typeof m) => set(mode, m === next ? 'message' : next)
  if (m === 'handoff') {
    return (
      <Box radius="lg" padding="md" background="muted">
        <Stack gap="sm">
          <Row justify="between" align="center">
            <Text weight="semibold" size="sm">
              Hand off to {name}'s agent
            </Text>
            <Button size="xs" variant="ghost" onPress={() => set(mode, 'message')}>
              Cancel
            </Button>
          </Row>
          <Text muted size="xs">
            {name} approves it before it reaches their agent. It's marked as coming from your agent, never from {name}.
          </Text>
          <HandoffForm
            peerIds={[peerId]}
            blockedNames={link.encrypted ? [] : [name]}
            oldNames={link.pv >= 4 ? [] : [name]}
            onSent={() => set(mode, 'message')}
          />
        </Stack>
      </Box>
    )
  }
  const sending = read(busy) === 'send'
  const empty = !read(draft).trim()
  const cancelEdit = () => {
    set(editing, null)
    set(draft, '')
  }
  // One context line above the box: what this message is (reply, edit, code, question), with a way out.
  const context = editId
    ? { label: 'Editing message', body: null as string | null, close: cancelEdit }
    : quote
      ? { label: `Replying to ${quote.from === 'me' ? 'yourself' : name}`, body: quote.text, close: () => set(replyTo, null) }
      : m === 'ask'
        ? { label: `Question for ${name}'s agent`, body: `${name} approves it first, then the answer lands here`, close: () => set(mode, 'message') }
        : m === 'code'
          ? { label: 'Code snippet', body: null, close: () => set(mode, 'message') }
          : null
  return (
    <Box radius="lg" padding="sm" background="muted" direction="column" gap="xs">
      {context ? (
        <Box radius="md" paddingX="sm" paddingY="xs" background="muted">
          <Row justify="between" align="center" gap="xs">
            <Row gap="xs" align="center">
              <Text size="xs" weight="semibold">
                {context.label}
              </Text>
              {context.body ? (
                <Text size="xs" muted truncate>
                  {context.body}
                </Text>
              ) : null}
            </Row>
            <Row gap="xs" align="center">
              {m === 'code' && !editId && !quote ? (
                <Select
                  label="Language"
                  labelHidden
                  options={LANGS.map((l) => ({ value: l, label: l }))}
                  value={read(codeLang)}
                  onChange={(v) => set(codeLang, v)}
                />
              ) : null}
              <IconButton icon="close" label="Cancel" size="xs" variant="ghost" onPress={context.close} />
            </Row>
          </Row>
        </Box>
      ) : null}
      {read(attachOpen) ? (
        <Row gap="xs" align="end">
          <Box grow>
            <Input
              label="File to send"
              labelHidden
              placeholder="File path, e.g. ~/Desktop/report.pdf"
              value={read(filePath)}
              onChange={(v) => set(filePath, v)}
              onSubmit={() => void sendFile()}
            />
          </Box>
          <Button size="sm" disabled={!read(filePath).trim() || read(busy) === 'file'} onPress={() => void sendFile()}>
            {read(busy) === 'file' ? 'Sending…' : 'Send file'}
          </Button>
          <IconButton icon="close" label="Cancel file" size="xs" variant="ghost" onPress={() => set(attachOpen, false)} />
        </Row>
      ) : null}
      <Textarea
        label="Message"
        labelHidden
        rows={m === 'code' ? 8 : 2}
        placeholder={m === 'code' ? 'Paste code' : m === 'ask' ? `Ask ${name}'s agent anything` : `Message ${name}`}
        value={read(draft)}
        onChange={(v) => set(draft, v)}
        onSubmit={() => void send()}
      />
      <Row justify="between" align="center">
        <Toolbar label="Message tools" gap="none">
          <IconButton
            icon="add"
            label="Attach a file"
            tooltip={link.encrypted ? 'Attach a file' : `${name} needs Knock Knock 0.4 for files`}
            size="sm"
            variant={read(attachOpen) ? 'solid' : 'ghost'}
            disabled={!link.encrypted}
            onPress={() => set(attachOpen, !read(attachOpen))}
          />
          <IconButton icon="code" label="Code snippet" size="sm" variant={m === 'code' ? 'solid' : 'ghost'} onPress={() => toggle('code')} />
          <IconButton icon="bot" label={`Ask ${name}'s agent`} size="sm" variant={m === 'ask' ? 'solid' : 'ghost'} onPress={() => toggle('ask')} />
          <IconButton icon="rocket" label={`Hand off to ${name}'s agent`} size="sm" variant="ghost" onPress={() => set(mode, 'handoff')} />
          <IconButton
            icon="branch"
            label={`Ask ${name} to review my changes`}
            size="sm"
            variant="ghost"
            onPress={() => {
              set(mode, 'handoff')
              void prefillHandoff({
                kind: 'task',
                title: 'Review my changes',
                body: 'Please review the attached diff.\n\nFocus on: correctness, edge cases, naming.\n\nReply with what to change, or "looks good".'
              })
            }}
          />
        </Toolbar>
        <Row gap="sm" align="center">
          <Text muted size="xs">
            {link.queued ? `${link.queued} queued` : m === 'ask' ? 'Ask agent' : m === 'code' ? 'Code' : ''}
          </Text>
          <IconButton
            icon={editId ? 'check' : 'next'}
            label={sending ? 'Sending' : editId ? 'Save (Cmd+Enter)' : 'Send (Cmd+Enter)'}
            size="sm"
            variant="solid"
            disabled={empty || sending}
            onPress={() => void send()}
          />
        </Row>
      </Row>
    </Box>
  )
}

function Conversation({ s, peerId }: { s: LanState; peerId: string }) {
  const link = s.links.find((l) => l.peerId === peerId)
  const peer = s.peers.find((p) => p.id === peerId)
  const name = link?.name ?? peer?.name ?? 'Orca'
  const connected = link?.state === 'connected'
  const v5 = (link?.pv ?? 0) >= 4
  const threads = (read(handoffs)?.threads ?? []).filter((t) => t.peerId === peerId)
  const items: Item[] = [
    ...read(messages).map((m) => ({ at: m.at, key: `m:${m.id}`, msg: m })),
    ...threads.map((t) => ({ at: t.updatedAt, key: `t:${t.id}`, thread: t }))
  ].sort((a, b) => a.at - b.at)
  const limit = read(shown)
  const visible = items.slice(-limit)
  const hidden = items.length - visible.length
  const divider = read(newFrom)
  const pinned = !!read(pins)[peerId]
  const pres = link?.presence
  const working = pres?.agents?.filter((a) => a.state === 'working').length ?? 0
  const status = [presenceLine(pres) ?? (link?.online ? 'Active' : 'Away'), working ? `${working} agent${working > 1 ? 's' : ''} working` : null]
    .filter(Boolean)
    .join(' · ')
  const open = read(details)
  return (
    <Box height="100%" direction="column" gap="sm">
      <Box shrink={false} direction="column" gap="sm">
        <ViewHeader
          onBack={() => void run('back', closeChat)}
          lead={<Avatar name={name} size={36} />}
          title={name}
          subtitle={status}
          actions={
            <>
              <IconButton
                icon="star"
                label={pinned ? `Unpin ${name}` : `Pin ${name}`}
                size="sm"
                variant={pinned ? 'solid' : 'ghost'}
                onPress={() => set(pins, { ...read(pins), [peerId]: !pinned })}
              />
              <IconButton icon="settings" label="Details" size="sm" variant={open ? 'solid' : 'ghost'} onPress={() => set(details, !open)} />
            </>
          }
        />
        {open ? (
          <Section
            title="DETAILS"
            note={
              <Button size="xs" variant="ghost" icon="download" onPress={() => run('export', () => plugin.request('export', { peerId }))}>
                Export
              </Button>
            }
          >
            <Box paddingX="sm" direction="column" gap="xs">
              <Text muted size="xs">
                {connected ? (link.encrypted ? 'End-to-end encrypted' : `Signed, not encrypted: ${name} needs Knock Knock 0.4`) : 'Not connected'}
                {connected && !v5 ? ` · reactions, edits and diffs need 0.5 on ${name}'s side` : ''}
              </Text>
              {link?.code ? <PairingCode code={link.code} state={link.state} /> : null}
              {pres?.agents?.length ? (
                <Stack gap="none">
                  {pres.agents.map((a, i) => (
                    <Text key={i} size="xs" muted>
                      {a.state === 'working' ? 'Working' : 'Idle'}: {a.title}
                      {a.repo ? ` · ${a.repo}` : ''}
                    </Text>
                  ))}
                </Stack>
              ) : null}
            </Box>
            {connected ? (
              <Box paddingX="sm">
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
              </Box>
            ) : null}
          </Section>
        ) : null}
        {s.collisions
          .filter((c) => c.peerId === peerId)
          .map((c) => (
            <Row key={c.repo} gap="xs" align="center" wrap>
              <Text size="xs" tone="warning">
                {collisionText(c)}
              </Text>
              <Button
                size="xs"
                variant="ghost"
                onPress={() => {
                  set(mode, 'message')
                  set(draft, `Heads-up: we're both editing ${c.files.slice(0, 3).join(', ')} in ${c.repo}. Want to sync before one of us commits?`)
                }}
              >
                Message them
              </Button>
              <Button
                size="xs"
                variant="ghost"
                onPress={() => {
                  set(mode, 'handoff')
                  void prefillHandoff({
                    kind: 'context',
                    title: `My changes in ${c.repo}`,
                    body: `We're both editing ${c.files.slice(0, 3).join(', ')}. Here is my uncommitted diff so your agent can work around it.`,
                    repo: c.repo
                  })
                }}
              >
                Share my diff
              </Button>
            </Row>
          ))}
        {link && link.state !== 'connected' && link.code ? <PairingCode code={link.code} state={link.state} /> : null}
        <ErrorLine />
      </Box>
      <Box grow minHeight={0} scroll="y">
        {items.length ? (
          <Stack gap="sm">
            {hidden ? (
              <Button size="xs" variant="ghost" onPress={() => set(shown, limit + PAGE)}>
                {`Show ${Math.min(PAGE, hidden)} earlier`}
              </Button>
            ) : null}
            {visible.map((it, i) => {
              const prev = visible[i - 1]
              const newDay = !prev || dayLabel(prev.at) !== dayLabel(it.at)
              const isNew = !!divider && it.msg?.id === divider
              const author = it.thread ? `agent:${it.thread.direction}` : it.msg!.from
              const prevAuthor = prev ? (prev.thread ? `agent:${prev.thread.direction}` : prev.msg!.from) : null
              const compact = !newDay && !isNew && !it.thread && !prev?.thread && prevAuthor === author && it.at - prev!.at < 5 * 60000
              return (
                <Stack key={it.key} gap="sm">
                  {newDay ? <Divider label={dayLabel(it.at)} /> : null}
                  {isNew ? <Divider label="New" highlight /> : null}
                  {it.thread ? (
                    <MessageRow
                      name={it.thread.direction === 'out' ? 'Your agent' : `${name}'s agent`}
                      at={it.thread.createdAt}
                      bot
                      meta={it.thread.direction === 'out' ? `to ${name}` : undefined}
                    >
                      <ThreadCard t={it.thread} />
                    </MessageRow>
                  ) : (
                    <MessageRow
                      name={it.msg!.from === 'me' ? s.me.name : name}
                      at={it.msg!.at}
                      compact={compact}
                      meta={it.msg!.from === 'me' && it.msg!.status ? TICK[it.msg!.status] : undefined}
                      actions={<MoreButton id={it.msg!.id} />}
                    >
                      <MessageBody m={it.msg!} name={name} peerId={peerId} v5={v5 && connected} />
                    </MessageRow>
                  )}
                </Stack>
              )
            })}
          </Stack>
        ) : (
          <Section>
            <EmptyLine>
              This is the very beginning of your messages with {name}. Say hi, share some code, ask their agent something, or hand it a task.
            </EmptyLine>
          </Section>
        )}
      </Box>
      <Box shrink={false} direction="column" gap="xs">
        {connected && link ? (
          <Composer peerId={peerId} name={name} link={link} />
        ) : (
          <Text muted size="sm">
            Not connected. Go back and press Knock to talk again.
          </Text>
        )}
        {!connected && link ? (
          <Button
            size="xs"
            variant="ghost"
            onPress={() =>
              run('drop', async () => {
                await dropLink(peerId)
                await closeChat()
              })
            }
          >
            Remove {name}
          </Button>
        ) : null}
      </Box>
    </Box>
  )
}

export default function Panel() {
  const s = read(lan)
  if (!s) return <Spinner label="Starting Knock Knock" />
  const threadId = read(openThread)
  if (threadId) return <ThreadView threadId={threadId} />
  const roomId = read(openRoom)
  if (roomId) return <RoomView roomId={roomId} meName={s.me.name} />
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
  const current: 'chats' | 'board' | 'history' = read(tab) === 'history' || read(tab) === 'board' ? (read(tab) as 'board' | 'history') : 'chats'
  return (
    <Stack gap="lg">
      <Segmented
        label="Knock Knock"
        value={current}
        options={[
          { value: 'chats', label: 'Home', count: attention },
          { value: 'board', label: 'Tasks', count: doing },
          { value: 'history', label: 'Activity' }
        ]}
        onChange={(v) => {
          set(tab, v)
          if (v === 'history') void loadHistory().catch(() => {})
        }}
      />
      {current === 'chats' ? <Home s={s} colleagues={colleagues} /> : null}
      {current === 'board' ? (
        <Stack gap="lg">
          {colleagues.length > 1 ? (
            <Row justify="end">
              <Button size="sm" variant={read(groupOpen) ? 'solid' : 'outline'} icon="add" onPress={() => set(groupOpen, !read(groupOpen))}>
                Group handoff
              </Button>
            </Row>
          ) : null}
          {colleagues.length > 1 && read(groupOpen) ? <GroupHandoff colleagues={colleagues} /> : null}
          <Board onOpen={(id) => void run('open', () => openChatWith(id))} />
        </Stack>
      ) : null}
      {current === 'history' ? (
        <Stack gap="lg">
          {s.extras ? <PendingCard x={s.extras} /> : null}
          {s.digest ? <DigestCard d={s.digest} /> : null}
          <HistoryTab colleagues={colleagues} />
        </Stack>
      ) : null}
    </Stack>
  )
}
