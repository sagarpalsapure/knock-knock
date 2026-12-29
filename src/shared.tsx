// State and helpers both panel files use.
import { atom, Badge, Box, Button, Callout, IconButton, ListItem, read, Row, Separator, set, Text } from 'orca'

export const error = atom<string | null>(null)
export const busy = atom<string | null>(null)

export function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** Runs a panel action, marking it busy and showing its error. */
export async function run(key: string, fn: () => Promise<unknown>): Promise<void> {
  set(busy, key)
  set(error, null)
  try {
    await fn()
  } catch (e) {
    set(error, message(e))
  } finally {
    set(busy, null)
  }
}

export function ErrorLine() {
  const e = read(error)
  if (!e) return null
  return (
    <Callout tone="warning" icon="warning">
      <Row justify="between" align="center">
        <Text size="sm">{e}</Text>
        <IconButton icon="close" label="Dismiss" size="xs" variant="ghost" onPress={() => set(error, null)} />
      </Row>
    </Callout>
  )
}

// ---- Slack-style building blocks ---------------------------------------------------------------

/** Initials on a quiet tile; agents get an accent tile. */
export function Avatar({ name, size = 32, bot = false }: { name: string; size?: number; bot?: boolean }) {
  const clean = name.replace(/\(.*?\)/g, '').trim() || name
  const initials = bot
    ? 'AI'
    : clean
        .split(/\s+/)
        .map((w) => w[0])
        .join('')
        .slice(0, 2)
        .toUpperCase()
  return (
    <Box width={size} height={size} radius="md" background={bot ? 'accent' : 'card'} border align="center" justify="center" shrink={false}>
      <Text weight="semibold" size={size > 28 ? 'sm' : 'xs'}>
        {initials}
      </Text>
    </Box>
  )
}

/** Inbox-style time: "14:05" today, "Yesterday", then "28 Dec". */
export function shortWhen(at: number): string {
  const label = dayLabel(at)
  if (label === 'Today') return timeOf(at)
  if (label === 'Yesterday') return label
  return new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short' })
}

export const timeOf = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

/** "Today", "Yesterday", "Monday, 28 December". */
export function dayLabel(at: number): string {
  const d = new Date(at)
  const today = new Date()
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((start(today) - start(d)) / 86400000)
  if (diff === 0) return 'Today'
  if (diff === 1) return 'Yesterday'
  return d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })
}

/** A centred day (or "New") line between messages. */
export function Divider({ label, highlight }: { label: string; highlight?: boolean }) {
  return (
    <Row gap="xs" align="center">
      <Box grow>
        <Separator />
      </Box>
      {highlight ? (
        <Badge tone="neutral">{label}</Badge>
      ) : (
        <Box border radius="full" paddingX="sm">
          <Text size="xs" weight="medium">
            {label}
          </Text>
        </Box>
      )}
      <Box grow>
        <Separator />
      </Box>
    </Row>
  )
}

/**
 * One message the Slack way: avatar, bold name and time, then the content. `compact` continues the
 * previous message from the same person (no avatar or name, just the content under it).
 */
export function MessageRow({
  name,
  at,
  compact,
  bot,
  meta,
  actions,
  children
}: {
  name: string
  at: number
  compact?: boolean
  bot?: boolean
  meta?: string
  actions?: unknown
  children?: unknown
}) {
  return (
    <Row gap="sm" align="start">
      {compact ? <Box width={32} shrink={false} /> : <Avatar name={name} bot={bot} />}
      <Box grow direction="column" gap="xs" minWidth={0}>
        {compact ? null : (
          <Row gap="xs" align="center" justify="between">
            <Row gap="xs" align="center">
              <Text weight="semibold" size="sm" truncate>
                {name}
              </Text>
              {bot ? <Badge tone="neutral">AGENT</Badge> : null}
              <Text muted size="xs">
                {timeOf(at)}
                {meta ? ` · ${meta}` : ''}
              </Text>
            </Row>
            {actions as never}
          </Row>
        )}
        {compact ? (
          <Row gap="xs" align="start" justify="between">
            <Box grow minWidth={0}>
              {children as never}
            </Box>
            {actions as never}
          </Row>
        ) : (
          (children as never)
        )}
        {compact && meta ? (
          <Text muted size="xs">
            {meta}
          </Text>
        ) : null}
      </Box>
    </Row>
  )
}

/** One inbox row: avatar, name and last line on the left; time and unread count on the right. */
export function SidebarRow({
  label,
  prefix,
  hint,
  time,
  unread,
  bold,
  pinned,
  onPress
}: {
  label: string
  prefix: unknown
  hint?: string | null
  time?: number | null
  unread?: number
  bold?: boolean
  pinned?: boolean
  onPress: () => void
}) {
  return (
    <ListItem onPress={onPress}>
      <Box paddingY="xs">
        <Row gap="md" align="center" justify="between">
          <Row gap="md" align="center">
            {prefix as never}
            <Box direction="column" minWidth={0}>
              <Row gap="xs" align="center">
                <Text weight={bold ? 'semibold' : 'medium'} size="sm" truncate>
                  {label}
                </Text>
                {pinned ? (
                  <Text muted size="xs">
                    pinned
                  </Text>
                ) : null}
              </Row>
              {hint ? (
                <Text muted={!bold} size="xs" truncate>
                  {hint}
                </Text>
              ) : null}
            </Box>
          </Row>
          <Box direction="column" align="end" gap="xs" shrink={false}>
            {time ? (
              <Text muted size="xs">
                {shortWhen(time)}
              </Text>
            ) : null}
            {unread ? <Badge tone="accent">{unread > 99 ? '99+' : String(unread)}</Badge> : null}
          </Box>
        </Row>
      </Box>
    </ListItem>
  )
}

// ---- one look everywhere: grey sections, inner cards, one header for sub-screens ----------------

/** A section on its own grey surface, with a small caps title and an optional right-side note. */
export function Section({ title, note, children }: { title?: string; note?: unknown; children?: unknown }) {
  return (
    <Box radius="lg" padding="md" background="muted" direction="column" gap="sm">
      {title || note ? (
        <Row justify="between" align="center">
          <Box paddingX="sm">
            <Text size="xs" weight="semibold" muted>
              {title}
            </Text>
          </Box>
          {note as never}
        </Row>
      ) : null}
      {children as never}
    </Box>
  )
}

/** A card inside a section (a task, a handoff message): the dark surface on the grey one. */
export function Item({ children, highlight }: { children?: unknown; highlight?: boolean }) {
  return (
    <Box radius="md" padding="md" background="card" border={highlight ? 'accent' : true} direction="column" gap="sm">
      {children as never}
    </Box>
  )
}

/** Quiet text for an empty section. */
export function EmptyLine({ children }: { children?: unknown }) {
  return (
    <Box paddingX="sm" paddingY="xs">
      <Text muted size="sm">
        {children as never}
      </Text>
    </Box>
  )
}

/** The "#" tile a channel uses where a person has an avatar. */
export function ChannelTile({ size = 36 }: { size?: number }) {
  return (
    <Box width={size} height={size} radius="md" background="card" border align="center" justify="center" shrink={false}>
      <Text weight="semibold" muted>
        #
      </Text>
    </Box>
  )
}

/** The top of a conversation, channel or thread: back, picture, title and status, actions. */
export function ViewHeader({
  onBack,
  backLabel = 'Back',
  lead,
  title,
  subtitle,
  actions
}: {
  onBack: () => void
  backLabel?: string
  lead?: unknown
  title: string
  subtitle?: string | null
  actions?: unknown
}) {
  return (
    <Row justify="between" align="center" gap="sm">
      <Row gap="sm" align="center">
        <IconButton icon="collapse" label={backLabel} size="sm" variant="ghost" onPress={onBack} />
        {lead as never}
        <Box direction="column" minWidth={0}>
          <Text weight="semibold" truncate>
            {title}
          </Text>
          {subtitle ? (
            <Text muted size="xs" truncate>
              {subtitle}
            </Text>
          ) : null}
        </Box>
      </Row>
      {actions ? (
        <Row gap="none" align="center">
          {actions as never}
        </Row>
      ) : null}
    </Row>
  )
}

/** A modern segmented control: one rounded grey track, the chosen segment a raised pill, counts as badges. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange
}: {
  label: string
  value: T
  options: { value: T; label: string; count?: number }[]
  onChange: (v: T) => void
}) {
  return (
    <Box radius="md" padding="xs" background="muted" columns={options.length as 2 | 3 | 4} gap="xs">
      {options.map((o) => {
        const on = o.value === value
        return (
          <Box key={o.value} radius="sm" background={on ? 'card' : 'none'} border={on} direction="row" align="center" justify="center" gap="xs">
            <Button size="xs" variant="ghost" tooltip={`${label}: ${o.label}`} onPress={() => onChange(o.value)}>
              {o.label}
            </Button>
            {o.count ? (
              <Text size="xs" weight="semibold" muted>
                {o.count > 99 ? '99+' : String(o.count)}
              </Text>
            ) : null}
          </Box>
        )
      })}
    </Box>
  )
}
