import { leadAckRefusal } from './alerts/lead-ack.ts'
import { noSessionAckRefusal } from './team/no-session.ts'
import { ticketWorkerRows } from './team/worker-rows.ts'
import { READER_RULE, readerAckRefusal } from './readergate/rules.ts'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { formatHour, hourOf } from './board/graphql-hour.ts'
import { readUse } from './board/graphql-use.ts'
import { sharedDir } from './board/shared.ts'
import { loadSnapshot, refreshSnapshot } from './board/snapshot.ts'
import { activeFreeze, freezeLine, readFreeze } from './freeze/freeze.ts'
import { answeredWaiting, waitedText } from './requests/answered.ts'
import { readRequests } from './requests/store.ts'
import { runCheckpoint } from './sprint/checkpoint-run.ts'
import { localClock } from './sprint/checkpoints.ts'
import { loadCompletions } from './sprint/completion.ts'
import { busyMinutesOf } from './sprint/busy.ts'
import { formatPoints } from './sprint/report.ts'
import { loadCountingHistory } from './sprint/counting-history.ts'
import type { Config } from './config.ts'
import { specOf } from './members/plan.ts'
import { recordAck } from './findings/record-ack.ts'
import { OVERRUN_RULE, parseDuration, type Ack } from './findings/acks.ts'
import { formatFinding, formatStatusline } from './findings/format.ts'
import { collectSignals, lintAll, loadContext } from './findings/lint.ts'
import { ensureConfig, updateSettings, withHooks, withoutHooks } from './install.ts'
import { formatReport, type MetricsEvent } from './metrics/events.ts'
import { readJson, readText, type Paths } from './store.ts'
import { resolveIdentity, roleOf } from './team/identity.ts'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { talkOf } from './agency-runtime/config.ts'
import { keepsAgentsOut, type WorkPorts } from './agency-runtime/work-ops.ts'
import { alertsOf } from './alerts/config.ts'
import { dispatchOf, teamNamesOf } from './config.ts'
import { checkIdleAck, type IdleAckCheck } from './dispatch/idle-ack.ts'
import { idleAckRefusal } from './dispatch/idle-ack-work.ts'
import { checkOverrunAck } from './sprint/overrun-ack.ts'
import type { BoardSource, IssueThread, Ports, SessionDirectory } from './ports/index.ts'
import { OWNER_RULE_LINES } from './hooks/pr-owner-guard.ts'
import { guardsKeyFolders } from './tickets/key-scope.ts'
import { readTicketSessions } from './tickets/sessions.ts'
import { ticketLines } from './tickets/team-lines.ts'

export type Flags = Readonly<Record<string, string | true>>

/** Flags that take no value. The next word is not taken as the value but stays a positional argument (so that the name in scrum dispatch --once <name> does not become the flag's value). */
const SWITCH_FLAGS: ReadonlySet<string> = new Set(['once', 'json', 'refresh', 'dry-run', 'refused', 'off', 'unassigned', 'adopts-unassigned', 'status-only'])

/** Whether the arguments ask for help (`--help` or `-h`). A command that is asked for help prints its usage and does nothing else, whatever else it was given. */
export const asksForHelp = (args: readonly string[]): boolean => args.some((arg) => arg === '--help' || arg === '-h')

export function parseFlags(args: readonly string[]): { readonly positional: readonly string[]; readonly flags: Flags } {
  const positional: string[] = []
  const flags: Record<string, string | true> = {}
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? ''
    if (!arg.startsWith('--')) {
      positional.push(arg)
      continue
    }
    const next = args[i + 1]
    if (SWITCH_FLAGS.has(arg.slice(2))) flags[arg.slice(2)] = true
    else if (next !== undefined && !next.startsWith('--')) {
      flags[arg.slice(2)] = next
      i++
    } else flags[arg.slice(2)] = true
  }
  return { positional, flags }
}

/** Whether a member runs as an operating-system user: only then is the tmux server asked about the clipboard. */
const hasUserMember = (config: Config): boolean => teamNamesOf(config).some((name) => specOf(config, name).user !== undefined)

export function lintCommand(p: Paths, config: Config, flags: Flags, ports: Pick<Ports, 'board' | 'sessions' | 'members'>): string {
  const now = new Date()
  const snapshot = flags.refresh === true ? refreshSnapshot(p, config, now, ports.board) : undefined
  const { active, acked } = lintAll({ ...loadContext(p, config, now, ports.sessions, snapshot ?? undefined), isClipboardOpen: hasUserMember(config) && ports.members.clipboardAcceptsPrograms?.() === true })
  if (flags.json === true) return JSON.stringify({ active, acked }, null, 2)
  const fetchedAt = readJson<{ fetchedAt?: string }>(p.snapshot, {}).fetchedAt ?? 'not fetched'
  const lines = active.length === 0 ? ['No findings'] : active.map(formatFinding)
  const frozen = activeFreeze(readFreeze(p.freeze), now)
  return [`Board copy: ${fetchedAt}`, ...(frozen === null ? [] : [freezeLine(frozen)]), ...lines, `${acked.length} acknowledged (scrum acks)`].join('\n')
}

export function teamCommand(p: Paths, config: Config, sessions: SessionDirectory): string {
  const now = new Date()
  const context = loadContext(p, config, now, sessions)
  const workerRows = ticketWorkerRows(p, config, context.members, collectSignals(p, config, now, sessions, true), now)
  const rows = context.members.map((member) => {
    const worker = workerRows.get(member.name)
    if (worker !== undefined) return `${member.name}\t${worker}`
    const minutes = member.since === null ? '' : ` ${Math.floor((now.getTime() - Date.parse(member.since)) / 60_000)} min`
    return `${member.name}\t${member.state}${minutes}`
  })
  // A member that idles while ready work waits is named under the table, with the work and the standby reason.
  const waiting = lintAll(context).active.filter((finding) => finding.rule === 'T-READY-WAITS').map((finding) => finding.message)
  // An answered request waits for the member that filed it; it is named with how long the answer has waited, so that a silent member is not taken for a slow one.
  const answered = answeredWaiting(readRequests(p)).filter((wait) => context.members.some((member) => member.name === wait.member)).map((wait) => `${wait.member}: the owner answered ${wait.id} "${wait.title}" ${waitedText(wait.answeredAt, now)} ago; it waits for ${wait.member}`)
  const frozen = activeFreeze(readFreeze(p.freeze), now)
  return [...(frozen === null ? [] : [freezeLine(frozen)]), ...rows, ...waiting, ...answered, ...ticketLines(readTicketSessions(p.ticketSessions), now)].join('\n')
}

/** The check of a T-IDLE acknowledgement. If there is no config, the reason cannot be checked, so nothing is recorded. */
function checkIdle(config: Config | null, reason: string, durationMs: number, now: Date): IdleAckCheck {
  if (config === null) return { ok: false, message: 'There is no configuration, so a T-IDLE acknowledgement cannot be recorded' }
  return checkIdleAck({ reason, durationMs, now, config })
}

export function ackCommand(
  p: Paths,
  positional: readonly string[],
  flags: Flags,
  config: Config | null = null,
  now: Date = new Date(),
  issues: Pick<IssueThread, 'comments'> | null = null,
): string {
  const [rule, subject] = positional
  const reason = typeof flags.reason === 'string' ? flags.reason : null
  const duration = typeof flags.for === 'string' ? parseDuration(flags.for) : null
  const until = typeof flags.until === 'string' ? new Date(flags.until) : duration === null ? null : new Date(now.getTime() + duration)
  if (!rule || !subject || reason === null || until === null || Number.isNaN(until.getTime())) {
    return 'Usage: scrum ack <rule> <subject> (--for 2h | --until 2026-10-09T22:00+09:00) --reason "<reason>"'
  }
  const idle = rule === 'T-IDLE' ? checkIdle(config, reason, until.getTime() - now.getTime(), now) : null
  if (idle !== null && !idle.ok) return idle.message
  const work = rule === 'T-IDLE' && config !== null ? idleAckRefusal(p, config, subject, now) : null
  if (work !== null) return work
  const slotAt = idle?.ok === true ? idle.slotAt : null
  const waitsOn = idle?.ok === true ? (idle.waitsOn ?? null) : null
  const noSession = rule === 'T-NO-SESSION' ? noSessionAckRefusal(until.getTime() - now.getTime()) : null
  if (noSession !== null) return noSession
  const leadRefusal = leadAckRefusal(rule, until.getTime() - now.getTime())
  if (leadRefusal !== null) return leadRefusal
  const readerRefusal = rule === READER_RULE ? readerAckRefusal(subject, reason, until.getTime() - now.getTime()) : null
  if (readerRefusal !== null) return readerRefusal
  const overrun = rule === OVERRUN_RULE ? checkOverrunAck(p, subject, config, now, issues) : null
  if (overrun !== null && !overrun.ok) return overrun.message
  const basis = overrun?.ok === true ? overrun.basis : null
  const ack: Ack = {
    rule,
    subject,
    until: until.toISOString(),
    reason,
    at: now.toISOString(),
    ...(slotAt === null ? {} : { slotAt }),
    ...(waitsOn === null ? {} : { waitsOn }),
    ...(basis === null ? {} : { basis }),
  }
  recordAck(p, ack, now)
  return `Acknowledged: ${rule} ${subject} (until ${ack.until}) ${reason}`
}

export function acksCommand(p: Paths): string {
  const now = Date.now()
  const live = readJson<readonly Ack[]>(p.acks, []).filter((ack) => Date.parse(ack.until) > now)
  const basisText = (a: Ack): string => (a.basis !== undefined ? ` (basis: ${a.basis})` : a.rule === OVERRUN_RULE ? ' (no record of how the overrun was handled, so the finding stays)' : '')
  return live.length === 0 ? 'No acknowledged exceptions' : live.map((a) => `${a.rule} ${a.subject} until ${a.until}: ${a.reason}${basisText(a)}`).join('\n')
}

export function reportCommand(p: Paths, flags: Flags): string {
  const since = typeof flags.since === 'string' ? new Date(`${flags.since}T00:00:00+09:00`) : new Date(Date.now() - 86_400_000)
  const events = readText(p.events)
    .split('\n')
    .filter((line) => line !== '')
    .flatMap((line): readonly MetricsEvent[] => {
      try {
        return [JSON.parse(line) as MetricsEvent]
      } catch {
        return []
      }
    })
  return formatReport(events, since)
}

/** Called from the statusline. Only in the TechLead's session, returns a short display from the board copy. It does not go to fetch the board. */
export function statuslineCommand(p: Paths, config: Config, input: Record<string, unknown>, sessions: SessionDirectory): string {
  const sessionId = typeof input.session_id === 'string' ? input.session_id : ''
  const now = new Date()
  const identity = sessionId === '' ? null : resolveIdentity(p, sessionId, now, config, sessions)
  if (identity === null || roleOf(identity.name, config) !== 'techlead') return ''
  return formatStatusline(lintAll(loadContext(p, config, now, sessions)).active)
}

export function installCommand(p: Paths, isInstall: boolean, targets: readonly string[], tools: readonly string[] = [], watchSeconds?: number): string {
  const bin = fileURLToPath(new URL('../bin/scrum', import.meta.url))
  const lines = targets.map((path) => {
    const backup = updateSettings(path, (settings) => (isInstall ? withHooks(settings, bin, tools, watchSeconds) : withoutHooks(settings)))
    return `${isInstall ? 'Added' : 'Removed'}: the hooks in ${path} (${backup === null ? 'a new file' : `backup: ${backup}`})`
  })
  const created = isInstall && ensureConfig(p)
  return [...lines, created ? `Created the configuration: ${p.dir}/config.json` : ''].filter((line) => line !== '').join('\n')
}

/** From the configured script names, writes the patterns that bin/scrum reads. Writes only when the content changes. */
export function writeShellPatterns(p: Paths, config: Config, ports: Pick<Ports, 'actions'> & WorkPorts): void {
  const { post, pre } = ports.actions.shellPatterns()
  // Line 2 is what starts node before a call; empty, it starts node before every one. The owner rule's lines are among them in every team that has the rule, whatever else it has
  const asked = pre === '' || config.mergeNotice === undefined ? pre : `${pre}|${OWNER_RULE_LINES}`
  // Line 3: whether to start the member's watch (hand over the next work once free). bin/scrum reads it to decide whether to start node in a member's watch
  // Line 4: whether to start the liaison's watch (advance stall detection and receive the text to send to the liaison). 1 only when the liaison's name is set
  const alerts = alertsOf(config)
  const liaisonFlag = alerts.enabled && alerts.liaison !== undefined ? '1' : '0'
  // Line 5: the TechLead's name. Line 6: the members' names, joined with `|`. bin/scrum tells the role of a session that has `SCRUM_NAME` from these, in the shell,
  // so that a member's tool call does not start node (about 0.2 CPU-s and, on a loaded machine, seconds, for every call)
  // A member's watch also starts when messages or notices are on: it looks at the member's inbox
  const memberWatch = dispatchOf(config).enabled || talkOf(config) !== null || config.mergeNotice !== undefined
  // Line 7: whether the PreToolUse guard also keeps an agent from the runtime command, the configuration and the message store (see hooks/self-guard.ts)
  // Line 8: whether the team keeps its agents from a folder of keys, which is when bin/scrum asks node about every PreToolUse call, whatever its words are
  // Line 9: whether the hooks send agents' timelines (launch.mcp.timeline), which is when bin/scrum asks node about the calls that change one
  const content = `${post}\n${asked}\n${memberWatch ? '1' : '0'}\n${liaisonFlag}\n${config.techlead}\n${config.members.join('|')}\n${keepsAgentsOut(config, ports) ? '1' : '0'}\n${guardsKeyFolders(config) ? '1' : '0'}\n${config.launch?.mcp?.timeline === true ? '1' : '0'}\n`
  if (readText(p.shellPatterns) === content) return
  mkdirSync(dirname(p.shellPatterns), { recursive: true })
  writeFileSync(p.shellPatterns, content)
}

export function checkpointCommand(p: Paths, config: Config, ports: Pick<Ports, 'board' | 'writer'>): string {
  const now = new Date()
  const record = runCheckpoint(p, config, now, ports)
  if (record === null) return 'No checkpoint to record (the last one is already recorded, or there is no sprint configuration)'
  const over = record.items.filter((item) => item.over !== null && item.over > 0).length
  const clock = config.sprint === undefined ? record.scheduledFor : localClock(Date.parse(record.scheduledFor), config.sprint)
  return [`Recorded checkpoint ${clock}. ${record.items.length} In Progress, ${over} overrun`, pointsCommand(p, config)].join('\n')
}

export function pointsCommand(p: Paths, config: Config): string {
  const snapshot = loadSnapshot(p) ?? { fetchedAt: new Date(0).toISOString(), items: [], openIssues: [] }
  const now = new Date()
  const busy = config.sprint === undefined ? new Map<string, number>() : busyMinutesOf(p, config, snapshot.items, now)
  return formatPoints(snapshot, loadCountingHistory(p, now), config, now, loadCompletions(p), busy)
}

/**
 * `scrum graphql`: the hour's GraphQL points of the whole login against what the harness of this machine counted of them, with the harness's part by team and by
 * kind of call. The account's own count comes from `rate_limit`, which costs no points.
 */
export function graphqlCommand(board: Pick<BoardSource, 'shared'>, now: Date, directory: string | null = sharedDir()): string {
  const report = hourOf(directory === null ? [] : readUse(directory), board.shared?.allowance?.() ?? null, now)
  const parts = board.shared?.keyParts
  const key = parts === undefined || board.shared === undefined ? '' : `\n\nThe board copy this team shares: ${board.shared.key}\n  made of ${Object.entries(parts).map(([name, value]) => `${name}=${value}`).join(' ')}`
  return `${formatHour(report, now, directory !== null)}${key}`
}
