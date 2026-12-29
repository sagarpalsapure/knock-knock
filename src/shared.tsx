// State and helpers both panel files use.
import { atom, Callout, IconButton, read, Row, set, Text } from 'orca'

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
    <Callout tone="danger" icon="error">
      <Row justify="between" align="center">
        <Text size="sm">{e}</Text>
        <IconButton icon="close" label="Dismiss" size="xs" variant="ghost" onPress={() => set(error, null)} />
      </Row>
    </Callout>
  )
}
