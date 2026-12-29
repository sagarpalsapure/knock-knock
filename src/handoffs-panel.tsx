// Handoffs inside the conversation: a card per thread in the colleague's timeline (deliver,
// reply, close right there), the handoff composer, group handoffs, settings and shared notes for a
// colleague, the full thread view, and the History tab.
import {
  atom,
  Badge,
  Box,
  Button,
  Checkbox,
  CodeView,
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
export const worktrees = atom<LocalWorktree[] | null>(null)
export const templates = atom<HandoffTemplate[] | null>(null)
const templatePick = atom('templatePick', 'none')
const templateName = atom('templateName', '')
const diffFrom = atom('diffFrom', 'none')
/** Worktree picked to apply a diff, per message id. */
const applyTo = atom<Record<string, string>>({})
/** Reaction picker open for this message or card. */
export const reacting = atom<string | null>(null)
const shareSession = atom('shareSession', '')
export const REACTIONS = ['👍', '✅', '👀', '❤️', '😂', '🎉', '🙏']

export type Colleague = { peerId: string; name: string; online: boolean; encrypted: boolean; pv?: number }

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

export async function loadWorktrees(): Promise<void> {
  try {
    set(worktrees, await plugin.request('worktrees.get', undefined, { timeoutMs: 30000 }))
  } catch {
    set(worktrees, [])
  }
}

export async function loadTemplates(): Promise<void> {
  set(templates, await plugin.request('templates.get'))
}

export async function loadNotes(peerId: string): Promise<void> {
  const list = await plugin.request('notes.get', { peerId })
  set(notes, { ...read(notes), [peerId]: list })
}

export async function loadHistory(): Promise<void> {
  const peerId = read(historyPeer) === 'all' ? null : read(historyPeer)
  set(historyRows, await plugin.request('history.get', { peerId }))
}

export const isSnoozed = (t: HandoffThread) => !!t.snoozedUntil && t.snoozedUntil > Date.now()
export const pendingCount = (s: HandoffState | null, peerId?: string) =>
  s ? s.threads.filter((t) => t.status === 'pending' && !isSnoozed(t) && (!peerId || t.peerId === peerId)).length : 0

const clock = (at: number) => new Date(at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })

/** Reaction chips, plus the picker when it's open for `id`. */
export function ReactionRow({ id, reactions, onReact }: { id: string; reactions?: Reactions; onReact: (emoji: string) => void }) {
  const entries = Object.entries(reactions ?? {}).filter(([, who]) => who.length)
  const open = read(reacting) === id
  if (!entries.length && !open) return null
  return (
    <Row gap="xs" wrap align="center">
      {entries.map(([emoji, who]) => (
        <Button key={emoji} size="xs" variant={who.includes('me') ? 'solid' : 'outline'} onPress={() => onReact(emoji)}>
          {`${emoji} ${who.length}`}
        </Button>
      ))}
      {open
        ? REACTIONS.filter((e) => !entries.some(([x]) => x === e)).map((e) => (
            <Button
              key={e}
              size="xs"
              variant="ghost"
              onPress={() => {
                set(reacting, null)
                onReact(e)
              }}
            >
              {e}
            </Button>
          ))
        : null}
    </Row>
  )
}

const reactThread = (t: HandoffThread, emoji: string) => run(`react:${t.id}`, () => plugin.request('react', { peerId: t.peerId, threadId: t.id, emoji }))

const PROGRESS_TEXT: Record<HandoffProgress, string> = { todo: 'To do', doing: 'In progress', done: 'Done' }
const progressTone: Record<HandoffProgress, 'neutral' | 'warning' | 'success'> = { todo: 'neutral', doing: 'warning', done: 'success' }

function ProgressControls({ t }: { t: HandoffThread }) {
  const cur = t.progress ?? 'todo'
  if (t.direction === 'out') {
    return t.progress ? (
      <Text size="xs" muted>
        Their progress: <Badge tone={progressTone[t.progress]}>{PROGRESS_TEXT[t.progress]}</Badge>
        {t.progressNote ? ` ${t.progressNote}` : ''}
      </Text>
    ) : null
  }
  return (
    <Row gap="xs" align="center" wrap>
      <Text size="xs" muted>
        Progress
      </Text>
      {(['todo', 'doing', 'done'] as HandoffProgress[]).map((p) => (
        <Button
          key={p}
          size="xs"
          variant={cur === p ? 'solid' : 'ghost'}
          tone={cur === p ? progressTone[p] === 'neutral' ? undefined : progressTone[p] : undefined}
          onPress={() => run(`progress:${t.id}`, async () => set(handoffs, await plugin.request('handoff.progress', { threadId: t.id, progress: p })))}
        >
          {PROGRESS_TEXT[p]}
        </Button>
      ))}
      {t.progressNote ? (
        <Text size="xs" muted>
          {t.progressNote}
        </Text>
      ) : null}
    </Row>
  )
}

function DiffBlock({ t, m }: { t: HandoffThread; m: HandoffMessage }) {
  const d = m.diff!
  const wts = read(worktrees)
  const options = (wts ?? []).map((w) => ({ value: w.path, label: `${w.name}${w.branch ? ` · ${w.branch}` : ''}` }))
  const chosen = read(applyTo)[m.id] ?? options[0]?.value
  const files = (d.text.match(/^diff --git /gm) ?? []).length
  return (
    <Stack gap="xs">
      <CodeView code={d.text} language="diff" label={`${d.repo} · ${d.branch} · ${files} file${files === 1 ? '' : 's'}`} maxHeight="sm" />
      {m.from === 'them' ? (
        d.applied ? (
          <Text size="xs" tone="success">
            ✓ {d.applied}
          </Text>
        ) : wts === null ? (
          <Button size="xs" variant="outline" icon="branch" onPress={() => void loadWorktrees()}>
            Apply to my worktree…
          </Button>
        ) : options.length ? (
          <Row gap="xs" align="end">
            <Box grow>
              <Select label="Apply in" options={options} value={chosen} onChange={(v) => set(applyTo, { ...read(applyTo), [m.id]: v })} />
            </Box>
            <Button
              size="sm"
              icon="branch"
              disabled={!chosen || read(busy) === `apply:${m.id}`}
              onPress={() =>
                run(`apply:${m.id}`, async () => set(handoffs, await plugin.request('handoff.applyDiff', { threadId: t.id, messageId: m.id, path: chosen! }, { timeoutMs: 60000 })))
              }
            >
              {read(busy) === `apply:${m.id}` ? 'Applying…' : 'Apply'}
            </Button>
          </Row>
        ) : (
          <Text size="xs" muted>
            No Orca worktrees found to apply it in.
          </Text>
        )
      ) : null}
    </Stack>
  )
}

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
  if (t.queued) return <Badge tone="warning">⏳ Queued</Badge>
  if (t.status === 'pending' && isSnoozed(t)) return <Badge tone="neutral">{`⏰ Snoozed till ${clock(t.snoozedUntil!)}`}</Badge>
  if (t.autoAnswered && t.status === 'delivered') return <Badge tone="success">Auto-answered</Badge>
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
      <Row gap="xs" align="center">
        <Text size="xs" muted>
          ⏰ Snooze
        </Text>
        <Button size="xs" variant="ghost" onPress={() => snooze(t, Date.now() + 3600 * 1000)}>
          1 hour
        </Button>
        <Button size="xs" variant="ghost" onPress={() => snooze(t, Date.now() + 3 * 3600 * 1000)}>
          3 hours
        </Button>
        <Button size="xs" variant="ghost" onPress={() => snooze(t, tomorrowNine())}>
          Tomorrow 9:00
        </Button>
      </Row>
    </Stack>
  )
}

function tomorrowNine(): number {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  d.setHours(9, 0, 0, 0)
  return d.getTime()
}
const snooze = (t: HandoffThread, until: number | null) =>
  run(`snooze:${t.id}`, async () => set(handoffs, await plugin.request('handoff.snooze', { threadId: t.id, until })))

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
        {first?.diff ? <DiffBlock t={t} m={first} /> : null}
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
              {m.diff ? <DiffBlock t={t} m={m} /> : null}
            </Stack>
          </Box>
        ))}
        {t.kind === 'task' && (t.wasDelivered || t.direction === 'out') && t.status !== 'declined' && t.status !== 'failed' ? <ProgressControls t={t} /> : null}
        <ReactionRow id={`t:${t.id}`} reactions={t.reactions} onReact={(e) => reactThread(t, e)} />
        {isSnoozed(t) ? (
          <Row gap="xs" align="center">
            <Text size="xs" muted>
              Snoozed until {clock(t.snoozedUntil!)}
            </Text>
            <Button size="xs" variant="ghost" onPress={() => snooze(t, null)}>
              Wake now
            </Button>
          </Row>
        ) : null}
        {t.error ? (
          <Text tone="warning" size="xs">
            {t.error}
          </Text>
        ) : null}
        {t.status === 'pending' && fresh.length && !isSnoozed(t) ? <DeliverControls t={t} /> : null}
        {replying ? <ReplyBox t={t} /> : null}
        {open && !replying && t.status !== 'pending' ? (
          <Row gap="xs" wrap>
            <Button size="xs" variant="ghost" icon="edit" onPress={() => set(replies, { ...read(replies), [t.id]: '' })}>
              Reply
            </Button>
            <Button size="xs" variant="ghost" onPress={() => set(reacting, read(reacting) === `t:${t.id}` ? null : `t:${t.id}`)}>
              😀 React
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
export function HandoffForm({
  peerIds,
  blockedNames,
  oldNames = [],
  onSent
}: {
  peerIds: string[]
  blockedNames: string[]
  /** Colleagues before 0.5: can't take diffs. */
  oldNames?: string[]
  onSent?: () => void
}) {
  const hasFiles = !!read(sendFiles).trim()
  const withDiff = read(diffFrom) !== 'none'
  const blocked = [...new Set([...(hasFiles ? blockedNames : []), ...(withDiff ? oldNames : [])])]
  const tpls = read(templates)
  const wts = read(worktrees)
  return (
    <Stack gap="xs">
      <Row gap="xs" align="end">
        <Box grow>
          <Select
            label="Start from a template"
            options={[{ value: 'none', label: tpls ? 'Blank' : 'Loading templates…' }, ...(tpls ?? []).map((t) => ({ value: t.id, label: `${t.builtIn ? '' : '★ '}${t.name}` }))]}
            value={read(templatePick)}
            onChange={(v) => {
              set(templatePick, v)
              const t = (read(templates) ?? []).find((x) => x.id === v)
              if (t) {
                set(sendKind, t.kind)
                set(sendTitle, t.title)
                set(sendBody, t.body)
              }
            }}
          />
        </Box>
        {(tpls ?? []).some((t) => t.id === read(templatePick) && !t.builtIn) ? (
          <IconButton
            icon="delete"
            label="Delete this template"
            size="sm"
            variant="ghost"
            onPress={() =>
              run('tpl', async () => {
                set(templates, await plugin.request('templates.delete', { id: read(templatePick) }))
                set(templatePick, 'none')
              })
            }
          />
        ) : null}
      </Row>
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
      <Select
        label="Attach my uncommitted changes (diff)"
        options={[
          { value: 'none', label: wts === null ? 'No diff (open to load your worktrees)' : 'No diff' },
          ...(wts ?? []).map((w) => ({ value: w.path, label: `${w.name}${w.branch ? ` · ${w.branch}` : ''}` }))
        ]}
        value={read(diffFrom)}
        onChange={(v) => set(diffFrom, v)}
      />
      {wts === null ? (
        <Button size="xs" variant="ghost" icon="branch" onPress={() => void loadWorktrees()}>
          Load my worktrees
        </Button>
      ) : null}
      {blocked.length ? (
        <Text tone="warning" size="xs">
          {blocked.join(', ')} need a newer Knock Knock for {hasFiles && withDiff ? 'files and diffs' : hasFiles ? 'files (0.4)' : 'diffs (0.5)'}.
        </Text>
      ) : null}
      <Collapsible title="Save as a template">
        <Row gap="xs" align="end">
          <Box grow>
            <Input label="Template name" placeholder="e.g. Release checklist" value={read(templateName)} onChange={(v) => set(templateName, v)} />
          </Box>
          <Button
            size="sm"
            variant="outline"
            disabled={!read(templateName).trim() || !read(sendBody).trim()}
            onPress={() =>
              run('tpl', async () => {
                set(templates, await plugin.request('templates.save', { name: read(templateName), kind: read(sendKind), title: read(sendTitle), body: read(sendBody) }))
                set(templateName, '')
              })
            }
          >
            Save
          </Button>
        </Row>
      </Collapsible>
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
                  {
                    peerIds,
                    kind: read(sendKind),
                    title: read(sendTitle),
                    body: read(sendBody),
                    files: read(sendFiles),
                    ...(read(diffFrom) !== 'none' ? { diffFrom: read(diffFrom) } : {})
                  },
                  { timeoutMs: 120000 }
                )
              )
              set(sendTitle, '')
              set(sendBody, '')
              set(sendFiles, '')
              set(diffFrom, 'none')
              set(templatePick, 'none')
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
          oldNames={colleagues.filter((c) => ticked[c.peerId] && (c.pv ?? 0) < 4).map((c) => c.name)}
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
      <Collapsible title="Share a session's context" description={`One of your sessions writes a summary of what it's doing and sends it to ${name}`}>
        <ShareContext peerId={peerId} name={name} />
      </Collapsible>
      <Collapsible title="Settings" description="Handoff permission, auto-answer and connection">
        <Stack gap="xs">
          <Switch
            label={`Let ${name}'s agent send me handoffs`}
            checked={allow}
            onChange={(v) => run('prefs', async () => set(handoffs, await plugin.request('handoff.prefs', { peerId, allow: v })))}
          />
          <AutoAnswer peerId={peerId} name={name} />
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

function sessionOptions() {
  return (read(agents)?.agents ?? []).filter((a) => a.kind === 'chat').map((a) => ({ value: a.sessionId, label: `${a.title}${a.workspace ? ` · ${a.workspace}` : ''}` }))
}

function ShareContext({ peerId, name }: { peerId: string; name: string }) {
  const options = sessionOptions()
  const chosen = read(shareSession) || options[0]?.value || ''
  if (!read(agents)) {
    return (
      <Button size="xs" variant="outline" icon="agent" onPress={() => void loadAgents()}>
        Load my sessions
      </Button>
    )
  }
  return (
    <Stack gap="xs">
      <Select label="Which session" options={options} value={chosen || undefined} placeholder="Pick a chat session" onChange={(v) => set(shareSession, v)} />
      <Row>
        <Button
          size="sm"
          icon="agent"
          disabled={!chosen || read(busy) === 'share'}
          onPress={() => run('share', () => plugin.request('handoff.shareContext', { peerId, sessionId: chosen }, { timeoutMs: 45000 }))}
        >
          {read(busy) === 'share' ? 'Asking…' : `Ask it to brief ${name}`}
        </Button>
      </Row>
      <Text muted size="xs">
        The session gets your request, writes the summary, and sends it with knock_share_context. You'll see it here as a context handoff.
      </Text>
    </Stack>
  )
}

/** Off unless turned on: their agent's questions go straight to one of your sessions, read-only. */
function AutoAnswer({ peerId, name }: { peerId: string; name: string }) {
  const cur = read(handoffs)?.prefs[peerId]?.autoAnswer ?? null
  const options = sessionOptions()
  const save = (autoAnswer: { sessionId: string; title: string } | null) =>
    run('prefs', async () => set(handoffs, await plugin.request('handoff.prefs', { peerId, autoAnswer })))
  return (
    <Stack gap="xs">
      <Switch
        label={`Auto-answer ${name}'s questions`}
        checked={!!cur}
        onChange={(v) => {
          if (!v) return void save(null)
          if (!read(agents)) void loadAgents()
          const first = options[0]
          if (first) void save({ sessionId: first.value, title: first.label })
        }}
      />
      {cur || (read(agents) && !options.length) ? (
        <Select
          label="Answering session"
          options={options}
          value={cur?.sessionId}
          placeholder="Pick a chat session"
          onChange={(v) => void save({ sessionId: v, title: options.find((o) => o.value === v)?.label ?? 'Session' })}
        />
      ) : null}
      <Text muted size="xs">
        Only questions, never tasks. The session is told to answer from what it knows and not to change anything. Off by default.
      </Text>
    </Stack>
  )
}

const BOARD_COLS: { key: HandoffProgress; title: string }[] = [
  { key: 'todo', title: '📥 To do' },
  { key: 'doing', title: '🔧 In progress' },
  { key: 'done', title: '✅ Done' }
]

/** Task handoffs, both ways, by progress. */
export function Board({ onOpen }: { onOpen: (peerId: string) => void }) {
  const s = read(handoffs)
  const tasks = (s?.threads ?? []).filter((t) => t.kind === 'task' && t.status !== 'declined' && t.status !== 'failed')
  const col = (t: HandoffThread): HandoffProgress => (t.status === 'closed' ? 'done' : (t.progress ?? 'todo'))
  if (!tasks.length) {
    return (
      <Text muted size="sm">
        No tasks yet. Hand a colleague's agent a task (or get one) and it shows here, moving from To do to Done as their agent reports progress.
      </Text>
    )
  }
  return (
    <Stack gap="md">
      {BOARD_COLS.map((c) => {
        const list = tasks.filter((t) => col(t) === c.key)
        return (
          <Stack key={c.key} gap="xs">
            <Row justify="between" align="center">
              <Heading level={3}>{c.title}</Heading>
              <Badge tone={c.key === 'done' ? 'success' : c.key === 'doing' ? 'warning' : 'neutral'}>{String(list.length)}</Badge>
            </Row>
            {list.length ? (
              list.slice(0, c.key === 'done' ? 15 : 50).map((t) => (
                <Box key={t.id} border radius="md" padding="sm">
                  <Stack gap="xs">
                    <Row justify="between" align="center" gap="xs">
                      <Text weight="semibold" truncate>
                        {t.title}
                      </Text>
                      {statusBadge(t)}
                    </Row>
                    <Text muted size="xs">
                      {t.direction === 'out' ? `You → ${t.peerName}` : `${t.peerName} → you`} · <RelativeTime at={t.updatedAt} muted />
                      {t.progressNote ? ` · ${t.progressNote}` : ''}
                    </Text>
                    <Row gap="xs" wrap>
                      {t.direction === 'in' && t.wasDelivered && t.status !== 'closed'
                        ? BOARD_COLS.filter((x) => x.key !== c.key).map((x) => (
                            <Button
                              key={x.key}
                              size="xs"
                              variant="ghost"
                              onPress={() => run(`progress:${t.id}`, async () => set(handoffs, await plugin.request('handoff.progress', { threadId: t.id, progress: x.key })))}
                            >
                              {`→ ${PROGRESS_TEXT[x.key]}`}
                            </Button>
                          ))
                        : null}
                      <Button size="xs" variant="ghost" icon="next" onPress={() => onOpen(t.peerId)}>
                        Open chat
                      </Button>
                    </Row>
                  </Stack>
                </Box>
              ))
            ) : (
              <Text muted size="xs">
                Nothing here.
              </Text>
            )}
          </Stack>
        )
      })}
      <Text muted size="xs">
        Agents move their own cards with knock_progress; you can move tasks you were given.
      </Text>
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
        <Row gap="xs" align="center">
          {statusBadge(t)}
          <IconButton
            icon="download"
            label="Export as Markdown"
            size="sm"
            variant="ghost"
            onPress={() => run('export', () => plugin.request('export', { threadId: t.id }))}
          />
        </Row>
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
                {m.diff ? <DiffBlock t={t} m={m} /> : null}
              </Stack>
            </Box>
          ))}
        </Stack>
      </Box>
      {t.kind === 'task' ? <ProgressControls t={t} /> : null}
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
  file_received: '📎 You received a file',
  progress: '📋 You updated progress',
  they_progress: '📋 They updated progress',
  diff_applied: '🔀 You applied their diff',
  auto_answered: '🤖 Auto-answered their question'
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
