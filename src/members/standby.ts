import { label } from '../board/rules.ts'
import type { Snapshot } from '../board/types.ts'
import { isAssignedTo, type Config } from '../config.ts'
import { usageOffsetMinutes } from '../agency-runtime/config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import { SCRUM_CLI } from '../cli-path.ts'
import type { OwnerRequest } from '../requests/types.ts'
import { readJson, readRecords, writeJson } from '../store.ts'
import type { MemberState } from '../team/types.ts'
import { baseName } from '../usage/attribution.ts'
import { isWaitOver, waitedIssues, waitRefOf } from './standby-wait.ts'

/** A member the lead keeps running and idle on purpose: an idle session costs nothing, and stopping and resuming it costs a re-read of its conversation. */
export type Standby = {
  readonly name: string
  readonly reason: string
  readonly since: string
  /** When it ends by itself; absent when it lasts until the member gets an item or it is turned off */
  readonly until?: string
  readonly by: string
  /**
   * A budget hold: the lead parks the member to save the week's usage, so the mark holds while the member keeps an issue In Progress (a plain standby ends
   * when the member gets an item). No continuation text and no hand-over or nudge reaches the member until `until` or until the lead lifts it.
   */
  readonly isBudgetHold?: boolean
  /**
   * A hold for a wait: the member holds an issue In Progress and cannot go on until something outside its work happens (a commit signature, a person's reply),
   * so the lead keeps it quiet for a bounded time (`until` is always set). It holds as a budget hold does, while the member keeps an item, and ends at `until` or with `--off`.
   */
  readonly isWaitHold?: boolean
  /**
   * What the member waits for, when the reason says `waits for <ref>` (a request id, an issue or a pull request): the dispatch hands the member work other than that
   * while the standby stays, and it ends when what is waited for is answered, closed or merged, not when the member gets an item.
   */
  readonly waitsFor?: string
}

/** Whether a mark is a hold: it stays in force while the member keeps an item In Progress, and no continuation, hand-over or nudge reaches the member. */
const isHold = (one: Standby): boolean => one.isBudgetHold === true || one.isWaitHold === true

export const readStandby = (path: string): readonly Standby[] => readJson<readonly Standby[]>(path, [])

/** The open issues of the team that are the member's: In Progress or Next with the member as assignee. */
function itemsOf(snapshot: Snapshot | null, config: Config, name: string): readonly string[] {
  return (snapshot?.items ?? [])
    .filter((item) => item.kind === 'issue' && item.state === 'OPEN' && isAssignedTo(item.assignee, name) && (item.status === config.statuses.doing || item.status === config.statuses.next))
    .map(label)
}

export type StandbyEnd = 'item' | 'until' | 'answer' | 'wait'

export type StandbyView = { readonly active: readonly Standby[]; readonly ended: readonly { readonly standby: Standby; readonly why: StandbyEnd }[] }

/**
 * Which marks are in force now, and which have ended and why: the member got an item, `until` has passed, or the owner answered a request the member filed
 * (`answers` says, for each member, when the latest answer came; a standby that began before it ends, since an answer is work to act on, and one that began
 * after it was set by the lead knowing of the answer). A budget hold ends by `until` or by the lead only: it keeps the member quiet whatever comes. A standby that
 * waits for a reference (`waitsFor`) ends when that is answered, closed or merged (`requests` and the board copy say), and by `until`. Pure.
 */
export function viewStandby(records: readonly Standby[], snapshot: Snapshot | null, config: Config, now: Date, answers: ReadonlyMap<string, string> = new Map(), requests: readonly OwnerRequest[] = []): StandbyView {
  const ended: { readonly standby: Standby; readonly why: StandbyEnd }[] = []
  const active = records.filter((one) => {
    if (one.until !== undefined && Date.parse(one.until) <= now.getTime()) return (ended.push({ standby: one, why: 'until' }), false)
    if (isHold(one)) return true
    // A member that waits for something is handed other work, so getting an item does not end it: the end of the wait does.
    if (one.waitsFor !== undefined) return isWaitOver(one.waitsFor, snapshot, requests) ? (ended.push({ standby: one, why: 'wait' }), false) : true
    if (itemsOf(snapshot, config, one.name).length > 0) return (ended.push({ standby: one, why: 'item' }), false)
    const answeredAt = answers.get(one.name)
    if (answeredAt !== undefined && Date.parse(answeredAt) > Date.parse(one.since)) return (ended.push({ standby: one, why: 'answer' }), false)
    return true
  })
  return { active, ended }
}

/** Whether a member is on standby now (a mark in force). */
export const isOnStandby = (records: readonly Standby[], snapshot: Snapshot | null, config: Config, name: string, now: Date): boolean =>
  viewStandby(records, snapshot, config, now).active.some((one) => one.name === name)

/** Whether a member is on a hold now (for the budget or for a wait): a standby marked as one, in force, whatever the member has In Progress. */
export const isOnHold = (records: readonly Standby[], snapshot: Snapshot | null, config: Config, name: string, now: Date): boolean =>
  viewStandby(records, snapshot, config, now).active.some((one) => one.name === name && isHold(one))

/**
 * The issues the member's standby waits for, as the dispatch reads them: the issues the wait stands for (see `waitedIssues`), or, when it names none (a request about no
 * issue), the member's own In Progress issues, which are what it cannot go on with. An empty set when the member is not on a standby that waits for a reference.
 */
export function waitedByMember(records: readonly Standby[], snapshot: Snapshot | null, config: Config, name: string, now: Date, requests: readonly OwnerRequest[] = []): ReadonlySet<string> {
  const waits = viewStandby(records, snapshot, config, now, new Map(), requests).active.filter((one) => one.name === name && one.waitsFor !== undefined)
  const named = waits.flatMap((one) => [...waitedIssues(one.waitsFor ?? '', snapshot, requests)])
  if (waits.length === 0 || named.length > 0) return new Set(named)
  return new Set((snapshot?.items ?? []).filter((item) => item.kind === 'issue' && item.state === 'OPEN' && isAssignedTo(item.assignee, name) && item.status === config.statuses.doing).map(label))
}

/**
 * The one issue of each member on a standby that waits, which the count of its In Progress items leaves out (B-DOING-MANY): the issue the wait stands for, when it is the
 * member's own In Progress one; for a wait that names none, the member's In Progress issue when it has exactly one. Never more than one for a member, and never an issue of someone
 * else, so a standby is no way to keep several In Progress issues.
 */
export function leftOutOfCount(records: readonly Standby[], snapshot: Snapshot | null, config: Config, now: Date, requests: readonly OwnerRequest[] = []): ReadonlySet<string> {
  const own = (name: string) => (snapshot?.items ?? []).filter((item) => item.kind === 'issue' && item.state === 'OPEN' && isAssignedTo(item.assignee, name) && item.status === config.statuses.doing)
  const left = viewStandby(records, snapshot, config, now, new Map(), requests).active.flatMap((one) => {
    if (one.waitsFor === undefined) return []
    const named = waitedIssues(one.waitsFor, snapshot, requests)
    const mine = own(one.name)
    const waited = named.size > 0 ? mine.filter((item) => named.has(label(item))) : mine
    const [only] = waited
    return waited.length === 1 && only !== undefined && (named.size > 0 || mine.length === 1) ? [label(only)] : []
  })
  return new Set(left)
}

/** Drops the marks that have ended, so that a member that took an item and is idle again is not on standby without the lead saying so. */
export function pruneStandby(path: string, snapshot: Snapshot | null, config: Config, now: Date, answers: ReadonlyMap<string, string> = new Map(), requests: readonly OwnerRequest[] = []): void {
  const records = readStandby(path)
  const { active } = viewStandby(records, snapshot, config, now, answers, requests)
  if (active.length !== records.length) writeJson(path, active)
}

/** The deadline of `--until`: a time (`2026-12-01T09:00:00Z`), a clock time in the team's zone (`17:30`, the next one), or a length (`90m`, `4h`). */
export function parseUntil(text: string, now: Date, config: Config): Date | null {
  const length = /^(\d{1,4})([mh])$/.exec(text)
  if (length !== null) return new Date(now.getTime() + Number(length[1]) * (length[2] === 'h' ? 3_600_000 : 60_000))
  const clock = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text)
  if (clock !== null) {
    const shift = usageOffsetMinutes(config) * 60_000
    const local = new Date(now.getTime() + shift)
    const today = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), Number(clock[1]), Number(clock[2])) - shift
    return new Date(today > now.getTime() ? today : today + 86_400_000)
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text)) return null
  const at = Date.parse(text)
  return Number.isNaN(at) ? null : new Date(at)
}

export type StandbyRequest = { readonly name: string; readonly off: boolean; readonly reason: string | undefined; readonly until: string | undefined; readonly caller: string; readonly isBudgetHold?: boolean; readonly isWaitHold?: boolean }

/** Whether the caller is the lead: the session of the lead, or a person at a terminal (no session name). A member's session is not. */
export const isLeadCaller = (caller: string, config: Config): boolean => caller === '' || baseName(caller) === config.techlead

/** `scrum member standby <name> [--until <time>] --reason <text>` and `--off`. Returns the text to print. */
export function standbyCommand(path: string, config: Config, request: StandbyRequest, now: Date): string {
  const { name } = request
  if (!isLeadCaller(request.caller, config)) return `only the lead (${config.techlead}) puts a member on standby; this session is ${request.caller}`
  if (!config.members.includes(name)) return `${name} is not a member of this team (${config.members.join(', ')})`
  const records = readRecords<Standby>(path)
  if (request.off) {
    if (!records.some((one) => one.name === name)) return `${name} is not on standby`
    writeJson(path, records.filter((one) => one.name !== name))
    return `${name}: standby ended`
  }
  const reason = request.reason?.trim() ?? ''
  if (reason === '') return '--reason is needed: say why the member is kept idle (it is shown in `scrum member list`)'
  const until = request.until === undefined ? null : parseUntil(request.until, now, config)
  if (request.until !== undefined && (until === null || until.getTime() <= now.getTime())) return '--until must be a time in the future: 17:30, 4h, 90m, or 2026-12-01T09:00:00Z'
  if (request.isWaitHold === true && until === null) return '--hold needs --until: a hold for a wait lasts a bounded time, so that T-IDLE is back when it runs out'
  const isHeld = request.isBudgetHold === true || request.isWaitHold === true
  const waitsFor = isHeld ? null : waitRefOf(reason, config)
  const mark: Standby = { name, reason, since: now.toISOString(), by: request.caller === '' ? 'terminal' : request.caller, ...(until === null ? {} : { until: until.toISOString() }), ...(request.isBudgetHold === true ? { isBudgetHold: true } : {}), ...(request.isWaitHold === true ? { isWaitHold: true } : {}), ...(waitsFor === null ? {} : { waitsFor }) }
  writeJson(path, [...records.filter((one) => one.name !== name), mark])
  const ends = waitsFor !== null ? `it ends when ${waitsFor} is answered, closed or merged (the dispatch hands the member other work meanwhile), or with ${SCRUM_CLI} member standby ${name} --off` : isHeld ? `it holds while the member has an item In Progress, and ends ${until === null ? 'only' : 'at that time or'} with ${SCRUM_CLI} member standby ${name} --off` : `it ends when the member gets an item or the owner answers a request it filed, or with ${SCRUM_CLI} member standby ${name} --off`
  return `${name}: on ${request.isWaitHold === true ? 'a hold for a wait' : request.isBudgetHold === true ? 'a budget hold' : 'standby'}${until === null ? '' : ` until ${until.toISOString()}`} (${reason}); ${ends}`
}

/** What \`scrum member list\` adds to a member's line. */
export function standbyNote(standby: Standby | undefined): string {
  return standby === undefined ? '' : ` [${standby.isWaitHold === true ? 'hold' : standby.isBudgetHold === true ? 'budget hold' : 'standby'} since ${standby.since.slice(0, 16)}Z${standby.until === undefined ? '' : ` until ${standby.until.slice(0, 16)}Z`}: ${standby.reason}]`
}

const minutesSince = (iso: string, now: Date): number => Math.floor((now.getTime() - Date.parse(iso)) / 60_000)

/**
 * T-STANDBY-BUSY: a member on standby has been busy for a long time and has no item. The lead said it idles on purpose, so it should not be working; the mark
 * is stale (the member took on work without an issue). The lead ends it or puts the work on the board.
 */
export function lintStandbyBusy(active: readonly Standby[], members: readonly MemberState[], config: Config, now: Date): readonly Finding[] {
  return active.flatMap((standby) => {
    const member = members.find((one) => one.name === standby.name)
    if (member === undefined || member.state !== 'busy' || member.since === null) return []
    const minutes = minutesSince(member.since, now)
    if (minutes < config.untrackedMinutes) return []
    return [
      makeFinding({
        rule: 'T-STANDBY-BUSY',
        subject: standby.name,
        keySuffix: member.since,
        severity: 'medium',
        minutes,
        message: `${standby.name} is on standby (${standby.reason}) but has been busy for ${minutes} minutes with no item on the board, so the mark is stale`,
        fix: `Put what ${standby.name} is doing on the board and assign it, or end the standby with ${SCRUM_CLI} member standby ${standby.name} --off`,
      }),
    ]
  })
}
