import { existsSync } from 'node:fs'
import type { Config } from '../config.ts'
import { SCRUM_CLI } from '../cli-path.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import type { Ports } from '../ports/index.ts'
import { expandHome } from '../paths.ts'
import { appendLine, readJson, writeJson, type Paths } from '../store.ts'
import type { SessionSignal } from '../team/types.ts'
import { baseName } from '../usage/attribution.ts'
import { readBackgrounds, updatedBackgrounds } from './background.ts'
import { errorLine, fingerprintOf, looksBusy, showsBackgroundWork, showsMissingDirectory, typedInput } from './stuck-screen.ts'
import type { WatchdogDeps } from './lifecycle.ts'
import { memberReport } from './list.ts'

/**
 * A member that is stuck although it looks alive: its window shows what it shows. Each case is looked at when `scrum refresh` runs (every few minutes), and a
 * member that is stuck is acted on and reported within the same run, so that the lead hears of it at once:
 *
 * - `error`: the turn ended on a capacity or API error. The harness waits a little, tells the member to go on once, waits again, and reports it if the error is
 *   still the last thing and the member is not working.
 * - `unsent`: text is in the input line and stays there. Enter is pressed once; if the text is still there, it is reported.
 * - `directory`: the folder the member runs in is gone. Reported at once, with the path.
 * - `silent`: the member is busy and its window has not changed for `SILENT_MINUTES`, or for `SILENT_WITH_BACKGROUND_MINUTES` while the window shows a command it started
 *   still running (a member that waits on its checks). Reported.
 */

export type StuckKind = 'error' | 'unsent' | 'directory' | 'silent'

export type StuckRecord = {
  readonly kind: StuckKind
  /** When it was first seen */
  readonly since: string
  /** One line of what was seen (for an input line, only how long the text is) */
  readonly seen: string
  /** Whether it is reported: false while the harness is still looking (a silent window that has not been silent for long enough) */
  readonly isReported: boolean
  /** For `silent`, the fingerprint of the window that has not changed */
  readonly fingerprint?: string
  /** For `directory`, the folder */
  readonly path?: string
}

export type Stuck = Readonly<Record<string, StuckRecord>>

export const readStuck = (path: string): Stuck => readJson<Stuck>(path, {})

/** How long the harness waits after it sees an error or text in the input line before it acts, in case the program is about to go on by itself. */
const SETTLE_MS = 15_000
/** How long it waits after telling the member to go on, or after Enter, before it looks again. */
const RETRY_MS = 30_000
const ENTER_MS = 5_000
/** How long a busy member's window may stay as it is before it is reported. */
export const SILENT_MINUTES = 30
/** The same, while the window shows a background command still running: a wait on a pull request's checks takes 30 to 90 minutes. Not endless, so that a stuck member behind a hung command is still found. */
export const SILENT_WITH_BACKGROUND_MINUTES = 120
/** The most members told to go on in one run (each costs the waits above), so that a failure of the model that stops every member cannot hold a run for long. */
const MAX_ACTED = 3
const GO_ON = 'continue'

const minutesBetween = (from: string, to: Date): number => Math.max(0, Math.floor((to.getTime() - Date.parse(from)) / 60_000))

const liveSignal = (signals: readonly SessionSignal[], name: string): SessionSignal | undefined =>
  signals.filter((signal) => signal.isAlive && signal.state !== 'ended' && baseName(signal.name) === name).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]

type Look = { readonly record: StuckRecord | null; readonly line?: string }

type Context = { readonly ports: Ports; readonly deps: WatchdogDeps; readonly session: string; readonly name: string; readonly now: Date; readonly isDryRun: boolean; readonly before: StuckRecord | undefined; readonly acted: { count: number } }

/** The error case: wait, tell the member to go on once, wait, and look again. A member that was reported for the same error stays reported while it shows. */
function lookAtError(context: Context, line: string): Look {
  const { ports, deps, session, name, now, before } = context
  if (before?.kind === 'error' && before.isReported) return { record: { ...before, seen: line } }
  const record = (): StuckRecord => ({ kind: 'error', since: now.toISOString(), seen: line, isReported: true })
  if (context.isDryRun) return { record: null, line: `${name}: would wait and tell it to go on once (${line})` }
  if (context.acted.count >= MAX_ACTED) return { record: record() }
  context.acted.count += 1
  deps.sleep(SETTLE_MS)
  if (errorLine(ports.members.screen(session, name)) === null) return { record: null }
  ports.members.say(session, name, GO_ON)
  deps.sleep(RETRY_MS)
  const after = ports.members.screen(session, name)
  const isStillStuck = errorLine(after) !== null && !looksBusy(after)
  return isStillStuck ? { record: record(), line: `${name}: still on an error after it was told to go on (${line})` } : { record: null, line: `${name}: was on an error, and goes on after it was told to` }
}

/** The input case: the text has to stay in the input line, with the member not working, across a wait; then Enter once. */
function lookAtInput(context: Context, text: string): Look {
  const { ports, deps, session, name, now, before } = context
  const seen = `${text.length} characters in the input line`
  if (before?.kind === 'unsent' && before.isReported) return { record: { ...before, seen } }
  const record = (): StuckRecord => ({ kind: 'unsent', since: now.toISOString(), seen, isReported: true })
  if (context.isDryRun) return { record: null, line: `${name}: would press Enter once (${seen})` }
  deps.sleep(SETTLE_MS)
  const settled = ports.members.screen(session, name)
  if (typedInput(settled) !== text || looksBusy(settled)) return { record: null }
  ports.members.press(session, name, 'Enter')
  deps.sleep(ENTER_MS)
  const after = ports.members.screen(session, name)
  return typedInput(after) === text ? { record: record(), line: `${name}: the text is still in the input line after Enter (${seen})` } : { record: null, line: `${name}: had text in its input line that was not sent; Enter sent it` }
}

/**
 * The silent case: a busy window with one fingerprint for long enough. Not acted on; looked at again at each run. A window that could not be read has no
 * fingerprint to compare, so nothing is said of it: an empty reading is not a window that stays the same.
 */
function lookAtSilence(context: Context, screen: string | null, signal: SessionSignal | undefined): Look {
  const { now, before } = context
  if (screen === null || !(signal?.state === 'busy' || looksBusy(screen))) return { record: null }
  const fingerprint = fingerprintOf(screen)
  const since = before?.kind === 'silent' && before.fingerprint === fingerprint ? before.since : now.toISOString()
  const minutes = minutesBetween(since, now)
  const last = screen.split('\n').map((line) => line.trim()).filter((line) => line !== '').at(-1) ?? ''
  const limit = showsBackgroundWork(screen) ? SILENT_WITH_BACKGROUND_MINUTES : SILENT_MINUTES
  return { record: { kind: 'silent', since, seen: last.slice(0, 120), isReported: minutes >= limit, fingerprint } }
}

/**
 * Looks at the window of each member that the configuration launches, acts as each case says, and keeps what is stuck (`paths.memberStuck`), which the finding
 * M-STUCK reads. Returns the lines to print. With `isDryRun` it only says what it would do.
 */
export function checkStuck(config: Config, ports: Ports, deps: WatchdogDeps, isDryRun = false): readonly string[] {
  const launch = config.launch
  if (launch === undefined || deps.paths === undefined) return []
  const windows = ports.members.windows(launch.tmuxSession)
  if (windows === null) return []
  const signals = deps.signals()
  const report = memberReport(config, windows, signals)
  const previous = readStuck(deps.paths.memberStuck)
  const now = deps.now()
  const acted = { count: 0 }
  const lines: string[] = []
  const next: Record<string, StuckRecord> = {}
  const looks: Record<string, boolean> = {}
  for (const [name, spec] of Object.entries(launch.members)) {
    const row = report.rows.find((one) => one.name === name)
    if (row === undefined || !row.hasWindow || row.isWindowEmpty) continue
    const before = previous[name]
    const context: Context = { ports, deps, session: launch.tmuxSession, name, now, isDryRun, before, acted }
    const screen = ports.members.screen(launch.tmuxSession, name)
    if (screen !== null) looks[name] = showsBackgroundWork(screen)
    let look: Look
    const dir = spec.dir === undefined ? undefined : expandHome(spec.dir)
    if ((dir !== undefined && !existsSync(dir)) || showsMissingDirectory(screen)) look = { record: { kind: 'directory', since: before?.kind === 'directory' ? before.since : now.toISOString(), seen: 'the working directory is gone', isReported: true, ...(dir === undefined ? {} : { path: dir }) } }
    else if (errorLine(screen) !== null) look = lookAtError(context, errorLine(screen) ?? '')
    else if (typedInput(screen) !== null) look = lookAtInput(context, typedInput(screen) ?? '')
    else look = lookAtSilence(context, screen, liveSignal(signals, name))
    if (look.line !== undefined) lines.push(look.line)
    if (look.record !== null) next[name] = look.record
  }
  if (!isDryRun) {
    record(deps.paths, previous, next, now)
    keepBackgrounds(deps.paths.memberBackground, looks, now)
  }
  return lines
}

/** Keeps which members' windows show a command running (see background.ts), for the session states that count such a member as busy. */
function keepBackgrounds(path: string, looks: Readonly<Record<string, boolean>>, now: Date): void {
  const previous = readBackgrounds(path)
  const next = updatedBackgrounds(previous, looks, now)
  if (JSON.stringify(previous) !== JSON.stringify(next)) writeJson(path, next)
}

/** Keeps the records, and writes an event for each member that became reported or stopped being. */
function record(p: Paths, previous: Stuck, next: Readonly<Record<string, StuckRecord>>, now: Date): void {
  const wasReported = (name: string): boolean => previous[name]?.isReported === true
  for (const [name, one] of Object.entries(next)) if (one.isReported && !wasReported(name)) appendLine(p.events, JSON.stringify({ at: now.toISOString(), type: 'stuck', name, kind: one.kind, seen: one.seen }))
  for (const name of Object.keys(previous)) if (wasReported(name) && next[name]?.isReported !== true) appendLine(p.events, JSON.stringify({ at: now.toISOString(), type: 'unstuck', name }))
  if (JSON.stringify(previous) !== JSON.stringify(next)) writeJson(p.memberStuck, next)
}

const WHAT: Readonly<Record<StuckKind, (name: string, record: StuckRecord, now: Date) => string>> = {
  error: (name, one) => `${name} is stuck on an error that did not clear after it was told to go on once: ${one.seen}`,
  unsent: (name, one) => `${name} has text in its input line that was not sent, not even by Enter (${one.seen})`,
  directory: (name, one) => `${name} runs in a folder that is gone${one.path === undefined ? '' : `: ${one.path}`}`,
  silent: (name, one, now) => `${name} is busy but its window has not changed for ${minutesBetween(one.since, now)} minutes (the last line: ${one.seen})`,
}

const FIX: Readonly<Record<StuckKind, (name: string) => string>> = {
  error: (name) => `Look at its window (tmux). If the model is out of capacity, wait or move it with ${SCRUM_CLI} member move ${name}; otherwise restart it with ${SCRUM_CLI} member stop ${name}, then ${SCRUM_CLI} member start ${name} --resume`,
  unsent: (name) => `Look at its window (tmux): the line is in the input box and was not submitted. Press Enter in it, or clear the line, and check that the member starts working`,
  directory: (name) => `Restore the folder (a worktree can be added again), or stop the member with ${SCRUM_CLI} member stop ${name} and start it where the folder is`,
  silent: (name) => `Look at its window (tmux): if a command is waiting for input or hangs, end it; if the member is gone, restart it with ${SCRUM_CLI} member stop ${name}, then ${SCRUM_CLI} member start ${name} --resume`,
}

/**
 * M-STUCK: a member is stuck although it looks alive (see the top of this file). High, so the lead hears of it, and its T-IDLE is not reported while it is
 * (assigning work does not help). It goes away when the window no longer shows what was seen.
 */
export function lintStuck(records: Stuck, now: Date): readonly Finding[] {
  return Object.entries(records)
    .filter(([, one]) => one.isReported)
    .map(([name, one]) =>
      makeFinding({
        rule: 'M-STUCK',
        subject: name,
        severity: 'high',
        message: `${WHAT[one.kind](name, one, now)} (since ${one.since})`,
        fix: FIX[one.kind](name),
        keySuffix: `${one.kind}:${one.since}`,
        minutes: minutesBetween(one.since, now),
      }),
    )
}
