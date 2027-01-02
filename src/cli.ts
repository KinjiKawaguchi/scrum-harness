import { setPointsCommand } from './sprint/set-points.ts'
import { existsSync, readFileSync } from 'node:fs'
import { freezeCommand } from './freeze/freeze.ts'
import { homedir, hostname } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describeCost, describeUse } from './board/allowance.ts'
import { isRefreshDue, loadSnapshot, refreshSnapshot } from './board/snapshot.ts'
import { readCostRecord } from './board/shared.ts'
import {
  ackCommand,
  asksForHelp,
  checkpointCommand,
  pointsCommand,
  acksCommand,
  installCommand,
  lintCommand,
  parseFlags,
  reportCommand,
  statuslineCommand,
  teamCommand,
  graphqlCommand,
  writeShellPatterns,
  type Flags,
} from './cli-commands.ts'
import { alertsCommand } from './alerts/command.ts'
import { scheduleOfTeam, type TeamSchedule } from './schedule/team.ts'
import { tellLeadOfFindings } from './otherteams/tell.ts'
import { tellTicketLeads } from './otherteams/ticket-leads.ts'
import { passCheckCommand, passCommand } from './readergate/pass-command.ts'
import { passReadyCommand } from './readergate/ready-command.ts'
import { configPath, dispatchOf, loadConfig, stateDir, teamNamesOf, type Config } from './config.ts'
import { dispatchOnce, formatOnce } from './dispatch/once.ts'
import { guarded, logFailure } from './hooks/fail-closed.ts'
import type { TimelineSender } from './ports/timeline.ts'
import { handleHook } from './hooks/handlers.ts'
import { linkPullRequests, type LinkPlan } from './links/run.ts'
import { droppedTeam, hookFromCopy } from './hooks/from-copy.ts'
import { hookDeps, parseInput, readStdin, runtimeSocketPath, sourceRoot, spawnRefresh, spawnTimelineSend, spawnUsageIndex } from './runtime.ts'
import { noteSessionTimeline, sendTimeline } from './timeline/hook.ts'
import { newestMtime, requestStop, serveThenSucceed, socketDirectoryProblem, socketPathProblem } from './runtime-server.ts'
import { runUsageIndex } from './usage/run.ts'
import { ticketUsageOfThisMachine } from './usage/ticket-usage.ts'
import { initCommand } from './init/command.ts'
import { jobsOf, scheduleCommand } from './schedule/command.ts'
import { scheduleSetup } from './schedule/setup.ts'
import { SCRUM_CLI } from './cli-path.ts'
import { appendLine, logError, paths, UnreadableState, type Paths } from './store.ts'
import { LEAVES_THE_COPY } from './view/commands.ts'
import { publishAfter, publishAndLog } from './view/publish.ts'
import { aimsOfState } from './team/aims.ts'
import { resolveIdentity } from './team/identity.ts'
import type { Ports } from './ports/index.ts'
import { watchFor } from './watch-role.ts'
import { SOURCE_DIR } from './code-change.ts'
import { endWatch } from './watch-exit.ts'
import { noticeStep } from './notices/run.ts'
import { settleTaken } from './agency-runtime/settle-taken.ts'
import { watchMaxMsOf, watchTimeoutSecondsOf, WATCH_INTERVAL_MS } from './talk/wait.ts'
import { serveDropSessions } from './talk/drop-serve.ts'
import { boardCommand } from './board/board-command.ts'
import { collectSignals, graphqlUseOf } from './findings/lint.ts'
import { memberCommand } from './members/command.ts'
import { requestCli } from './requests/command.ts'
import { addresseeCheckOf } from './requests/address.ts'
import { askOwnerWhenOver } from './budget/ask.ts'
import { dropFinishedCiAcks } from './dispatch/ci-wait-drop.ts'
import { currentBudget, readBudgetRecord, refreshBudget } from './budget/record.ts'
import { refreshFundingDirs } from './members/funding-dirs.ts'
import { continueIdle } from './members/continue.ts'
import { checkStuck } from './members/stuck.ts'
import { turnOverTickets } from './tickets/turnover.ts'
import { refreshMainWatch } from './mainwatch/refresh.ts'
import { refreshReaderGate } from './readergate/record.ts'
import { receiveRemoteReport } from './tickets/remote-report.ts'
import { noteOfThisMachine, sendRemoteReport } from './tickets/remote-send.ts'
import { refreshGrants } from './tickets/grants.ts'
import { createEpicTeam, makeKeyHere, removeTeamConfig, writeTeamConfig } from './tickets/epic-team.ts'
import { rotateKeyCommand } from './tickets/rotate-key-command.ts'
import { startRouted } from './tickets/route-start.ts'
import { tellUpperLead } from './team/lead-wait.ts'
import { aggregateMembers } from './team/state.ts'
import { localMachine } from './tickets/start.ts'
import { autoMove } from './members/move.ts'
import { buildJudgePorts, buildPorts, buildScheduler, buildServiceEntry, buildTimelineSender, buildWorkerKeys, checkBoardModule, settingsTargets } from './wiring.ts'
import { forwarded } from './view/forward.ts'
import { runRuntime } from './agency-runtime/handle.ts'
import { metricsCommand } from './metrics/command.ts'
import { forecastCommand } from './forecast/command.ts'

const DEFAULT_STATE_DIR = join(homedir(), '.claude', 'scrum')

const USAGE = `scrum: check the GitHub Project board and member activity
  scrum lint [--refresh] [--json]   all findings
  scrum team                        TechLead and member activity
  scrum graphql                     the hour's GraphQL points: all users of the login, and the harness's part by team and by kind of call
  scrum refresh                     refresh the board copy
  scrum ack <rule> <subject> (--for 2h | --until <time>) --reason "<reason>"
                                    A T-IDLE acknowledgement lasts at most 1 hour; the reason is "Waiting for <owner>'s answer" or "slot HH:MM"
  scrum freeze [--reason <text> [--until <17:30|4h|time>] | --off]
                                    (lead only) Stop new work for the team: idle members are not flagged (T-IDLE) and nothing new is handed out; no argument shows it
  scrum acks                        acknowledged exceptions
  scrum report [--since YYYY-MM-DD] summary for the sprint review
  scrum aims                        the epics the team's plan aims at a KPI, the unit's target and deadline for it, and that no reading of it is held; the open epics that aim at none (from the org definition the node last passed)
  scrum points                      points, budget, effort, and overrun of In Progress issues
  scrum points set <repo#N> <points> --basis "<one line>"  give an issue its story points (a tier of sprint.pointBudgets) and write the basis on the issue
  scrum link-prs [--dry-run]        list open PRs between the markers in the body of the issue each one points to (the watch runs it too when links.enabled; --dry-run only shows the plan)
  scrum pass post <repo#N> --file <verdict>  post the PASS in a reviewer's verdict file on the pull request as a comment: only a first line "PASS (<reader>) at <sha>" of a reader of the readerGate section, for the pull request's head, once
  scrum alerts                      advance the stall detection (E-STALL, Q-EMPTY) once; the scheduler (scrum schedule) runs it every 5 minutes
  scrum dispatch --once [<name>...] for idle members, pick the next work once, write it to the board, and print the text to send (for members already idle right after enabling dispatch)
  scrum checkpoint                  record the last checkpoint not yet recorded (the watch also records it)
  scrum board <add|move|take|release>  Add an issue to the board, or hand an item to another team (when the board is shared); take an item to work on (In Progress, assigned to you) or give it back. Run it with no arguments for the shape
  scrum epic-team create <repo>#<n> --template <file> [--parent <unit>]
                                    the team of an Epic (its state directory and configuration, from the template), here and on every machine the template reaches over ssh; stops, and writes what to add, when the org lacks its unit or worker
  scrum epic-team rotate-key <team> --from <address>[,<address>...] [--machine <name>]
                                    print the bash steps that replace the key of the team's Worker on this machine (a new key and its grant, the configuration pointed at it, a test message, the old grant ended); it runs none of them
  scrum epic-team write|key|remove  what create runs on the other machines: the configuration on standard input into the SCRUM_STATE_DIR given; the Worker's key made (key --machine <name>); that directory taken away (remove [--machine <name>] takes the key away too)
  scrum ticket report               keeps the report of another machine's ticket sessions (JSON on stdin; what that machine's refresh sends)
  scrum ticket start <repo>#<n>     a session for one ticket, in its own worktree on its own branch (the launch.ticket section); --dry-run shows what would start; --as <member> is who works on it (its board item is taken for them, or refused when it is another's)
  scrum member list|start|stop      the configured members, whether each runs, and what runs but is not listed; start or stop them from the launch section
  scrum request <add|list|show|reply|close>  Requests to the owner: a question or a proposal. Run it with no arguments for the shape. An answer reaches the lead as R-ANSWERED
  scrum metrics [--days N] [--utc-offset +09:00] [--json]  each participant's busy, waiting, and idle time, cost, and tokens by day, and the pull requests whose author is known (what the op participantMetrics answers)
  scrum forecast [--by <date>] [--people <n>] [--json]  when the ready work finishes and how many people it can use: the critical path, the useful parallelism, and the staffing, from points, blocked_by dependencies, and area: labels
  scrum runtime-socket              the path of this checkout's runtime socket: the value for SCRUM_RUNTIME_SOCKET in the node's configuration of the team, so that agency talk-check expects it
  scrum usage-index                 read what the team's transcripts gained since the last run (scrum runtime starts it in the background for tokenUsage)
  scrum init --project-id <id> --status-field-id <id> --repos <owner/name,...> --owner-user <@login> [...]
                                    write a minimal team configuration and the state directory (scrum init with no flags shows the rest)
  scrum schedule <install|uninstall|status|print> [--name <team>]
                                    run the background loop under launchd (macOS) or a systemd user timer (Linux); print shows the files only
  scrum statusline                  short display for the statusline (the statusline JSON on stdin)
  scrum install | uninstall [--dir <config dir> | --all]   add or remove the hooks in ~/.claude/settings.json, in one Claude Code configuration directory, or in every configured one
  scrum hook <Event> | watch        called from Claude Code hooks`

function identityOf(p: Paths, input: Record<string, unknown>, now: Date, config: Config, ports: Pick<Ports, 'sessions'>) {
  const sessionId = typeof input.session_id === 'string' ? input.session_id : ''
  return sessionId === '' ? null : resolveIdentity(p, sessionId, now, config, ports.sessions)
}

/** The words the hook script of `bin/scrum` asks node about are kept up to date; a file that cannot be written is recorded, and does not change what the hook decides. */
function keepShellPatterns(p: Paths, config: Config, ports: Ports): void {
  try {
    writeShellPatterns(p, config, ports)
  } catch (error) {
    logError(p, 'shell patterns', error)
  }
}

/**
 * A hook does not stop the session even on failure: the error is recorded and it exits with 0 (see `guarded`), except that a `PreToolUse` that fails before it has decided
 * refuses the call. That holds for a configuration that cannot be read as well, when its file is there; with no file there is no team and nothing is done.
 */
async function runHook(p: Paths, event: string): Promise<number> {
  const fromCopy = await hookFromCopy({ event, p, read: readStdin, now: () => new Date(), portsOf: buildJudgePorts, ...(process.env.CLAUDE_CONFIG_DIR ? { login: process.env.CLAUDE_CONFIG_DIR } : {}) })
  if (fromCopy !== null) {
    if (fromCopy.stdout !== undefined) process.stdout.write(JSON.stringify(fromCopy.stdout))
    return 0
  }
  const config = loadConfig()
  if (config === null && !existsSync(configPath())) return 0
  const raw = await readStdin().catch(() => '')
  const result = guarded(event, p, () => {
    if (config === null) throw new Error('the configuration cannot be read')
    const input = parseInput(raw)
    const now = new Date()
    const ports = buildPorts(config)
    keepShellPatterns(p, config, ports)
    return handleHook(event, input, hookDeps(p, config, identityOf(p, input, now, config, ports), now, ports))
  })
  if (result.stdout !== undefined) process.stdout.write(JSON.stringify(result.stdout))
  return 0
}

/**
 * The hook of a session's timeline (`launch.mcp.timeline`), for a lead or a member of the team. It queues what the event changes and has it sent. It prints
 * nothing, and a failure of it is recorded and goes no further.
 */
async function runTimelineHook(p: Paths, event: string): Promise<number> {
  const team = droppedTeam(p)
  if (team === 'unusable') return 0
  // A team judged from a copy reads its settings there, and keeps the queue of a timeline in its drop folder.
  const at = team === null ? p : team.p
  try {
    const config = team === null ? loadConfig() : team.copy.config
    if (config?.launch?.mcp?.timeline !== true) return 0
    const input = parseInput(await readStdin())
    const { sessions } = team === null ? buildPorts(config) : buildJudgePorts(config, team.copy.fundingDirs)
    noteSessionTimeline({ p: at, config, sessions, now: new Date(), send: spawnTimelineSend }, event, input)
  } catch (error) {
    logFailure(at, 'timeline', error)
  }
  return 0
}

/** Sends what waits of a session's timeline. */
function sendTimelineOf(p: Paths, sessionId: string, sender: TimelineSender | null | undefined): number {
  if (sender != null) sendTimeline(p.timeline, sessionId, sender, (text) => logFailure(p, 'timeline', new Error(text)))
  return 0
}

/**
 * The TechLead waits for findings, and a member waits for the moment the next work is handed over only when dispatch is enabled.
 * The liaison waits for the notification text that stall detection decided, only when alerts is enabled.
 * To wake, it writes the text to stderr and exits with 2 (asyncRewake).
 */
async function runWatchCommand(p: Paths): Promise<number> {
  const config = loadConfig()
  if (config === null) return 0
  const input = parseInput(await readStdin())
  const ports = buildPorts(config)
  const identity = identityOf(p, input, new Date(), config, ports)
  if (identity === null) return 0
  const startedAt = Date.now()
  const message = await watchFor(p, config, identity.name, { maxMs: watchMaxMsOf(config), intervalMs: WATCH_INTERVAL_MS, sessionId: identity.sessionId }, ports)
  return endWatch(message, SOURCE_DIR, startedAt, (text) => process.stderr.write(text))
}

/** agency-runtime/1: one JSON request on stdin, one JSON response on stdout, exit 0 for a result and 1 for an error. */
async function runRuntimeCommand(p: Paths, config: Config | null, ports: Ports | null): Promise<number> {
  const deps = config === null || ports === null ? null : { p, config, now: new Date(), ports, spawnRefresh, spawnUsageIndex, publishView: () => publishAndLog({ p, ports, now: new Date() }) }
  const output = runRuntime(await readStdin(), deps)
  process.stdout.write(output.stdout)
  return output.exitCode
}

/**
 * The line `scrum runtime` prints for a request about the team whose state directory is given, for the runtime server, which answers for every team. What the
 * code reads from the environment (`SCRUM_STATE_DIR`) is set to this team's for the length of the call, which is synchronous, and a process it starts inherits it.
 */
function answerRuntime(stateDir: string, input: string): string {
  process.env.SCRUM_STATE_DIR = stateDir
  const config = loadConfig(stateDir)
  const built = config === null ? { ports: null } : portsOrError(config)
  if ('error' in built) return `${JSON.stringify({ error: { status: 503, message: built.error.slice(0, 300) } })}\n`
  if (config === null || built.ports === null) return runRuntime(input, null).stdout
  const p = paths(stateDir)
  const { ports } = built
  return runRuntime(input, { p, config, now: new Date(), ports, spawnRefresh, spawnUsageIndex, publishView: () => publishAndLog({ p, ports, now: new Date() }) }).stdout
}

/** `scrum runtime-serve`: the long-lived process that answers `scrum runtime` for `bin/scrum` (see runtime-server.ts). Ends when it is idle, or the source changes (and then starts the server of the new source). */
async function runRuntimeServe(): Promise<number> {
  const socketPath = runtimeSocketPath()
  const reason = await serveThenSucceed({ socketPath, answer: answerRuntime, sourceStamp: () => newestMtime(sourceRoot()) }, fileURLToPath(import.meta.url))
  if (reason === 'unsafe') process.stderr.write(`scrum runtime server not started: ${socketPathProblem(socketPath) ?? `the directory ${socketDirectoryProblem(dirname(socketPath))}`}; the calls answer by themselves (keep the socket at a short path in a directory only this user can write, such as one in $XDG_RUNTIME_DIR)\n`)
  process.stderr.write(`scrum runtime server ended: ${reason}\n`)
  return 0
}

/**
 * `scrum runtime-socket`: the path of the runtime socket of this checkout, for the node's configuration (`SCRUM_RUNTIME_SOCKET` in the team's runtime
 * environment), which `agency talk-check` compares with what the runtime says. It is the path the runtime server uses (`runtimeSocketPath`), so it holds
 * `SCRUM_RUNTIME_SOCKET` when that is set, and otherwise the private directory of the checkout under `$XDG_RUNTIME_DIR` or `~/.cache`. Nothing is made or started.
 */
function runRuntimeSocket(): number {
  process.stdout.write(`${runtimeSocketPath()}\n`)
  return 0
}

/** `scrum runtime-stop`: asks the runtime server to end, and one that is still starting too (see `requestStop`). */
async function runRuntimeStop(): Promise<number> {
  if (!(await requestStop(runtimeSocketPath()))) process.stdout.write('no runtime server runs (one that is starting ends when it is up)\n')
  return 0
}

/** What puts a team's schedule under this machine's scheduler (`epic-team create` and `remove` use it). */
const scheduleHere = (): TeamSchedule => scheduleOfTeam(buildScheduler(), { home: homedir(), scrumDir: fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, ''), defaultStateDir: DEFAULT_STATE_DIR, nodePath: process.execPath, shellPath: process.env.PATH ?? '' })

/** `scrum schedule`: a failure of the system's scheduler is shown with its own message and exit code 1. */
function runSchedule(action: string, instance: string): number {
  try {
    const setup = scheduleSetup({
      home: homedir(),
      scrumDir: fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, ''),
      stateDir: stateDir(),
      defaultStateDir: DEFAULT_STATE_DIR,
      nodePath: process.execPath,
      shellPath: process.env.PATH ?? '',
      instance,
      requireGh: action === 'install' || action === 'print',
    })
    const result = scheduleCommand(action, buildScheduler(), setup, jobsOf(loadConfig()))
    process.stdout.write(`${result.text}\n`)
    return result.ok ? 0 : 1
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  }
}

/** The member who starts a ticket: `--as`, else the name the session runs under (`SCRUM_NAME`); none when neither is given. */
function starterFlag(flags: Flags): { readonly starter?: string } {
  const named = typeof flags['as'] === 'string' ? flags['as'].trim() : (process.env.SCRUM_NAME ?? '').trim()
  return named === '' ? {} : { starter: named }
}

/** The ports, or the reason they cannot be built (a board module that cannot be loaded or trusted). */
function portsOrError(config: Config): { readonly ports: Ports } | { readonly error: string } {
  try {
    return { ports: buildPorts(config) }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

/** A hook or a watch never stops a session, so it only records the reason; the node gets the reason as a 503 it retries; anything else prints it. */
function reportPortsError(p: Paths, command: string, reason: string): number {
  if (command === 'hook' || command === 'watch') {
    logError(p, command, new Error(reason))
    return 0
  }
  if (command === 'runtime') {
    process.stdout.write(`${JSON.stringify({ error: { status: 503, message: reason.slice(0, 300) } })}\n`)
    return 1
  }
  process.stderr.write(`scrum: ${reason}\n`)
  return 1
}

/** `scrum adapter check [--module <path>] [--calls <file>]`: checks the board module of the configuration, or the one at the path. */
function runAdapterCheck(positional: readonly string[], flags: Flags, config: Config | null): number {
  const path = typeof flags.module === 'string' ? flags.module : undefined
  const spec = path === undefined ? config?.adapters : { module: path, options: config?.adapters?.options ?? {} }
  if (positional[0] !== 'check' || config === null || spec === undefined) {
    process.stderr.write('Usage: scrum adapter check [--module <path>] [--calls <file>]\nChecks the board module named by `adapters` in the configuration (or the one at --module) without writing to the tracker. --calls is a JSON list of { "call": { "tool", "input" }, "expect": [ ...commands ] } for the action reader.\n')
    return 1
  }
  const result = checkBoardModule(spec, config, new Date(), typeof flags.calls === 'string' ? flags.calls : undefined)
  process.stdout.write(`${result.text}\n`)
  return result.isOk ? 0 : 1
}

/** Waits without a loop of work: the watchdog polls, and nothing else runs in this process meanwhile. */
function sleepSync(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds)
}

async function main(argv: readonly string[]): Promise<number> {
  const p = paths()
  const [command = 'help', ...rest] = argv
  const { positional, flags } = parseFlags(rest)
  const print = (text: string) => {
    if (text !== '') process.stdout.write(`${text}\n`)
    return 0
  }
  // Before anything is read or written: a command that is asked for help must not run (`install` rewrites settings, `member move` moves a member).
  if (asksForHelp(rest)) return print(USAGE)
  if (command === 'runtime-serve') return runRuntimeServe()
  if (command === 'runtime-stop') return runRuntimeStop()
  if (command === 'runtime-socket') return runRuntimeSocket()
  // Before the configuration is read and the ports are built: a hook decides for itself what a failure of either means (see runHook).
  if (command === 'hook') return runHook(p, positional[0] ?? '')
  if (command === 'timeline') return runTimelineHook(p, positional[0] ?? '')
  const team = command === 'timeline-send' ? droppedTeam(p) : null
  if (team === 'unusable') return 0
  if (team !== null) return sendTimelineOf(team.p, positional[0] ?? '', buildTimelineSender(team.copy.config))
  const config = loadConfig()
  // Before the ports are built: the check is for a module that cannot be loaded, and it says why.
  if (command === 'adapter') return runAdapterCheck(positional, flags, config)
  const built = config === null ? { ports: null } : portsOrError(config)
  if ('error' in built) return reportPortsError(p, command, built.error)
  const { ports } = built
  if (command === 'runtime') return runRuntimeCommand(p, config, ports)
  if (config !== null && ports !== null) writeShellPatterns(p, config, ports)
  const needConfig = (run: (config: Config, ports: Ports) => string) =>
    print(config === null || ports === null ? `There is no configuration, or a value is missing: ${configPath()} (copy config.example.json and edit it)` : run(config, ports))
  switch (command) {
    case 'watch':
      return runWatchCommand(p)
    case 'timeline-send':
      return sendTimelineOf(p, positional[0] ?? '', ports?.timeline)
    case 'board':
      return needConfig((cfg, prt) => boardCommand(p, cfg, prt, positional, flags))
    case 'member':
      return needConfig((cfg, prt) => memberCommand(cfg, prt, positional, flags, { startFailuresPath: p.startFailures, memberSourcesPath: p.memberSources, memberUsersPath: p.memberUsers, fundingDirsPath: p.fundingDirs, budgetPath: p.budget, memberMovesPath: p.memberMoves, memberOverPath: p.memberOver, paths: p, now: () => new Date(), sleep: sleepSync, signals: () => collectSignals(p, cfg, new Date(), prt.sessions) }))
    case 'ticket':
      if (positional[0] === 'report') {
        const kept = receiveRemoteReport(p.remoteTicketSessions, await readStdin())
        ;(kept.isOk ? process.stdout : process.stderr).write(`${kept.text}\n`)
        return kept.isOk ? 0 : 1
      }
      return needConfig((cfg, prt) =>
        positional[0] === 'start' && positional[1] !== undefined
          ? startRouted(cfg, prt, { startFailuresPath: p.startFailures, memberSourcesPath: p.memberSources, memberUsersPath: p.memberUsers, fundingDirsPath: p.fundingDirs, budgetPath: p.budget, paths: p, now: () => new Date(), sleep: sleepSync, signals: () => collectSignals(p, cfg, new Date(), prt.sessions), machine: localMachine(), isForwarded: flags['no-forward'] === true, isRouted: flags['routed'] === true, ...starterFlag(flags) }, positional[1], flags['dry-run'] === true)
          : 'usage: scrum ticket start <repo>#<n> [--dry-run] [--as <member>]',
      )
    case 'epic-team':
      if (positional[0] === 'write' || positional[0] === 'remove') {
        const machine = typeof flags['machine'] === 'string' ? flags['machine'] : undefined
        const done = positional[0] === 'write' ? writeTeamConfig(process.env.SCRUM_STATE_DIR, await readStdin()) : removeTeamConfig(process.env.SCRUM_STATE_DIR, buildWorkerKeys(), machine, scheduleHere())
        ;(done.isOk ? process.stdout : process.stderr).write(`${done.text}\n`)
        return done.isOk ? 0 : 1
      }
      if (positional[0] === 'rotate-key') {
        const rotated = rotateKeyCommand(p, positional, flags, localMachine(), new Date())
        ;(rotated.isOk ? process.stdout : process.stderr).write(`${rotated.text}\n`)
        return rotated.isOk ? 0 : 1
      }
      if (positional[0] === 'key') {
        const made = config === null || typeof flags['machine'] !== 'string' ? { isOk: false, text: 'usage: scrum epic-team key --machine <name> (with SCRUM_STATE_DIR naming the new team)' } : makeKeyHere(config, flags['machine'], buildWorkerKeys())
        ;(made.isOk ? process.stdout : process.stderr).write(`${made.text}\n`)
        return made.isOk ? 0 : 1
      }
      return needConfig((cfg, prt) => {
        const epics = cfg.launch?.ticket?.epics
        const template = flags['template']
        if (positional[0] !== 'create' || positional[1] === undefined || typeof template !== 'string') return 'usage: scrum epic-team create <repo>#<n> --template <file> [--parent <unit>]'
        if (epics === undefined) return 'launch.ticket.epics is not set: it says where the teams of the Epics are'
        if (!existsSync(template)) return `the template ${template} is not a file`
        const parentUnit = typeof flags['parent'] === 'string' ? flags['parent'] : undefined
        return createEpicTeam({ epics, template: readFileSync(template, 'utf8'), talkDir: p.talk, remote: prt.remote, localMachine: localMachine(), keys: prt.workerKeys, schedule: scheduleHere(), repos: cfg.repos, ...(prt.writer.addAssigneeOption === undefined ? {} : { addAssigneeOption: prt.writer.addAssigneeOption }), ...(parentUnit === undefined ? {} : { parentUnit }) }, positional[1]).text
      })
    case 'request':
      return print(requestCli(p, positional, flags, positional[0] === 'add' ? await readStdin() : '', new Date(), addresseeCheckOf(p, config)))
    case 'init': {
      const dir = typeof flags['state-dir'] === 'string' ? flags['state-dir'] : stateDir()
      const result = initCommand(dir, dir === DEFAULT_STATE_DIR, SCRUM_CLI, flags)
      process.stdout.write(`${result.text}\n`)
      return result.ok ? 0 : 1
    }
    case 'schedule':
      return runSchedule(positional[0] ?? '', typeof flags.name === 'string' ? flags.name : '')
    case 'refresh': {
      return needConfig((c, ports) => {
        const snapshot = refreshSnapshot(p, c, new Date(), ports.board)
        // The copy follows the board as soon as it is read: what comes after it moves members and sends messages, which can take minutes.
        if (snapshot !== null) publishAfter(p, () => ports, new Date())
        const fundingProblem = refreshFundingDirs(ports, p.fundingDirs, new Date())
        const budgetProblem = refreshBudget(ports, p.budget, new Date())
        const grantsProblem = refreshGrants(ports, p.agentGrants, new Date())
        const mainProblem = refreshMainWatch(c, ports, p.mainChecks, new Date())
        const readerProblem = refreshReaderGate(c, ports, p.readerGate, new Date())
        noticeStep(p, c, new Date(), ports)
        settleTaken(p, c, new Date())
        serveDropSessions(p, c, new Date(), ports.agentRecords ?? null)
        const asked = askOwnerWhenOver(p, currentBudget(readBudgetRecord(p.budget), new Date()), new Date())
        const moved = snapshot === null ? null : autoMove(c, ports, { startFailuresPath: p.startFailures, memberSourcesPath: p.memberSources, memberMovesPath: p.memberMoves, memberOverPath: p.memberOver, paths: p, now: () => new Date(), sleep: sleepSync, signals: () => collectSignals(p, c, new Date(), ports.sessions) })
        const watchdog = { startFailuresPath: p.startFailures, paths: p, now: () => new Date(), sleep: sleepSync, signals: () => collectSignals(p, c, new Date(), ports.sessions) }
        const told = [...dropFinishedCiAcks(p, ports, snapshot, new Date()), ...continueIdle(c, ports, watchdog), ...checkStuck(c, ports, watchdog), ...turnOverTickets(c, ports, { ...watchdog, machine: localMachine() }, snapshot, existsSync), ...[tellLeadOfFindings(p, c, ports, new Date(), localMachine()), tellTicketLeads(p, c, ports, new Date(), localMachine()), sendRemoteReport(c, ports, { machine: localMachine(), now: () => new Date(), signals: watchdog.signals, ticketSessionsPath: p.ticketSessions, noted: () => noteOfThisMachine(p), usage: () => ticketUsageOfThisMachine(p, c, ports.transcripts, new Date(), spawnUsageIndex) }), tellUpperLead(c, ports, p.leadWait, aggregateMembers(watchdog.signals(), teamNamesOf(c)), new Date(), localMachine())].filter((line) => line !== null)]
        const note = `${told.map((line) => `\n${line}`).join('')}${fundingProblem === null ? '' : ` (the funding sources could not be read: ${fundingProblem})`}${budgetProblem === null ? '' : ` (the weekly budget could not be read: ${budgetProblem})`}${grantsProblem === null ? '' : ` (the grants of agent keys could not be read: ${grantsProblem})`}${mainProblem === null ? '' : ` (${mainProblem})`}${readerProblem === null ? '' : ` (${readerProblem})`}${moved === null ? '' : `\n${moved}`}${asked === null ? '' : `\n${asked}`}`
        const cost = snapshot === null ? '' : [describeCost(readCostRecord(p.graphqlCost), new Date()), describeUse(graphqlUseOf(new Date()))].filter((part) => part !== '').join('; ')
        return snapshot === null ? `Could not refresh (another process is refreshing, or an error; see ${p.errors})${note}` : `Refreshed ${snapshot.items.length} items${cost === '' ? '' : ` (${cost})`}${note}`
      })
    }
    case 'lint':
      return needConfig((c, ports) => lintCommand(p, c, flags, ports))
    case 'team':
      return needConfig((c, ports) => teamCommand(p, c, ports.sessions))
    case 'aims':
      return needConfig((c) => aimsOfState(p, c, loadSnapshot(p)?.items ?? [], new Date()))
    case 'graphql':
      return needConfig((_c, ports) => graphqlCommand(ports.board, new Date()))
    case 'freeze':
      return needConfig((cfg) => freezeCommand(p.freeze, cfg, { off: flags.off === true, reason: typeof flags.reason === 'string' ? flags.reason : undefined, until: typeof flags.until === 'string' ? flags.until : undefined, caller: process.env.SCRUM_NAME ?? '', record: (event) => appendLine(p.events, JSON.stringify(event)) }, new Date()))
    case 'ack':
      return print(ackCommand(p, positional, flags, config, new Date(), ports?.issues ?? null))
    case 'acks':
      return print(acksCommand(p))
    case 'report':
      return print(reportCommand(p, flags))
    case 'link-prs':
      return needConfig((c, ports) => {
        const result = linkPullRequests(p, c, new Date(), ports, { dryRun: flags['dry-run'] === true })
        const reasonOf = (plan: LinkPlan) => result.skipped.find((one) => one.plan === plan)?.reason
        const mark = (plan: LinkPlan) => (result.applied.includes(plan) ? ' (rewritten)' : reasonOf(plan) === undefined ? '' : ` (skipped: ${reasonOf(plan)})`)
        const lines = result.planned.map((plan) => `${plan.repo}#${plan.issue}: ${plan.entries.map((entry) => `#${entry.number}`).join(' ') || '(remove the pair of markers)'}${mark(plan)}`)
        const broken = result.broken.map((one) => `${one.repo}#${one.issue}: the markers are broken (only one of them, two or more pairs, or in reverse order). Not rewritten`)
        return [...lines, ...broken, `${result.planned.length} planned, ${result.applied.length} rewritten, ${result.skipped.length} skipped, ${result.broken.length} with broken markers`].join('\n')
      })
    case 'pass': {
      if (positional[0] === 'check') {
        if (config === null || ports === null) {
          print(`There is no configuration, or a value is missing: ${configPath()} (copy config.example.json and edit it)`)
          return 2
        }
        const checked = passCheckCommand(config, ports, positional, flags)
        print(checked.line)
        return checked.code
      }
      if (positional[0] === 'ready') {
        if (config === null || ports === null) {
          print(`There is no configuration, or a value is missing: ${configPath()} (copy config.example.json and edit it)`)
          return 2
        }
        const listed = passReadyCommand(config, ports, flags)
        if (listed.line !== '') print(listed.line)
        return listed.code
      }
      return needConfig((c, prt) => passCommand(p, c, prt, positional, flags, new Date()))
    }
    case 'alerts':
      return needConfig((c, ports) => alertsCommand(p, c, new Date(), ports))
    case 'dispatch':
      return needConfig((c, ports) => {
        if (flags.once !== true) return 'Usage: scrum dispatch --once [<name>...]'
        const now = new Date()
        if (isRefreshDue(p, c, now)) refreshSnapshot(p, c, now, ports.board)
        return formatOnce(dispatchOnce(p, c, now, ports, positional))
      })
    case 'forecast':
      return needConfig((c, ports) => forecastCommand(p, c, ports, flags))
    case 'metrics':
      return needConfig((c, ports) => metricsCommand(c, flags, { p, ports, now: new Date(), spawnRefresh, spawnUsageIndex }))
    case 'usage-index':
      return needConfig((c, ports) => {
        const done = runUsageIndex(p, c, ports.transcripts, new Date())
        return done === null ? 'Another process is reading the transcripts' : `Read ${done.files} transcripts; the index has ${done.rows} rows`
      })
    case 'checkpoint':
      return needConfig((c, ports) => checkpointCommand(p, c, ports))
    case 'points':
      return needConfig((c, prt) => (positional[0] === 'set' ? setPointsCommand(p, c, prt, positional, flags, new Date()) : pointsCommand(p, c)))
    case 'statusline': {
      const input = parseInput(await readStdin())
      return config === null || ports === null ? 0 : print(statuslineCommand(p, config, input, ports.sessions))
    }
    case 'install':
    case 'uninstall': {
      const targets = settingsTargets(flags, config)
      return print(typeof targets === 'string' ? targets : installCommand(p, command === 'install', targets, config?.hookTools ?? [], watchTimeoutSecondsOf(config)))
    }
    default:
      return print(USAGE)
  }
}

/**
 * A command that the service account carries out is sent on, and nothing else is done here: that account reads the state and writes the copy. Null where this
 * process carries the command out itself.
 */
function sentOn([command = 'help', ...rest]: readonly string[]): number | null {
  if (asksForHelp(rest)) return null
  const { positional, flags } = parseFlags(rest)
  const p = paths()
  const said = forwarded(command, positional, flags, { marker: p.viewMarker, stateDir: p.dir, uid: process.getuid?.() ?? -1, name: process.env.SCRUM_NAME, entryOf: buildServiceEntry })
  if (said === null) return null
  process.stdout.write(said.out)
  process.stderr.write(said.err)
  return said.status
}

const argv = process.argv.slice(2)
const sent = sentOn(argv)
if (sent !== null) process.exitCode = sent
else {
  try {
    process.exitCode = await main(argv).catch((error: unknown) => {
      if (!(error instanceof UnreadableState)) throw error
      process.stderr.write(`scrum: ${error.message}\n`)
      return 1
    })
  } finally {
    // After a command, also one that failed, the copy another account judges from is written again, for a team that has one.
    if (!LEAVES_THE_COPY.has(argv[0] ?? 'help')) publishAfter(paths(), buildPorts, new Date())
  }
}
