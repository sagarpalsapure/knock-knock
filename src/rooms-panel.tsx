// Team rooms in the panel: the list on the home screen, a form to start one, and the room itself.
import { atom, Box, Button, Checkbox, IconButton, Input, plugin, read, Row, set, Stack, Text, Textarea } from 'orca'
import { busy, ChannelTile, dayLabel, Divider, EmptyLine, ErrorLine, MessageRow, run, Section, ViewHeader } from './shared'

/** Slack-style channel name: "Payments squad" → payments-squad. */
export const slug = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'room'

export const openRoom = atom<string | null>('openRoom', null, { persist: 'plugin' })
const room = atom<Room | null>(null)
const roomDraft = atom('roomDraft', '')
const newName = atom('roomName', '')
const newMembers = atom<Record<string, boolean>>({})

type Mate = { peerId: string; name: string; online: boolean; pv?: number }

export async function loadRoom(roomId: string): Promise<void> {
  const r = await plugin.request('room.get', { roomId })
  if (!r) {
    set(openRoom, null)
    set(room, null)
    return
  }
  set(openRoom, roomId)
  set(room, r)
  await plugin.request('room.view', { roomId })
  if (r.unread) await plugin.request('room.read', { roomId })
}

async function closeRoom() {
  set(openRoom, null)
  set(room, null)
  await plugin.request('room.view', { roomId: null })
}

/** The "new channel" form: a name and who's in it. */
export function NewChannelForm({ colleagues, onDone }: { colleagues: Mate[]; onDone: () => void }) {
  const ticked = read(newMembers)
  const picked = colleagues.filter((c) => ticked[c.peerId])
  const old = picked.filter((c) => (c.pv ?? 0) < 4)
  if (!colleagues.length) {
    return (
      <Text muted size="sm">
        Connect with someone first, then start a channel with them.
      </Text>
    )
  }
  return (
    <Stack gap="xs">
      <Input label="Channel name" placeholder="e.g. payments-squad" value={read(newName)} onChange={(v) => set(newName, v)} />
      {colleagues.map((c) => (
        <Checkbox
          key={c.peerId}
          label={c.name}
          description={(c.pv ?? 0) < 4 ? 'needs Knock Knock 0.5' : c.online ? undefined : 'offline, gets it when back'}
          checked={!!ticked[c.peerId]}
          onChange={(v) => set(newMembers, { ...read(newMembers), [c.peerId]: v })}
        />
      ))}
      {old.length ? (
        <Text tone="warning" size="xs">
          {old.map((c) => c.name).join(', ')} need Knock Knock 0.5 for channels.
        </Text>
      ) : null}
      <Row justify="between" align="center">
        <Text muted size="xs">
          Your laptop relays it; members only need you.
        </Text>
        <Row gap="xs">
          <Button size="sm" variant="ghost" onPress={onDone}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="solid"
            tone="accent"
            disabled={!read(newName).trim() || !picked.length || old.length > 0 || read(busy) === 'room.create'}
            onPress={() =>
              run('room.create', async () => {
                await plugin.request('room.create', { name: read(newName), peerIds: picked.map((c) => c.peerId) })
                set(newName, '')
                set(newMembers, {})
                onDone()
              })
            }
          >
            Create
          </Button>
        </Row>
      </Row>
    </Stack>
  )
}

export function RoomView({ roomId, meName }: { roomId: string; meName: string }) {
  const r = read(room)
  if (!r || r.id !== roomId) {
    return (
      <Stack gap="lg">
        <ViewHeader onBack={() => void run('room', closeRoom)} backLabel="Back to chats" lead={<ChannelTile />} title="Loading channel…" />
      </Stack>
    )
  }
  const send = () =>
    run('room.send', async () => {
      const next = await plugin.request('room.send', { roomId, text: read(roomDraft) })
      if (next) set(room, next)
      set(roomDraft, '')
    })
  const list = r.messages.slice(-80)
  const others = r.members.filter((m) => m.peerId !== r.hub).map((m) => m.name)
  return (
    <Box height="100%" direction="column" gap="md">
      <ViewHeader
        onBack={() => void run('room', closeRoom)}
        backLabel="Back to chats"
        lead={<ChannelTile />}
        title={slug(r.name)}
        subtitle={`${r.members.length + (r.hub === 'me' ? 1 : 0)} members · ${r.hub === 'me' ? 'you host it' : `relayed by ${r.hubName}`}`}
        actions={
          <>
            <IconButton
              icon="download"
              label="Export as Markdown"
              size="sm"
              variant="ghost"
              onPress={() => run('export', () => plugin.request('export', { roomId }))}
            />
            <IconButton
              icon="close"
              label={r.hub === 'me' ? 'Close channel' : 'Leave channel'}
              size="sm"
              variant="ghost"
              onPress={() =>
                run('room.leave', async () => {
                  await plugin.request('room.leave', { roomId })
                  await closeRoom()
                })
              }
            />
          </>
        }
      />
      <ErrorLine />
      <Box grow minHeight={0} scroll="y">
        {list.length ? (
          <Stack gap="sm">
            {list.map((m, i) => {
              const prev = list[i - 1]
              const newDay = !prev || dayLabel(prev.at) !== dayLabel(m.at)
              const compact = !newDay && !!prev && prev.author === m.author && prev.mine === m.mine && m.at - prev.at < 5 * 60000
              return (
                <Stack key={m.id} gap="sm">
                  {newDay ? <Divider label={dayLabel(m.at)} /> : null}
                  <MessageRow name={m.mine ? meName : m.author} at={m.at} compact={compact && !m.mention} meta={m.mention && !m.mine ? 'mentioned you' : undefined}>
                    {m.mention && !m.mine ? (
                      <Box padding="sm" radius="md" background="muted" border="accent">
                        <Text size="sm">{m.text}</Text>
                      </Box>
                    ) : (
                      <Text size="sm">{m.text}</Text>
                    )}
                  </MessageRow>
                </Stack>
              )
            })}
          </Stack>
        ) : (
          <Section>
            <EmptyLine>
              This is the very beginning of #{slug(r.name)} with {[r.hub === 'me' ? 'you' : r.hubName, ...others].join(', ')}.
            </EmptyLine>
          </Section>
        )}
      </Box>
      <Box shrink={false} radius="lg" padding="sm" background="muted" direction="column" gap="xs">
        <Textarea
          label="Message the channel"
          labelHidden
          rows={2}
          placeholder={`Message #${slug(r.name)}`}
          value={read(roomDraft)}
          onChange={(v) => set(roomDraft, v)}
          onSubmit={() => void send()}
        />
        <Row justify="end" align="center">
          <IconButton
            icon="next"
            label="Send (Cmd+Enter)"
            size="sm"
            variant="solid"
            disabled={!read(roomDraft).trim() || read(busy) === 'room.send'}
            onPress={() => void send()}
          />
        </Row>
      </Box>
    </Box>
  )
}
