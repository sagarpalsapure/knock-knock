// Team rooms in the panel: the list on the home screen, a form to start one, and the room itself.
import { atom, Badge, Box, Button, Checkbox, Collapsible, Heading, IconButton, Input, plugin, read, RelativeTime, Row, set, Stack, Text, Textarea } from 'orca'
import { busy, ErrorLine, run } from './shared'

export const openRoom = atom<string | null>('openRoom', null)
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

export function RoomsSection({ rooms, colleagues }: { rooms: Room[]; colleagues: Mate[] }) {
  const ticked = read(newMembers)
  const picked = colleagues.filter((c) => ticked[c.peerId])
  const old = picked.filter((c) => (c.pv ?? 0) < 4)
  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Heading level={3}>Team rooms</Heading>
        {rooms.length ? <Badge tone="neutral">{String(rooms.length)}</Badge> : null}
      </Row>
      {rooms.map((r) => (
        <Box key={r.id} border={r.unread ? 'accent' : true} radius="md" padding="sm">
          <Stack gap="xs">
            <Row justify="between" align="center">
              <Text weight="semibold" truncate>
                👥 {r.name}
              </Text>
              {r.messages[0] ? <RelativeTime at={r.messages[0].at} muted /> : null}
            </Row>
            <Text muted size="sm" truncate>
              {r.messages[0] ? `${r.messages[0].mine ? 'You' : r.messages[0].author}: ${r.messages[0].text}` : `${r.members.length + 1} people · say hi`}
            </Text>
            <Row justify="between" align="center">
              <Row gap="xs">
                {r.unread ? <Badge tone="accent">{`${r.unread} new`}</Badge> : null}
                <Text muted size="xs">
                  {r.hub === 'me' ? 'You host it' : `Hosted by ${r.hubName}`}
                </Text>
              </Row>
              <Button size="sm" icon="next" onPress={() => run('room', () => loadRoom(r.id))}>
                Open room
              </Button>
            </Row>
          </Stack>
        </Box>
      ))}
      {colleagues.length ? (
        <Collapsible title="Start a room" description="A group chat with colleagues you're connected to; your laptop relays it">
          <Stack gap="xs">
            <Input label="Room name" placeholder="e.g. Payments squad" value={read(newName)} onChange={(v) => set(newName, v)} />
            {colleagues.map((c) => (
              <Checkbox
                key={c.peerId}
                label={c.name}
                description={(c.pv ?? 0) < 4 ? 'needs Knock Knock 0.5' : c.online ? undefined : 'offline: gets it when back'}
                checked={!!ticked[c.peerId]}
                onChange={(v) => set(newMembers, { ...read(newMembers), [c.peerId]: v })}
              />
            ))}
            {old.length ? (
              <Text tone="warning" size="xs">
                {old.map((c) => c.name).join(', ')} need Knock Knock 0.5 for rooms.
              </Text>
            ) : null}
            <Row justify="end">
              <Button
                size="sm"
                tone="accent"
                disabled={!read(newName).trim() || !picked.length || old.length > 0 || read(busy) === 'room.create'}
                onPress={() =>
                  run('room.create', async () => {
                    await plugin.request('room.create', { name: read(newName), peerIds: picked.map((c) => c.peerId) })
                    set(newName, '')
                    set(newMembers, {})
                  })
                }
              >
                Create room
              </Button>
            </Row>
            <Text muted size="xs">
              Members only need a connection with you: you're the hub that passes messages on. If you leave, the room closes.
            </Text>
          </Stack>
        </Collapsible>
      ) : (
        <Text muted size="sm">
          Connect with colleagues first, then start a room with them.
        </Text>
      )}
    </Stack>
  )
}

export function RoomView({ roomId }: { roomId: string }) {
  const r = read(room)
  if (!r || r.id !== roomId) {
    return (
      <Stack gap="sm">
        <Button size="sm" variant="ghost" icon="collapse" onPress={() => run('room', closeRoom)}>
          Back
        </Button>
        <Text muted>Loading room…</Text>
      </Stack>
    )
  }
  const send = () =>
    run('room.send', async () => {
      const next = await plugin.request('room.send', { roomId, text: read(roomDraft) })
      if (next) set(room, next)
      set(roomDraft, '')
    })
  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Row gap="xs" align="center">
          <IconButton icon="collapse" label="Back to chats" size="sm" variant="ghost" onPress={() => run('room', closeRoom)} />
          <Heading level={3}>👥 {r.name}</Heading>
        </Row>
        <IconButton icon="download" label="Export as Markdown" size="sm" variant="ghost" onPress={() => run('export', () => plugin.request('export', { roomId }))} />
      </Row>
      <Text muted size="xs">
        {r.hub === 'me' ? 'You' : r.hubName} (hub), {r.members.filter((m) => m.peerId !== r.hub).map((m) => m.name).join(', ')}
        {r.hub === 'me' ? '' : `. Messages are relayed by ${r.hubName}.`}
      </Text>
      <ErrorLine />
      <Box border radius="md" padding="sm" maxHeight={520} scroll="y" background="muted">
        {r.messages.length ? (
          <Stack gap="sm">
            {r.messages.slice(-80).map((m) => (
              <Box key={m.id} direction="column" align={m.mine ? 'end' : 'start'}>
                <Box padding="sm" radius="md" background={m.mine ? 'accent' : 'card'} maxWidth="85%">
                  <Text size="sm">{m.text}</Text>
                </Box>
                <Text muted size="xs">
                  {m.mine ? 'You' : m.author} · <RelativeTime at={m.at} muted />
                </Text>
              </Box>
            ))}
          </Stack>
        ) : (
          <Text muted size="sm">
            Nothing yet. Everyone in the room sees what you write here.
          </Text>
        )}
      </Box>
      <Textarea label="Message the room" labelHidden rows={3} placeholder={`Message ${r.name} (Enter to send)`} value={read(roomDraft)} onChange={(v) => set(roomDraft, v)} onSubmit={() => void send()} />
      <Row justify="between">
        <Button
          size="xs"
          variant="ghost"
          tone="danger"
          onPress={() =>
            run('room.leave', async () => {
              await plugin.request('room.leave', { roomId })
              await closeRoom()
            })
          }
        >
          {r.hub === 'me' ? 'Close room' : 'Leave room'}
        </Button>
        <Button size="sm" icon="next" disabled={!read(roomDraft).trim() || read(busy) === 'room.send'} onPress={() => void send()}>
          Send
        </Button>
      </Row>
    </Stack>
  )
}
