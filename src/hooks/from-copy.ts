/**
 * The hooks of a team whose tool calls are judged from a copy (see view/location.ts). Nothing of the team's state folder is opened, for the account of its sessions
 * cannot open it: what a judgement reads comes from the copy, and what a hook writes goes below the team's drop folder. A team that has no copy is left to the
 * caller with nothing read but the marker.
 */
import { join } from 'node:path'
import type { Config } from '../config.ts'
import type { FundingDirs } from '../members/funding-dirs.ts'
import { parseInput } from '../runtime.ts'
import { paths, type Paths } from '../store.ts'
import type { Identity } from '../team/identity.ts'
import { fileFacts, pathProblem } from '../trust/ownership.ts'
import { judgedFrom } from '../view/judged.ts'
import { locateReading, type Reading } from '../view/location.ts'
import { readCopy } from '../view/read.ts'
import { guarded } from './fail-closed.ts'
import { handleHook, type HookDeps, type HookResult } from './handlers.ts'

export type CopyHook = {
  readonly event: string
  /** The paths of the state folder the session was given */
  readonly p: Paths
  /** The input of the hook, which is read only for a team that has a copy */
  readonly read: () => Promise<string>
  /** The ports of a judgement, built from the copy alone */
  readonly portsOf: (config: Config, funding: FundingDirs) => HookDeps['ports']
  readonly now: () => Date
  readonly login?: string
}

type Place = Extract<Reading, { readonly dropDir: string }>

const NOTHING: HookResult = { exitCode: 0 }

const refused = (why: string): HookResult => ({
  exitCode: 0,
  stdout: { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `scrum-harness: the guard cannot read what it judges this call by, so it is refused: ${why}` } },
})

/**
 * The paths a session of such a team writes by: every file a hook writes is below the drop folder, the log of errors too. The guard keeps the drop folder and the
 * folder of the copy from the team's agents as it keeps the stores of the state folder.
 */
export const droppedPaths = (stateDir: string, dropDir: string, viewDir: string): Paths => ({ ...paths(stateDir, dropDir), errors: join(dropDir, 'log', 'errors.log'), keptBesides: [dropDir, viewDir] })

/**
 * The name a call is judged by: the one the session was started with, else the one the product's record of the session says. The records the drop folder keeps of
 * names are written by the account of the sessions, so none is read here and none is written.
 */
function identityOf(input: Readonly<Record<string, unknown>>, sessions: HookDeps['ports']['sessions']): Identity | null {
  const sessionId = typeof input.session_id === 'string' ? input.session_id : ''
  if (sessionId === '') return null
  const given = process.env.SCRUM_NAME
  if (given) return { sessionId, name: given, pid: null }
  const { name, pid } = sessions.find(sessionId)
  return name === null ? null : { sessionId, name, pid }
}

function judge({ event, portsOf, now, login }: CopyHook, raw: string, p: Paths, { viewDir, owner }: Place): HookResult {
  const read = readCopy(viewDir, owner, (folder, owners) => pathProblem(folder, fileFacts, owners))
  if ('problem' in read) return refused(read.problem)
  const { config, fundingDirs } = read.copy
  const input = parseInput(raw)
  const ports = portsOf(config, fundingDirs)
  const deps: HookDeps = {
    p,
    config,
    now: now(),
    identity: identityOf(input, ports.sessions),
    ports,
    judged: judgedFrom(read.copy),
    spawnRefresh: () => undefined,
    spawnCheckpoint: () => undefined,
    spawnMoveRefused: () => undefined,
    ...(login === undefined ? {} : { login }),
  }
  return handleHook(event, input, deps)
}

/**
 * What a hook answers for a team that is judged from a copy, or null where the team is not, and the hook goes on as for any other. Only the judgement before a tool
 * call is made of a copy so far: the other events of such a team say nothing and write nothing.
 */
export async function hookFromCopy(hook: CopyHook): Promise<HookResult | null> {
  const place = locateReading(hook.p.viewMarker, hook.p.dir)
  if (place === null) return null
  if (hook.event !== 'PreToolUse') return NOTHING
  if ('problem' in place) return refused(place.problem)
  const raw = await hook.read().catch(() => '')
  const p = droppedPaths(hook.p.dir, place.dropDir, place.viewDir)
  return guarded(hook.event, p, () => judge(hook, raw, p, place))
}
