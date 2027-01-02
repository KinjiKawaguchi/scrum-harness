/**
 * The hooks of a team whose tool calls are judged from a copy (see view/location.ts). Nothing of the team's state folder is opened, for the account of its sessions
 * cannot open it: what a hook reads of the configuration comes from the copy, and what it writes goes below the team's drop folder. A team that has no copy is left
 * to the caller with nothing read but the marker.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Config } from '../config.ts'
import type { FundingDirs } from '../members/funding-dirs.ts'
import { parseInput } from '../runtime.ts'
import { dropFolders, paths, type Paths } from '../store.ts'
import { resolveIdentity, type Identity } from '../team/identity.ts'
import { fileFacts, pathProblem } from '../trust/ownership.ts'
import { judgedFrom } from '../view/judged.ts'
import { locateReading, type Reading } from '../view/location.ts'
import { readCopy } from '../view/read.ts'
import { guarded, logFailure } from './fail-closed.ts'
import { handleDroppedEvent, handleHook, type HookDeps, type HookInput, type HookResult } from './handlers.ts'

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
export const droppedPaths = (stateDir: string, dropDir: string, viewDir: string): Paths => ({
  ...paths(stateDir, dropDir),
  ...dropFolders(dropDir),
  errors: join(dropDir, 'log', 'errors.log'),
  keptBesides: [dropDir, viewDir],
})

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

const copyOf = ({ viewDir, owner }: Place): ReturnType<typeof readCopy> => readCopy(viewDir, owner, (folder, owners) => pathProblem(folder, fileFacts, owners))

type Read = Extract<ReturnType<typeof readCopy>, { readonly copy: unknown }>['copy']

function depsOf({ portsOf, now, login }: CopyHook, p: Paths, copy: Read, identify: (sessions: HookDeps['ports']['sessions'], at: Date) => Identity | null): HookDeps {
  const ports = portsOf(copy.config, copy.fundingDirs)
  const at = now()
  return {
    p,
    config: copy.config,
    now: at,
    identity: identify(ports.sessions, at),
    ports,
    judged: judgedFrom(copy),
    spawnRefresh: () => undefined,
    spawnCheckpoint: () => undefined,
    spawnMoveRefused: () => undefined,
    ...(login === undefined ? {} : { login }),
  }
}

function judge(hook: CopyHook, raw: string, p: Paths, place: Place): HookResult {
  const read = copyOf(place)
  if ('problem' in read) return refused(read.problem)
  const input = parseInput(raw)
  return handleHook(hook.event, input, depsOf(hook, p, read.copy, (sessions) => identityOf(input, sessions)))
}

/** A team judged from a copy, for what is not the judgement before a call: where its sessions write, and what the copy holds. */
export type DroppedTeam = { readonly p: Paths; readonly copy: Read }

/**
 * Null where the team is not judged from a copy. `unusable` where it is and there is nothing to go by, or nowhere to write: the drop folder is made when the machine
 * is set up, and no hook makes it.
 */
export function droppedTeam(given: Paths): DroppedTeam | 'unusable' | null {
  const place = locateReading(given.viewMarker, given.dir)
  if (place === null) return null
  if ('problem' in place) return 'unusable'
  const p = droppedPaths(given.dir, place.dropDir, place.viewDir)
  if (!existsSync(p.dropDir)) return 'unusable'
  const read = copyOf(place)
  if (!('problem' in read)) return { p, copy: read.copy }
  logFailure(p, 'view', new Error(read.problem))
  return 'unusable'
}

/**
 * An event other than the judgement before a call. No judgement reads the name it goes by, so the record of names that the drop folder keeps may give it. A failure
 * is logged and stops nothing.
 */
function attend(hook: CopyHook, input: HookInput, { p, copy }: DroppedTeam): HookResult {
  try {
    const sessionId = typeof input.session_id === 'string' ? input.session_id : ''
    const deps = depsOf(hook, p, copy, (sessions, at) => (sessionId === '' ? null : resolveIdentity(p, sessionId, at, copy.config, sessions)))
    return handleDroppedEvent(hook.event, input, deps)
  } catch (error) {
    logFailure(p, `hook ${hook.event}`, error)
    return NOTHING
  }
}

async function judgeFromCopy(hook: CopyHook): Promise<HookResult | null> {
  const place = locateReading(hook.p.viewMarker, hook.p.dir)
  if (place === null) return null
  if ('problem' in place) return refused(place.problem)
  const raw = await hook.read().catch(() => '')
  const p = droppedPaths(hook.p.dir, place.dropDir, place.viewDir)
  return guarded(hook.event, p, () => judge(hook, raw, p, place))
}

/** What a hook answers for a team that is judged from a copy, or null where the team is not, and the hook goes on as for any other. */
export async function hookFromCopy(hook: CopyHook): Promise<HookResult | null> {
  if (hook.event === 'PreToolUse') return judgeFromCopy(hook)
  const team = droppedTeam(hook.p)
  if (team === null) return null
  return team === 'unusable' ? NOTHING : attend(hook, parseInput(await hook.read().catch(() => '')), team)
}
