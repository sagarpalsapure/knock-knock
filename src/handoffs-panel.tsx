// Handoffs tab, thread view, and the per-colleague handoff + shared notes section.
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Checkbox,
  Collapsible,
  EmptyState,
  Heading,
  IconButton,
  Input,
  List,
  ListItem,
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
const replyDraft = atom('replyDraft', '')
const notes = atom<Record<string, SharedNote[]>>({})
const noteDraft = atom('noteDraft', '')
const sendKind = atom<HandoffKind>('sendKind', 'context')
const sendTitle = atom('sendTitle', '')
const sendBody = atom('sendBody', '')
const sendFiles = atom('sendFiles', '')
/** Colleagues ticked in the group form. */
const sendTo = atom<Record<string, boolean>>('sendTo', {})
export const historyRows = atom<HistoryEvent[] | null>(null)
const historyPeer = atom('historyPeer', 'all')

export type Colleague = { peerId: string; name: string; online: boolean; encrypted: boolean }

const KIND_OPTIONS = [
  { value: 'context', label: 'Context: background to keep in mind' },
  { value: 'task', label: 'Task: please do this' },
  { value: 'question', label: 'Question: please answer' },
  { value: 'update', label: 'Update: status news' }
]

export async function loadHistory(): Promise<void> {
  const peerId = read(historyPeer) === 'all' ? null : read(historyPeer)
  set(historyRows, await plugin.request('history.get', { peerId }))
}

export function FileLine({ f }: { f: FileRef }) {
  return (
    <Row justify="between" align="center" gap="xs">
      <Text size="sm" truncate>
        📎 {f.name} <Text muted size="xs">{formatSize(f.size)}</Text>
      </Text>
      {f.path ? (
        <Button size="xs" variant="ghost" icon="folder" onPress={() => run('reveal', () => plugin.request('file.reveal', { path: f.path! }))}>
          Show in Finder
        </Button>
      ) : null}
    </Row>
  )
}

export function formatSize(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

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

export const pendingCount = (s: HandoffState | null) => (s ? s.threads.filter((t) => t.status === 'pending').length : 0)

function statusBadge(t: HandoffThread) {
  if (t.status === 'pending') return <Badge tone="accent">Needs you</Badge>
  if (t.status === 'failed') return <Badge tone="danger">Not sent</Badge>
  if (t.status === 'declined') return <Badge tone="neutral">Declined</Badge>
  if (t.status === 'closed') return <Badge tone="neutral">Closed</Badge>
  if (t.direction === 'in') return <Badge tone="success">Delivered</Badge>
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
          label="Deliver to"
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
          {working ? 'Delivering…' : 'Deliver'}
        </Button>
        <Button
          size="sm"
          variant="outline"
          onPress={() => run(`dismiss:${t.id}`, async () => set(handoffs, await plugin.request('handoff.dismiss', { threadId: t.id })))}
        >
          {t.direction === 'in' && !t.wasDelivered ? 'Decline' : 'Not now'}
        </Button>
        <Button size="sm" variant="ghost" onPress={() => set(openThread, t.id)}>
          Open
        </Button>
      </Row>
    </Stack>
  )
}

function PendingCard({ t }: { t: HandoffThread }) {
  const fresh = t.messages.filter((m) => m.from === 'them' && !m.delivered && !m.dismissed)
  const isReply = t.direction === 'out'
  return (
    <Box border="accent" radius="md" padding="sm">
      <Stack gap="xs">
        <Row justify="between" align="center">
          <Text weight="semibold" truncate>
            {t.title}
          </Text>
          <Badge tone={kindTone[t.kind]}>{t.kind}</Badge>
        </Row>
        <Text muted size="xs">
          {isReply ? `Reply from ${t.peerName}'s agent` : `From ${t.peerName}'s agent`} · <RelativeTime at={t.updatedAt} muted />
        </Text>
        <Box padding="sm" radius="sm" background="muted" maxHeight={220} scroll="y">
          <Markdown content={fresh.map((m) => m.body).join('\n\n---\n\n') || '(no new text)'} />
        </Box>
        {fresh.flatMap((m) => m.files ?? []).map((f, i) => (
          <FileLine key={`f-${i}`} f={f} />
        ))}
        {t.group?.others.length ? (
          <Text muted size="xs">
            Also sent to {t.group.others.join(', ')}
          </Text>
        ) : null}
        {t.error ? (
          <Text tone="warning" size="xs">
            {t.error}
          </Text>
        ) : null}
        <DeliverControls t={t} />
      </Stack>
    </Box>
  )
}

export function HandoffsTab({ colleagues }: { colleagues: Colleague[] }) {
  const s = read(handoffs)
  if (!s) return <Text muted>Loading handoffs…</Text>
  const pending = s.threads.filter((t) => t.status === 'pending')
  const rest = s.threads.filter((t) => t.status !== 'pending')
  return (
    <Stack gap="md">
      <ErrorLine />
      {s.agentTools.error ? (
        <Callout tone="warning" icon="warning" title="Agent tools are off">
          <Text size="sm">{s.agentTools.error}</Text>
        </Callout>
      ) : null}
      {pending.length ? (
        <Stack gap="sm">
          <Text weight="medium">Waiting for you</Text>
          {pending.map((t) => (
            <PendingCard key={t.id} t={t} />
          ))}
        </Stack>
      ) : null}
      {rest.length ? (
        <List label="Threads">
          {rest.map((t) => (
            <ListItem
              key={t.id}
              title={t.title}
              description={`${t.direction === 'out' ? 'To' : 'From'} ${t.peerName} · ${t.kind} · ${t.messages.length} message${t.messages.length === 1 ? '' : 's'}`}
              icon={t.direction === 'out' ? 'upload' : 'download'}
              onPress={() => set(openThread, t.id)}
            />
          ))}
        </List>
      ) : null}
      {colleagues.length ? (
        <Collapsible title="New handoff" description="Send a task, context or files to one colleague or several">
          <SendHandoffForm colleagues={colleagues} />
        </Collapsible>
      ) : null}
      {!s.threads.length ? (
        <EmptyState
          icon="agent"
          title="No handoffs yet"
          description="Ask your Claude to hand a task or context to a colleague (it has knock_send), or send one yourself from a colleague's chat."
        />
      ) : null}
      <Collapsible title="How handoffs work" description="Your colleague stays in control">
        <Stack gap="xs">
          <Text size="sm">
            Claude sessions you start in Orca get Knock Knock tools: knock_send, knock_reply, knock_read_thread, knock_notes,
            knock_history. Ask yours to "hand this to Asha's Claude with full context", "send the spec to everyone", or "what did
            Ravi hand me this week?".
          </Text>
          <Text size="sm">
            Nothing reaches anyone's agent until that person picks a session and presses Deliver. Every delivery is labelled as
            coming from your colleague's agent, never from its own user.
          </Text>
          <Text muted size="xs">
            Sessions started before Knock Knock 0.2 was installed don't have the tools yet: start a new session. Replies to your
            handoffs and follow-ups in threads you approved go straight to the same session; switch that off in Settings → Plugins
            → Knock Knock.
          </Text>
        </Stack>
      </Collapsible>
    </Stack>
  )
}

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
          <IconButton icon="collapse" label="Back" size="sm" variant="ghost" onPress={() => set(openThread, null)} />
          <Heading level={3}>{t.title}</Heading>
        </Row>
        {statusBadge(t)}
      </Row>
      <Text muted size="xs">
        {t.direction === 'out' ? `You → ${t.peerName}` : `${t.peerName} → you`} · {t.kind} · {t.id}
        {t.origin?.title ? ` · your session: ${t.origin.title}` : ''}
      </Text>
      {t.group?.others.length ? (
        <Text muted size="xs">
          Group handoff · also sent to {t.group.others.join(', ')}
        </Text>
      ) : null}
      <ErrorLine />
      {t.status === 'pending' ? <DeliverControls t={t} /> : null}
      <Box border radius="md" padding="sm" maxHeight={420} scroll="y" background="muted">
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
      {open ? (
        <Stack gap="xs">
          <Textarea
            label="Reply yourself"
            labelHidden
            rows={3}
            placeholder={`Reply to ${t.peerName} in this thread`}
            value={read(replyDraft)}
            onChange={(v) => set(replyDraft, v)}
          />
          <Row justify="between">
            <Button
              size="xs"
              variant="ghost"
              tone="danger"
              onPress={() => run('close', async () => set(handoffs, await plugin.request('handoff.close', { threadId: t.id })))}
            >
              Close thread
            </Button>
            <Button
              size="sm"
              icon="next"
              disabled={!read(replyDraft).trim() || read(busy) === 'reply'}
              onPress={() =>
                run('reply', async () => {
                  set(handoffs, await plugin.request('handoff.reply', { threadId: t.id, body: read(replyDraft) }))
                  set(replyDraft, '')
                })
              }
            >
              Send reply
            </Button>
          </Row>
        </Stack>
      ) : null}
    </Stack>
  )
}

/** Inside a colleague's chat: handoff permission, a send form, and the shared notes. */
export function ColleagueTools({ peerId, name, encrypted }: { peerId: string; name: string; encrypted: boolean }) {
  const s = read(handoffs)
  const allow = s?.prefs[peerId]?.allow !== false
  const list = read(notes)[peerId] ?? []
  return (
    <Stack gap="sm">
      <Switch
        label={`Let ${name}'s agent send me handoffs`}
        checked={allow}
        onChange={(v) => run('prefs', async () => set(handoffs, await plugin.request('handoff.prefs', { peerId, allow: v })))}
      />
      <Collapsible title="Shared notes" description={`${list.length} note${list.length === 1 ? '' : 's'}: decisions and status you and ${name} both keep`}>
        <Stack gap="xs">
          {list.length ? (
            <Box maxHeight={220} scroll="y">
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
              Nothing yet. Both your agents can read and add notes (knock_notes, knock_add_note).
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
      <Collapsible title="Send a handoff" description={`Give ${name}'s agent a task, context or files yourself`}>
        <SendHandoffForm colleagues={[{ peerId, name, online: true, encrypted }]} fixed={peerId} />
      </Collapsible>
    </Stack>
  )
}

/** Send form: one fixed colleague (in a chat) or a pick of several (Handoffs tab). */
function SendHandoffForm({ colleagues, fixed }: { colleagues: Colleague[]; fixed?: string }) {
  const ticked = read(sendTo)
  const peerIds = fixed ? [fixed] : colleagues.filter((c) => ticked[c.peerId]).map((c) => c.peerId)
  const hasFiles = !!read(sendFiles).trim()
  const blocked = hasFiles ? colleagues.filter((c) => peerIds.includes(c.peerId) && !c.encrypted).map((c) => c.name) : []
  return (
    <Stack gap="xs">
      {fixed ? null : (
        <Stack gap="xs">
          <Row justify="between" align="center">
            <Text size="sm" weight="medium">
              To
            </Text>
            <Button
              size="xs"
              variant="ghost"
              onPress={() => {
                const all = peerIds.length === colleagues.length
                set(sendTo, all ? {} : Object.fromEntries(colleagues.map((c) => [c.peerId, true])))
              }}
            >
              {peerIds.length === colleagues.length ? 'None' : 'Everyone'}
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
        </Stack>
      )}
      <Select label="Type" options={KIND_OPTIONS} value={read(sendKind)} onChange={(v) => set(sendKind, v as HandoffKind)} />
      <Input label="Title" value={read(sendTitle)} onChange={(v) => set(sendTitle, v)} />
      <Textarea label="Details (Markdown; put code in ``` blocks)" rows={4} value={read(sendBody)} onChange={(v) => set(sendBody, v)} />
      <Textarea
        label="Attach files (optional)"
        rows={2}
        placeholder={'One path per line, e.g. ~/Desktop/spec.pdf'}
        value={read(sendFiles)}
        onChange={(v) => set(sendFiles, v)}
      />
      {blocked.length ? (
        <Text tone="warning" size="xs">
          {blocked.join(', ')} need Knock Knock 0.4 to receive files.
        </Text>
      ) : null}
      <Button
        size="sm"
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
            if (!fixed) set(sendTo, {})
          })
        }
      >
        {read(busy) === 'handoff' ? 'Sending…' : peerIds.length > 1 ? `Send to ${peerIds.length} colleagues` : 'Send handoff'}
      </Button>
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
          { key: 'when', label: 'When' },
          { key: 'who', label: 'Colleague' },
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
