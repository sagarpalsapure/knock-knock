// The few Orca actions host APIs don't offer a worker (sending into a running chat agent), done
// through Orca's own `orca` CLI. Every call here is made only after the person pressed Deliver
// in the panel, or for a reply to a request this person's own agent sent.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'

export type LocalAgent = {
  sessionId: string
  kind: 'chat' | 'terminal'
  agent: string
  state: string
  title: string
  workspace: string
  repo: string
  worktreeId: string
  updatedAt: number
}

export type DeliveryTarget =
  | { type: 'session'; sessionId: string }
  /** A terminal handle or `orca_session_id:<id>` mailbox, as a launch returns it. */
  | { type: 'handle'; handle: string }
  | { type: 'new'; worktreeId: string; agent?: string }

export type Delivered = { sessionId: string | null; handle: string | null; title: string }

/** The `orca` executable: KNOCK_ORCA_CLI (tests), ORCA_CLI_COMMAND, the macOS app, else PATH. */
export function orcaCli(): string {
  const env = process.env.KNOCK_ORCA_CLI || process.env.ORCA_CLI_COMMAND
  if (env) return env
  const mac = '/Applications/Orca.app/Contents/Resources/bin/orca'
  if (process.platform === 'darwin' && existsSync(mac)) return mac
  return process.platform === 'win32' ? 'orca.exe' : 'orca'
}

function run(args: string[], timeoutMs = 30000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    execFile(orcaCli(), [...args, '--json'], { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      let json: Record<string, unknown> | null = null
      try {
        json = JSON.parse(String(stdout))
      } catch {
        // not JSON
      }
      if (json && json.ok === false) {
        const e = json.error as { message?: string; code?: string } | undefined
        return reject(new Error(e?.message?.split('\n')[0] || e?.code || 'orca refused'))
      }
      if (err && !json) return reject(new Error(`orca CLI failed: ${err.message.split('\n')[0]}`))
      resolve((json?.result as Record<string, unknown>) ?? {})
    })
  })
}

export async function listLocalAgents(): Promise<LocalAgent[]> {
  const result = await run(['agent', 'list'])
  const agents = Array.isArray(result.agents) ? (result.agents as Record<string, unknown>[]) : []
  return agents
    .filter((a) => a.hostId === 'local' || a.hostId == null)
    .map((a) => ({
      sessionId: String(a.orcaSessionId ?? ''),
      kind: a.kind === 'terminal' ? ('terminal' as const) : ('chat' as const),
      agent: String(a.agent ?? 'agent'),
      state: String(a.state ?? ''),
      title: String(a.title ?? 'Untitled session').slice(0, 120),
      workspace: String(a.workspace ?? ''),
      repo: String(a.repo ?? ''),
      worktreeId: String(a.worktreeId ?? ''),
      updatedAt: Number(a.updatedAt ?? 0)
    }))
    .filter((a) => a.sessionId)
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

/** Puts `text` in front of an agent. Returns who received it, for routing follow-ups. */
export async function deliverToAgent(target: DeliveryTarget, text: string, subject: string): Promise<Delivered> {
  if (target.type === 'new') {
    const res = await run(
      ['agent', 'launch', '--agent', target.agent || 'claude', '--worktree', target.worktreeId, '--prompt', text],
      90000
    )
    const launch = (res.launch as Record<string, unknown>) ?? res
    const outcome = (launch.outcome as Record<string, unknown>) ?? {}
    const handle = typeof outcome.handle === 'string' ? outcome.handle : null
    const sessionId =
      typeof launch.orcaSessionId === 'string'
        ? launch.orcaSessionId
        : typeof outcome.orcaSessionId === 'string'
          ? outcome.orcaSessionId
          : handle?.startsWith('orca_session_id:')
            ? handle.slice('orca_session_id:'.length)
            : null
    return { sessionId, handle, title: 'New session' }
  }
  if (target.type === 'handle') {
    await mail(target.handle, subject, text)
    return { sessionId: null, handle: target.handle, title: 'Session' }
  }
  const agents = await listLocalAgents()
  const agent = agents.find((a) => a.sessionId === target.sessionId)
  if (!agent) throw new Error('That session is no longer open in Orca.')
  if (agent.kind === 'chat') {
    await run(['agent', 'send', agent.sessionId, text])
    return { sessionId: agent.sessionId, handle: null, title: agent.title }
  }
  // Terminal agents read Orca mail at their terminal handle.
  const shown = await run(['agent', 'show', agent.sessionId])
  const places = Array.isArray(shown.places) ? (shown.places as Record<string, unknown>[]) : []
  const handle = places.map((p) => p.terminal ?? p.terminalHandle ?? p.handle).find((h) => typeof h === 'string')
  if (typeof handle !== 'string') throw new Error('Could not reach that terminal agent. Pick a chat session or a new one.')
  await mail(handle, subject, text)
  return { sessionId: agent.sessionId, handle, title: agent.title }
}

function mail(to: string, subject: string, body: string) {
  return run(['orchestration', 'send', '--to', to, '--type', 'dispatch', '--subject', subject.slice(0, 120), '--body', body])
}

/** This laptop's Orca worktrees (not archived). */
export async function listWorktrees(): Promise<{ path: string; name: string; branch: string }[]> {
  const result = await run(['worktree', 'list'])
  const list = Array.isArray(result.worktrees) ? (result.worktrees as Record<string, unknown>[]) : []
  return list
    .filter((w) => (w.hostId === 'local' || w.hostId == null) && !w.isArchived && typeof w.path === 'string' && !w.isBare)
    .map((w) => ({
      path: String(w.path),
      name: String(w.displayName ?? '') || String(w.path).split('/').pop() || 'worktree',
      branch: String(w.branch ?? '').replace(/^refs\/heads\//, '')
    }))
}
