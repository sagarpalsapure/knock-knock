// Handoffs inside the conversation: a card per thread in the colleague's timeline (deliver,
// reply, close right there), the handoff composer, group handoffs, settings and shared notes for a
// colleague, the full thread view, and the History tab.
import {
  atom,
  Badge,
  Box,
  Button,
  Checkbox,
  Collapsible,
  Heading,
  IconButton,
  Input,
  Markdown,
  plugin,
  read,
  RelativeTime,
  Row,
  Select,
  set,
  Stack,
  Switch,
  Table,
  Text,
  Textarea
} from 'orca'
import { busy, ErrorLine, run } from './shared'

export const handoffs = atom<HandoffState | null>(null)
export const openThread = atom<string | null>('openThread', null)
const agents = atom<{ agents: LocalAgentRow[]; workspaces: { worktreeId: string; name: string }[] } | null>(null)
const agentsError = atom<string | null>(null)
/** Chosen delivery target per thread id: `session:<id>` or `new:<worktreeId>`. */
const targets = atom<Record<string, string>>({})
/** Reply drafts per thread id; a thread shows its reply box while it has an entry. */
const replies = atom<Record<string, string>>({})
const notes = atom<Record<string, SharedNote[]>>({})
const noteDraft = atom('noteDraft', '')
const sendKind = atom<HandoffKind>('sendKind', 'task')
const sendTitle = atom('sendTitle', '')
const sendBody = atom('sendBody', '')
const sendFiles = atom('sendFiles', '')
/** Colleagues ticked in the group form. */
const sendTo = atom<Record<string, boolean>>('sendTo', {})
export const historyRows = atom<HistoryEvent[] | null>(null)
const historyPeer = atom('historyPeer', 'all')

export type Colleague = { peerId: string; name: string; online: boolean; encrypted: boolean }

const KIND_OPTIONS = [
  { value: 'task', label: 'Task: please do this' },
  { value: 'context', label: 'Context: background to keep in mind' },
  { value: 'question', label: 'Question: please answer' },
  { value: 'update', label: 'Update: status news' }
]
const kindTone: Record<HandoffKind, 'accent' | 'neutral' | 'warning' | 'success'> = {
  task: 'accent',
  question: 'warning',
  context: 'neutral',
  update: 'success'
}

export async function loadAgents(): Promise<void> {
  set(agentsError, null)
  try {
    set(agents, await plugin.request('handoffs.agents', undefined, { timeoutMs: 45000 }))
  } catch (e) {
    set(agentsError, e instanceof Error ? e.message : String(e))
  }
}

export async function loadNotes(peerId: string): Promise<void> {
  const list = await plugin.request('notes.get', { peerId })
  set(notes, { ...read(notes), [peerId]: list })
}

export async function loadHistory(): Promise<void> {
  const peerId = read(historyPeer) === 'all' ? null : read(historyPeer)
  set(historyRows, await plugin.request('history.get', { peerId }))
}

export const pendingCount = (s: HandoffState | null, peerId?: string) =>
  s ? s.threads.filter((t) => t.status === 'pending' && (!peerId || t.peerId === peerId)).length : 0

export function formatSize(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

export function FileLine({ f }: { f: FileRef }) {
  return (
    <Row justify="between" align="center" gap="xs">
      <Text size="sm" truncate>
        📎 {f.name}{' '}
        <Text muted size="xs">
          {formatSize(f.size)}
        </Text>
      </Text>
      {f.path ? (
        <Button size="xs" variant="ghost" icon="folder" onPress={() => run('reveal', () => plugin.request('file.reveal', { path: f.path! }))}>
          Show in Finder
        </Button>
      ) : null}
    </Row>
  )
}

function statusBadge(t: HandoffThread) {
  if (t.status === 'pending') return <Badge tone="accent">{t.direction === 'out' ? 'New reply' : 'Needs you'}</Badge>
  if (t.status === 'failed') return <Badge tone="danger">Not sent</Badge>
  if (t.status === 'declined') return <Badge tone="neutral">Declined</Badge>
  if (t.status === 'closed') return <Badge tone="neutral">Closed</Badge>
  if (t.direction === 'in') return <Badge tone="success">With your agent</Badge>
  if (t.remote === 'replied') return <Badge tone="success">Replied</Badge>
  if (t.remote === 'delivered') return <Badge tone="success">With their agent</Badge>
  return <Badge tone="warning">Waiting for them</Badge>
}

function targetOptions(): { value: string; label: string }[] {
  const a = read(agents)
  if (!a) return []
  return [
    ...a.agents.map((x) => ({
      value: `session:${x.sessionId}`,
      label: `${x.title}${x.workspace ? ` · ${x.workspace}` : ''}${x.state === 'working' ? ' · busy' : ''}`
    })),
    ...a.workspaces.map((w) => ({ value: `new:${w.worktreeId}`, label: `＋ New Claude session in ${w.name}` }))
  ]
}

function parseTarget(v: string | undefined): HandoffTarget | null {
  if (!v) return null
  if (v.startsWith('session:')) return { type: 'session', sessionId: v.slice(8) }
  if (v.startsWith('new:')) return { type: 'new', worktreeId: v.slice(4), agent: 'claude' }
  return null
}

function DeliverControls({ t }: { t: HandoffThread }) {
  const options = targetOptions()
  const chosen = read(targets)[t.id] ?? (t.origin?.sessionId ? `session:${t.origin.sessionId}` : options[0]?.value)
  const working = read(busy) === `deliver:${t.id}`
  const err = read(agentsError)
  return (
    <Stack gap="xs">
      {err ? (
        <Text tone="danger" size="xs">
          Could not list your sessions: {err}
        </Text>
      ) : !read(agents) ? (
        <Text muted size="xs">
          Loading your sessions…
        </Text>
      ) : (
        <Select
          label="Give it to"
          options={options}
          value={chosen}
          placeholder="Pick one of your sessions"
          onChange={(v) => set(targets, { ...read(targets), [t.id]: v })}
        />
      )}
      <Row gap="xs">
        <Button
          size="sm"
          tone="accent"
          icon="next"
          disabled={!parseTarget(chosen) || working}
          onPress={() =>
            run(`deliver:${t.id}`, async () => {
              const target = parseTarget(chosen)
              if (target) set(handoffs, await plugin.request('handoff.deliver', { threadId: t.id, target }, { timeoutMs: 100000 }))
            })
          }
        >
          {working ? 'Delivering…' : 'Deliver to my agent'}
        </Button>
        <Button
          size="sm"
          variant="outline"
          onPress={() => run(`dismiss:${t.id}`, async () => set(handoffs, await plugin.request('handoff.dismiss', { threadId: t.id })))}
        >
          {t.direction === 'in' && !t.wasDelivered ? 'Decline' : 'Not now'}
        </Button>
      </Row>
    </Stack>
  )
}

function ReplyBox({ t }: { t: HandoffThread }) {
  const draft = read(replies)[t.id] ?? ''
  const close = () => {
    const next = { ...read(replies) }
    delete next[t.id]
    set(replies, next)
  }
  return (
    <Stack gap="xs">
      <Textarea
        label="Reply in this handoff"
        labelHidden
        rows={3}
        placeholder={`Reply to ${t.peerName} in "${t.title}"`}
        value={draft}
        onChange={(v) => set(replies, { ...read(replies), [t.id]: v })}
      />
      <Row gap="xs" justify="end">
        <Button size="xs" variant="ghost" onPress={close}>
          Cancel
        </Button>
        <Button
          size="sm"
          icon="next"
          disabled={!draft.trim() || read(busy) === `reply:${t.id}`}
          onPress={() =>
            run(`reply:${t.id}`, async () => {
              set(handoffs, await plugin.request('handoff.reply', { threadId: t.id, body: draft }))
              close()
            })
          }
        >
          Send reply
        </Button>
      </Row>
    </Stack>
  )
}

/** A handoff thread as a card in the conversation. */
export function ThreadCard({ t }: { t: HandoffThread }) {
  const mine = t.direction === 'out'
  const first = t.messages[0]
  const later = t.messages.slice(1)
  const fresh = t.messages.filter((m) => m.from === 'them' && !m.delivered && !m.dismissed)
  const open = t.status !== 'closed' && t.status !== 'declined' && t.status !== 'failed'
  const replying = read(replies)[t.id] !== undefined
  const who = (m: HandoffMessage) => (m.from === 'me' ? (mine ? 'You' : 'Your side') : `${t.peerName}'s agent`)
  return (
    <Box border={t.status === 'pending' ? 'accent' : true} radius="md" padding="sm" background="card">
      <Stack gap="xs">
        <Row justify="between" align="center" gap="xs">
          <Row gap="xs" align="center">
            <Badge tone={kindTone[t.kind]}>{t.kind}</Badge>
            <Text weight="semibold" truncate>
              {t.title}
            </Text>
          </Row>
          {statusBadge(t)}
        </Row>
        <Text muted size="xs">
          {mine ? `Handoff you sent to ${t.peerName}` : `Handoff from ${t.peerName}'s agent`}
          {t.group?.others.length ? ` · also to ${t.group.others.join(', ')}` : ''}
          {t.origin?.title && t.direction === 'in' ? ` · in ${t.origin.title}` : ''}
        </Text>
        <Box padding="sm" radius="sm" background="muted" maxHeight={200} scroll="y">
          <Stack gap="xs">
            <Markdown content={first?.body ?? ''} />
            {(first?.files ?? []).map((f, i) => (
              <FileLine key={`f0-${i}`} f={f} />
            ))}
          </Stack>
        </Box>
        {later.length > 2 ? (
          <Button size="xs" variant="ghost" onPress={() => set(openThread, t.id)}>
            {`${later.length - 2} earlier repl${later.length - 2 === 1 ? 'y' : 'ies'}… open the full thread`}
          </Button>
        ) : null}
        {later.slice(-2).map((m) => (
          <Box key={m.id} padding="sm" radius="sm" background={m.from === 'me' ? 'accent' : 'muted'}>
            <Stack gap="xs">
              <Text muted size="xs">
                {who(m)} · <RelativeTime at={m.at} muted />
                {m.from === 'them' && !m.delivered && !m.dismissed ? ' · new' : ''}
              </Text>
              <Markdown content={m.body} />
              {(m.files ?? []).map((f, i) => (
                <FileLine key={`${m.id}-${i}`} f={f} />
              ))}
            </Stack>
          </Box>
        ))}
        {t.error ? (
          <Text tone="warning" size="xs">
            {t.error}
          </Text>
        ) : null}
        {t.status === 'pending' && fresh.length ? <DeliverControls t={t} /> : null}
        {replying ? <ReplyBox t={t} /> : null}
        {open && !replying && t.status !== 'pending' ? (
          <Row gap="xs">
            <Button size="xs" variant="ghost" icon="edit" onPress={() => set(replies, { ...read(replies), [t.id]: '' })}>
              Reply
            </Button>
            <Button size="xs" variant="ghost" icon="expand" onPress={() => set(openThread, t.id)}>
              Full thread
            </Button>
            <Button
              size="xs"
              variant="ghost"
              tone="danger"
              onPress={() => run(`close:${t.id}`, async () => set(handoffs, await plugin.request('handoff.close', { threadId: t.id })))}
            >
              Close
            </Button>
          </Row>
        ) : null}
      </Stack>
    </Box>
  )
}

/** The handoff fields, used by the conversation composer (one colleague) and the group form. */
export function HandoffForm({ peerIds, blockedNames, onSent }: { peerIds: string[]; blockedNames: string[]; onSent?: () => void }) {
  const hasFiles = !!read(sendFiles).trim()
  const blocked = hasFiles ? blockedNames : []
  return (
    <Stack gap="xs">
      <Select label="Type" options={KIND_OPTIONS} value={read(sendKind)} onChange={(v) => set(sendKind, v as HandoffKind)} />
      <Input label="Title" placeholder="e.g. Add the refund endpoint" value={read(sendTitle)} onChange={(v) => set(sendTitle, v)} />
      <Textarea
        label="Details for their agent"
        rows={5}
        placeholder="Goal, decisions so far, files, branch, constraints. Markdown; put code in ``` blocks."
        value={read(sendBody)}
        onChange={(v) => set(sendBody, v)}
      />
      <Textarea
        label="Attach files (optional)"
        rows={2}
        placeholder="One path per line, e.g. ~/Desktop/spec.pdf"
        value={read(sendFiles)}
        onChange={(v) => set(sendFiles, v)}
      />
      {blocked.length ? (
        <Text tone="warning" size="xs">
          {blocked.join(', ')} need Knock Knock 0.4 to receive files.
        </Text>
      ) : null}
      <Row justify="end">
        <Button
          size="sm"
          tone="accent"
          icon="upload"
          disabled={!peerIds.length || !read(sendTitle).trim() || !read(sendBody).trim() || blocked.length > 0 || read(busy) === 'handoff'}
          onPress={() =>
            run('handoff', async () => {
              set(
                handoffs,
                await plugin.request(
                  'handoff.send',
                  { peerIds, kind: read(sendKind), title: read(sendTitle), body: read(sendBody), files: read(sendFiles) },
                  { timeoutMs: 120000 }
                )
              )
              set(sendTitle, '')
              set(sendBody, '')
              set(sendFiles, '')
              onSent?.()
            })
          }
        >
          {read(busy) === 'handoff' ? 'Sending…' : peerIds.length > 1 ? `Hand off to ${peerIds.length} colleagues` : 'Hand off'}
        </Button>
      </Row>
    </Stack>
  )
}

/** Home screen: one handoff to several colleagues (each gets their own thread). */
export function GroupHandoff({ colleagues }: { colleagues: Colleague[] }) {
  const ticked = read(sendTo)
  const peerIds = colleagues.filter((c) => ticked[c.peerId]).map((c) => c.peerId)
  const all = peerIds.length === colleagues.length
  return (
    <Collapsible title="Handoff to several colleagues" description="Each one gets it in their chat with you and decides on their own">
      <Stack gap="xs">
        <Row justify="between" align="center">
          <Text size="sm" weight="medium">
            To
          </Text>
          <Button size="xs" variant="ghost" onPress={() => set(sendTo, all ? {} : Object.fromEntries(colleagues.map((c) => [c.peerId, true])))}>
            {all ? 'None' : 'Everyone'}
          </Button>
        </Row>
        {colleagues.map((c) => (
          <Checkbox
            key={c.peerId}
            label={c.name}
            description={c.online ? undefined : 'offline'}
            checked={!!ticked[c.peerId]}
            onChange={(v) => set(sendTo, { ...read(sendTo), [c.peerId]: v })}
          />
        ))}
        <HandoffForm
          peerIds={peerIds}
          blockedNames={colleagues.filter((c) => ticked[c.peerId] && !c.encrypted).map((c) => c.name)}
          onSent={() => set(sendTo, {})}
        />
      </Stack>
    </Collapsible>
  )
}

/** Bottom of a conversation: handoff permission, shared notes, disconnect. */
export function PeerSettings({ peerId, name, onDisconnect }: { peerId: string; name: string; onDisconnect: () => void }) {
  const s = read(handoffs)
  const allow = s?.prefs[peerId]?.allow !== false
  const list = read(notes)[peerId] ?? []
  return (
    <Stack gap="xs">
      <Collapsible title="Shared notes" description={`${list.length} note${list.length === 1 ? '' : 's'} you and ${name} both keep; both agents can read them`}>
        <Stack gap="xs">
          {list.length ? (
            <Box maxHeight={200} scroll="y">
              <Stack gap="xs">
                {list.slice(-50).map((n) => (
                  <Text key={n.id} size="sm">
                    <Text weight="medium">{n.author === 'me' ? 'You' : n.authorName}</Text>: {n.text}
                  </Text>
                ))}
              </Stack>
            </Box>
          ) : (
            <Text muted size="sm">
              Nothing yet. Decisions, contracts, who does what.
            </Text>
          )}
          <Input
            label="Add a note"
            labelHidden
            placeholder="e.g. API contract frozen at v2; Asha owns the migration"
            value={read(noteDraft)}
            onChange={(v) => set(noteDraft, v)}
            onSubmit={() =>
              run('note', async () => {
                const next = await plugin.request('notes.add', { peerId, text: read(noteDraft) })
                set(notes, { ...read(notes), [peerId]: next })
                set(noteDraft, '')
              })
            }
          />
        </Stack>
      </Collapsible>
      <Collapsible title="Settings" description="Handoff permission and connection">
        <Stack gap="xs">
          <Switch
            label={`Let ${name}'s agent send me handoffs`}
            checked={allow}
            onChange={(v) => run('prefs', async () => set(handoffs, await plugin.request('handoff.prefs', { peerId, allow: v })))}
          />
          <Row>
            <Button size="xs" variant="ghost" tone="danger" onPress={onDisconnect}>
              Disconnect from {name}
            </Button>
          </Row>
        </Stack>
      </Collapsible>
    </Stack>
  )
}

/** Every message in a long thread. */
export function ThreadView({ threadId }: { threadId: string }) {
  const s = read(handoffs)
  const t = s?.threads.find((x) => x.id === threadId)
  if (!t) {
    return (
      <Stack gap="sm">
        <Button size="sm" variant="ghost" icon="collapse" onPress={() => set(openThread, null)}>
          Back
        </Button>
        <Text muted>This thread is gone.</Text>
      </Stack>
    )
  }
  const open = t.status !== 'closed' && t.status !== 'declined'
  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Row gap="xs" align="center">
          <IconButton icon="collapse" label={`Back to ${t.peerName}`} size="sm" variant="ghost" onPress={() => set(openThread, null)} />
          <Heading level={3}>{t.title}</Heading>
        </Row>
        {statusBadge(t)}
      </Row>
      <Text muted size="xs">
        {t.direction === 'out' ? `You → ${t.peerName}` : `${t.peerName} → you`} · {t.kind} · {t.id}
        {t.group?.others.length ? ` · also to ${t.group.others.join(', ')}` : ''}
      </Text>
      <ErrorLine />
      {t.status === 'pending' ? <DeliverControls t={t} /> : null}
      <Box border radius="md" padding="sm" maxHeight={460} scroll="y" background="muted">
        <Stack gap="sm">
          {t.messages.map((m) => (
            <Box key={m.id} padding="sm" radius="md" background={m.from === 'me' ? 'accent' : 'card'}>
              <Stack gap="xs">
                <Text muted size="xs">
                  {m.from === 'me' ? 'Your side' : `${t.peerName}'s agent`} · <RelativeTime at={m.at} muted />
                  {m.from === 'them' ? (m.delivered ? ' · delivered' : m.dismissed ? ' · not delivered' : ' · waiting') : ''}
                </Text>
                <Markdown content={m.body} />
                {(m.files ?? []).map((f, i) => (
                  <FileLine key={`${m.id}-${i}`} f={f} />
                ))}
              </Stack>
            </Box>
          ))}
        </Stack>
      </Box>
      {open ? <ReplyBox t={t} /> : null}
    </Stack>
  )
}

const HISTORY_TEXT: Record<HistoryEventKind, string> = {
  sent: '↗ You sent',
  received: '↘ You received',
  delivered: '✓ You delivered to your agent',
  they_delivered: '✓ They delivered to their agent',
  declined: '✕ You declined',
  they_declined: '✕ They declined',
  closed: 'Closed by you',
  they_closed: 'Closed by them',
  replied: '↗ You replied',
  reply_received: '↘ They replied',
  file_sent: '📎 You sent a file',
  file_received: '📎 You received a file'
}

/** Who handed off what, newest first. Double-click a row to open its thread. */
export function HistoryTab({ colleagues }: { colleagues: { peerId: string; name: string }[] }) {
  const rows = read(historyRows)
  const names = new Map<string, string>()
  for (const r of rows ?? []) names.set(r.peerId, r.peerName)
  for (const c of colleagues) names.set(c.peerId, c.name)
  const options = [{ value: 'all', label: 'Everyone' }, ...[...names].map(([value, label]) => ({ value, label }))]
  return (
    <Stack gap="sm">
      <Row justify="between" align="end" gap="xs">
        <Select
          label="Colleague"
          options={options}
          value={read(historyPeer)}
          onChange={(v) => {
            set(historyPeer, v)
            void loadHistory()
          }}
        />
        <IconButton icon="refresh" label="Refresh" size="sm" variant="ghost" onPress={() => run('history', loadHistory)} />
      </Row>
      <ErrorLine />
      <Table
        label="Handoff history"
        maxHeight="lg"
        loading={!rows}
        emptyText="Nothing yet. Handoffs, replies and files show up here."
        columns={[
          { key: 'when', label: 'When', width: 'sm' },
          { key: 'who', label: 'Colleague', width: 'sm' },
          { key: 'what', label: 'What' },
          { key: 'title', label: 'Item' }
        ]}
        rows={(rows ?? []).map((r) => ({
          key: r.id,
          cells: {
            when: { type: 'relative', at: r.at, format: 'short' },
            who: r.peerName,
            what: HISTORY_TEXT[r.event],
            title: `${r.title}${r.detail ? ` · ${r.detail}` : ''}`
          }
        }))}
        onRowAction={({ key }) => {
          const r = (rows ?? []).find((x) => x.id === key)
          if (r?.threadId && read(handoffs)?.threads.some((t) => t.id === r.threadId)) set(openThread, r.threadId)
        }}
      />
      <Text muted size="xs">
        Double-click a row to open its thread. Your agent can read this too (knock_history).
      </Text>
    </Stack>
  )
}
