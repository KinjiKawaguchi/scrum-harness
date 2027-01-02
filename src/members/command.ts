import { memberHomes } from './other-teams.ts'
import type { Config } from '../config.ts'
import { shortError } from '../error-text.ts'
import type { Ports } from '../ports/index.ts'
import { stateDir } from '../config.ts'
import { memberEntries } from './list-json.ts'
import { formatReport, memberReport, runningMcp, runningVersions, waitingQuestions, type MemberReport } from './list.ts'
import { planMember, specOf } from './plan.ts'
import { readTicketSessions } from '../tickets/sessions.ts'
import type { Flags } from '../cli-commands.ts'
import { refreshFundingDirs } from './funding-dirs.ts'
import { describePick, forgetMemberSource, pickFor, type FundingOutcome, readMemberSources, recordMemberSource, type MemberSource, unrecordedSource } from './funding.ts'
import { budgetGate } from '../budget/gate.ts'
import { adoptCommand } from './adopt.ts'
import { moveCommand } from './move.ts'
import { RESTART_NOTE, recordedSessionId, resumeSession } from './resume.ts'
import { continueIdle } from './continue.ts'
import { checkStuck } from './stuck.ts'
import { finishExit, startWatched, type WatchdogDeps } from './lifecycle.ts'
import { forgetMemberUser, recordMemberUser } from './user-members.ts'
import { loadSnapshot } from '../board/snapshot.ts'
import { standbyCommand, viewStandby, readStandby } from './standby.ts'
import { watchdogOf } from './watchdog.ts'
import { mcpAddCommand } from './mcp.ts'
import { problemLines, problemsOf } from './launch-check.ts'
import { orgStartCheck } from './org-start.ts'
import { answeredNote, answeredWaiting } from '../requests/answered.ts'
import { readRequests } from '../requests/store.ts'

export type { WatchdogDeps }

export const MEMBER_USAGE = `scrum member: the members of this team and where they run
  scrum member list [--json]                         Each member in the configuration, whether it runs, and what runs but is not listed (or is listed and does not run). With --json: an array with one object for each member (name, role, running, state, source, tool, standby, agencyMcp)
  scrum member stop <name...> [--force]              Ask an idle member to exit. A busy member, or one at a permission prompt, only with --force, which closes its window
  scrum member adopt <name...> | --all [--source <name>]   Record members that already run (started some other way) as on the default login, or on the source named, without restarting them; needed by "member move"
  scrum member move [<name>...] [--dry-run]          With launch.funding: restart every idle member (the lead too) that runs on a source past its threshold on the source the node picks, continuing its conversation. Without names, the members (not the lead)
  scrum member standby <name> [--until <17:30|4h|time>] [--budget | --hold] --reason <text> | --off   (lead only) Keep an idle member running on purpose: T-IDLE is not raised for it. It ends when the member gets an item, at --until, or with --off. With the reason "waits for <request id | repo#n>" the member is handed other work meanwhile and the standby ends when that is answered, closed or merged. With --budget (a hold to save the week's usage) it holds while the member keeps an item In Progress: no continuation text, hand-over or nudge reaches it until --until or --off. With --hold (a member that holds an issue In Progress and waits for something outside its work, such as a commit signature; --until is needed) it holds in the same way and T-IDLE is back when --until passes
  scrum member continue [--dry-run]                  Type the continuation text of a Codex member into its window when it has been idle at its prompt for its afterMinutes (once for each stretch of idleness, not while an acknowledgement of its idleness is in force); scrum refresh does this too
  scrum member mcp <name>                            With launch.mcp: the one line a session that was not started by this command (a lead's) runs, in its own directory, to add the node's MCP server for <name> to itself. Members started by member start have it already
  scrum member stuck [--dry-run]                     Look at each member's window for a member that is stuck (an error that stopped its turn, text left in its input line, a folder that is gone, a busy window that does not change), act as each case says (tell it to go on once; press Enter once) and report what stays (the finding M-STUCK); scrum refresh does this too
  scrum member start <name...> | --all [--dry-run] [--no-wait] [--resume] [--not-in-org "<reason>"]   Start members in the tmux session of the launch section, from their settings; one that already runs is left alone. --dry-run prints what would run. A member with a startup watchdog (a Codex member by default) is waited for, closed, and started again if it shows no sign of life; --no-wait skips that. A member's Rust builds go to one target directory of its own for all its branches, without incremental data (CARGO_TARGET_DIR and CARGO_INCREMENTAL=0; launch.members.<name>.cargoTarget names another directory, or false leaves cargo's own choice): reuse that directory for every branch, and build only the crates a change touches (cargo test -p <crate>). To compare before and after a fix, touch the changed file before the run and check that a Compiling line names the crate (or run it with another target): a directory shared between branches can serve the fixed crate to the check meant for the old code. The directory has no limit and is not cleaned, and by default it is on the disk of the state directory. --resume continues the member's latest recorded Claude Code conversation (claude --resume) with a short note instead of its brief. A member that is not an agent of the team's unit in the org definition (read from the definition the node last passed; M-ORG-MEMBER-MISSING) is not started; --not-in-org "<reason>" starts one named member anyway and acknowledges that finding for an hour`

const shellWord = (word: string): string => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`)

/** What would run, as text. The brief is shown as a placeholder: it can be long, and it is not for the screen. */
function describePlan(name: string, dir: string, env: Readonly<Record<string, string>>, argv: readonly string[], brief: string, asUser?: string): string {
  const shown = argv.map((word) => (brief !== '' && word === brief ? `<brief: ${brief.length} characters>` : shellWord(word)))
  const vars = Object.entries(env).map(([key, value]) => `${key}=${key === 'PATH' ? '<this process\'s PATH>' : shellWord(value)}`)
  return `${name}: in ${dir}${asUser === undefined ? '' : ` as the user ${asUser}`}\n  env ${vars.join(' ')} ${shown.join(' ')}`
}

/** Starts one member that is not running: asks the node which account it runs under, plans the launch, and starts it (watched, where there is a watchdog). */
function startOne(config: Config, ports: Ports, name: string, session: string, flags: Flags, watchdogDeps: WatchdogDeps | undefined): string {
  const spec = specOf(config, name)
  // A member of the team's user runs under that user's own login, in that user's home: the harness's funding pick and its resume of a session do not reach there (the team's weekly budget does).
  const isOwnUser = spec.user !== undefined
  if (isOwnUser && flags.resume === true) return `${name}: not started: --resume does not apply to a member that runs as the user ${spec.user} (its conversation is in that user's home)`
  const gate = budgetGate(config, ports, spec, watchdogDeps?.budgetPath, watchdogDeps?.now() ?? new Date())
  if (gate.refusal !== undefined) return `${name}: not started: ${gate.refusal}`
  const outcome: FundingOutcome = isOwnUser ? { kind: 'skipped' } : pickFor(ports, spec)
  const sourcesPath = watchdogDeps?.memberSourcesPath
  if (outcome.kind === 'none' || outcome.kind === 'unguarded') {
    const why = flags['dry-run'] === true ? null : unrecordedSource(() => noteSource(sourcesPath, watchdogDeps, name, { source: '', state: 'refused', reason: outcome.reason }))
    return `${name}: not started: ${outcome.reason}${notRecorded(name, why)}`
  }
  const pickedEnv = outcome.kind === 'picked' ? outcome.pick.env : {}
  const resumed = flags.resume === true ? resumeSession(ports, specOf(config, name), name, pickedEnv, { signals: watchdogDeps?.signals() ?? ports.sessions.signals(), recordedSessionId: recordedSessionId(watchdogDeps?.memberSourcesPath, name) }) : undefined
  if (resumed !== undefined && 'problem' in resumed) return `${name}: not started: ${resumed.problem}`
  const planned = planMember(config, name, stateDir(), process.env.PATH, ports.launchers, { pickedEnv, ...(gate.model === undefined ? {} : { model: gate.model }), ...(resumed === undefined ? {} : { resume: { sessionId: resumed.sessionId, note: RESTART_NOTE } }) })
  if ('problem' in planned) return `${name}: ${planned.problem}`
  const { plan, brief } = planned
  const budgetNote = gate.note === undefined ? '' : `\n${name}: ${gate.note}`
  const account = budgetNote + (outcome.kind === 'picked' ? `\n${name}: ${describePick(outcome.pick)}` : outcome.kind === 'failed' ? `\n${name}: the account could not be picked (${outcome.reason}); it starts on its own settings` : '')
  if (flags['dry-run'] === true) return describePlan(plan.name, plan.dir, plan.env, plan.argv, brief, plan.asUser) + account
  try {
    // The harness's record of which members it started as the team's user: made before the window, so a session's first note is already served; a start as its own user takes it back.
    if (watchdogDeps?.memberUsersPath !== undefined) {
      if (spec.user === undefined) forgetMemberUser(watchdogDeps.memberUsersPath, name)
      else recordMemberUser(watchdogDeps.memberUsersPath, { name, user: spec.user, at: watchdogDeps.now().toISOString() })
    }
    // Which login a member was started on is less than the start itself, so a record of it that cannot be written does not stop the start.
    const unrecorded = notRecorded(name, unrecordedSource(() => {
      if (outcome.kind === 'picked') noteSource(sourcesPath, watchdogDeps, name, { source: outcome.pick.source ?? '', state: outcome.pick.state })
      else if (sourcesPath !== undefined) forgetMemberSource(sourcesPath, name)
    }))
    // The startup watch reads the harness user's own records of sessions, which a session of the team's user does not leave: it would take the member for one that did not start.
    const watchdog = isOwnUser ? null : watchdogOf(planned.spec)
    if (watchdog !== null && watchdogDeps !== undefined && flags['no-wait'] !== true) return startWatched(ports, session, plan, planned.spec, watchdog, watchdogDeps).text + account + unrecorded
    ports.members.start(session, plan)
    return `${name}: started in ${plan.dir}${plan.asUser === undefined ? '' : ` as the user ${plan.asUser}`}${account}${plan.asUser === undefined ? '' : clipboardNote(ports, name, plan.asUser)}${unrecorded}`
  } catch (error) {
    return `${name}: could not start: ${shortError(error)}`
  }
}

/** What to tell when the host's server passes a program's terminal writes to the clipboard: a session of another user writes there too. Empty when it does not, or when that cannot be read. */
export function clipboardNote(ports: Ports, name: string, user: string): string {
  return ports.members.clipboardAcceptsPrograms?.() === true
    ? `\n${name}: the tmux server has set-clipboard on, so what the session of the user ${user} writes to its terminal reaches the clipboard of the terminal tmux is shown on; set-clipboard external stops that (the harness does not change it)`
    : ''
}

const notRecorded = (name: string, why: string | null): string => (why === null ? '' : `\n${name}: not recorded: ${why}`)

function noteSource(path: string | undefined, deps: WatchdogDeps | undefined, name: string, entry: Pick<MemberSource, 'source' | 'state' | 'reason'>): void {
  if (path !== undefined && deps !== undefined) recordMemberSource(path, { name, at: deps.now().toISOString(), ...entry })
}

/** Why there is no launch section: it is not in the configuration, or it is and has something wrong in it (which is said, with the key). */
function noLaunch(config: Config, what: string): string {
  const problems = config.launchProblems ?? []
  if (problems.length === 0) return `there is no launch section in the configuration, so there is no tmux session to ${what}`
  return [`the launch section of the configuration is not valid, so it is ignored and there is no tmux session to ${what}:`, ...problemLines(problems)].join('\n')
}

function startCommand(config: Config, ports: Ports, positional: readonly string[], flags: Flags, report: MemberReport, watchdogDeps: WatchdogDeps | undefined): string {
  const launch = config.launch
  if (launch === undefined) return noLaunch(config, 'start members in')
  const known = report.rows.map((row) => row.name)
  // A member whose launch entry is not valid is not started on the defaults alone: it would not be what the configuration meant.
  const broken = (name: string): readonly string[] => problemLines(problemsOf(config, name))
  const wanted = flags.all === true ? known.filter((name) => launch.members[name] !== undefined || broken(name).length > 0) : positional.slice(1)
  if (wanted.length === 0) return 'name the members to start, or pass --all'
  const unknown = wanted.filter((name) => !known.includes(name))
  if (unknown.length > 0) return `not in the configuration (the lead, the members, or the liaison): ${unknown.join(', ')}`
  // The login directories of the funding sources are kept for reading sessions and transcripts; a start is when a member may land on a new one.
  const dirsProblem = flags['dry-run'] === true || watchdogDeps?.fundingDirsPath === undefined ? null : refreshFundingDirs(ports, watchdogDeps.fundingDirsPath, watchdogDeps.now())
  const orgCheck = orgStartCheck(config, flags, watchdogDeps)
  const lines = wanted.map((name) => (broken(name).length > 0 ? `${name}: not started: its launch entry is not valid:\n${broken(name).join('\n')}` : report.rows.find((row) => row.name === name)?.isRunning === true ? `${name}: already runs, left alone` : report.rows.find((row) => row.name === name)?.isWindowEmpty === true ? `${name}: a window of that name holds no session the harness started for it; close it first (scrum member stop ${name}), then start` : (orgCheck(name) ?? startOne(config, ports, name, launch.tmuxSession, flags, watchdogDeps))))
  return [...lines, ...(dirsProblem === null ? [] : [`the funding sources could not be read, so their login directories are not updated: ${dirsProblem}`])].join('\n')
}

/** Stops the members named. An idle one is asked to exit; a busy one, or one waiting at a prompt, is left alone unless `--force`, which closes its window. */
function stopCommand(config: Config, ports: Ports, positional: readonly string[], flags: Flags, report: MemberReport, deps: WatchdogDeps | undefined): string {
  const launch = config.launch
  if (launch === undefined) return noLaunch(config, 'stop members in')
  const wanted = positional.slice(1)
  if (wanted.length === 0) return 'name the members to stop'
  const lines = wanted.map((name) => {
    const row = report.rows.find((one) => one.name === name)
    if (row === undefined) return `${name}: not in the configuration (the lead, the members, or the liaison)`
    if (!row.hasWindow) return `${name}: has no window in the tmux session ${launch.tmuxSession}${row.isRunning ? ' (it runs elsewhere, so it is not stopped from here)' : ''}`
    if (row.isWindowEmpty) {
      try {
        ports.members.stop(launch.tmuxSession, name, 'kill')
        return `${name}: window closed (it held no session the harness started for it)`
      } catch (error) {
        return `${name}: could not close its window: ${shortError(error)}`
      }
    }
    const isBusy = row.state === 'busy' || row.state === 'waiting'
    if (isBusy && flags.force !== true) return `${name}: is ${row.state === 'waiting' ? 'waiting at a prompt' : 'busy'}; not stopped (--force closes its window)`
    try {
      ports.members.stop(launch.tmuxSession, name, flags.force === true ? 'kill' : 'graceful')
      if (flags.force === true) return `${name}: window closed`
      return `${name}: ${deps === undefined ? 'asked to exit' : finishExit(ports, launch.tmuxSession, name, deps, specOf(config, name).product).text}`
    } catch (error) {
      return `${name}: could not stop: ${shortError(error)}`
    }
  })
  return lines.join('\n')
}

/** The report of what is configured against what runs: it asks the host, so it is made only for the commands that need it. */
export function reportOf(config: Config, ports: Pick<Ports, 'members' | 'sessions'>, deps?: WatchdogDeps): MemberReport {
  const windows = config.launch === undefined ? null : ports.members.windows(config.launch.tmuxSession)
  const holds = ports.members.holdsMember
  const session = config.launch?.tmuxSession
  return memberReport(config, windows, ports.sessions.signals(), holds === undefined || session === undefined ? undefined : (name) => holds(session, name), deps?.paths === undefined ? [] : readTicketSessions(deps.paths.ticketSessions).map((one) => one.name))
}

/** For each member, the note of the answered requests that wait for it (empty without a state directory to read them from). */
function answeredNotes(deps: WatchdogDeps | undefined): ReadonlyMap<string, string> {
  if (deps?.paths === undefined) return new Map()
  const now = deps.now()
  const waits = answeredWaiting(readRequests(deps.paths))
  return new Map([...new Set(waits.map((wait) => wait.member))].map((member) => [member, answeredNote(waits.filter((wait) => wait.member === member), now)]))
}

/** `scrum member list [--json]`: what is configured against what runs, as text for a person or, with `--json`, as an array of one object per member (see `memberEntries`). */
function listCommand(config: Config, ports: Ports, flags: Flags, watchdogDeps: WatchdogDeps | undefined): string {
  const report = reportOf(config, ports, watchdogDeps)
  const sources = watchdogDeps?.memberSourcesPath === undefined ? [] : readMemberSources(watchdogDeps.memberSourcesPath)
  const standby = watchdogDeps?.paths === undefined ? [] : viewStandby(readStandby(watchdogDeps.paths.memberStandby), loadSnapshot(watchdogDeps.paths), config, watchdogDeps.now()).active
  const signals = watchdogDeps?.signals() ?? ports.sessions.signals()
  const mcp = runningMcp(report, signals, ports.sessions, config.launch?.mcp !== undefined)
  if (flags.json === true) return JSON.stringify(memberEntries(config, report, sources, standby, mcp), null, 2)
  const session = config.launch?.tmuxSession
  const waiting = waitingQuestions(report, (name) => (session === undefined ? null : ports.members.screen(session, name)))
  return formatReport(report, sources, runningVersions(report, signals, ports.sessions), waiting, standby, mcp, config.launchProblems ?? [], config.launch !== undefined, answeredNotes(watchdogDeps), watchdogDeps?.paths === undefined ? new Map() : memberHomes(watchdogDeps.paths.dir))
}

/** `scrum member ...`. Returns the text to print. */
export function memberCommand(config: Config, ports: Ports, positional: readonly string[], flags: Flags = {}, watchdogDeps?: WatchdogDeps): string {
  switch (positional[0]) {
    case 'list':
      return listCommand(config, ports, flags, watchdogDeps)
    case 'stop':
      return stopCommand(config, ports, positional, flags, reportOf(config, ports), watchdogDeps)
    case 'adopt':
      return adoptCommand(config, ports, positional, flags, watchdogDeps)
    case 'move':
      return moveCommand(config, ports, positional, flags, watchdogDeps)
    case 'standby':
      return standbyArgs(config, positional, flags, watchdogDeps)
    case 'continue':
      return continueCommand(config, ports, flags, watchdogDeps)
    case 'stuck':
      return stuckCommand(config, ports, flags, watchdogDeps)
    case 'mcp':
      return positional[1] === undefined ? 'usage: scrum member mcp <name>' : mcpAddCommand(config, positional[1], specOf(config, positional[1]).product ?? 'claude-code')
    case 'start':
      return startCommand(config, ports, positional, flags, reportOf(config, ports), watchdogDeps)
    default:
      return MEMBER_USAGE
  }
}

/** `scrum member standby <name> ...`: the caller is the session that runs it (`SCRUM_NAME`; empty for a person at a terminal). */
function standbyArgs(config: Config, positional: readonly string[], flags: Flags, deps: WatchdogDeps | undefined): string {
  const name = positional[1]
  if (name === undefined || deps?.paths === undefined) return 'usage: scrum member standby <name> [--until <17:30|4h|time>] [--budget | --hold] --reason <text>, or --off'
  const text = (value: string | true | undefined): string | undefined => (typeof value === 'string' ? value : undefined)
  return standbyCommand(deps.paths.memberStandby, config, { name, off: flags.off === true, reason: text(flags.reason), until: text(flags.until), caller: process.env.SCRUM_NAME ?? '', isBudgetHold: flags.budget === true, isWaitHold: flags.hold === true }, deps.now())
}

/** `scrum member stuck [--dry-run]`: looks at each member's window for a member that is stuck, as `scrum refresh` does (see `checkStuck`). */
function stuckCommand(config: Config, ports: Ports, flags: Flags, deps: WatchdogDeps | undefined): string {
  if (deps === undefined) return 'looking at the windows needs the clock and the state directory, which only the command line has'
  const lines = checkStuck(config, ports, deps, flags['dry-run'] === true)
  return lines.length === 0 ? 'no member is stuck' : lines.join('\n')
}

/** `scrum member continue [--dry-run]`: tells each Codex member that has been idle too long to go on, as `scrum refresh` does (see `continueIdle`). */
function continueCommand(config: Config, ports: Ports, flags: Flags, deps: WatchdogDeps | undefined): string {
  if (deps === undefined) return 'telling a member to go on needs the clock and the state directory, which only the command line has'
  const lines = continueIdle(config, ports, deps, flags['dry-run'] === true)
  return lines.length === 0 ? 'no Codex member needs to be told to go on' : lines.join('\n')
}
