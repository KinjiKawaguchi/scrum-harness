import { parseReaderGate, type ReaderGateConfig } from './readergate/config.ts'
import { parseFreeze, type FreezeConfig } from './freeze/leads.ts'
import { parseMergeNotice, type MergeNoticeConfig } from './notices/config.ts'
import { readHeldDelegations } from './settings/holders.ts'
import { withOperations, type OrgOperations, type SectionReaders, type TeamContext } from './config-operations.ts'
import { parseStaffing, type StaffingConfig } from './team/staffing-config.ts'
import { readAppliedState } from './settings/applied.ts'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseLinks, type LinksConfig } from './links/config.ts'
import { parseAlerts, parseAlertsFromDefinition, type AlertsConfig } from './alerts/config.ts'
import { readRuntime, type RuntimeConfig } from './agency-runtime/config.ts'
import { parseAdapterModule, type AdaptersConfig } from './adapter-module.ts'
import { parseOffBoardScope, type OffBoardScope } from './board/off-board-scope.ts'
import { parseTeamScope, type TeamScope } from './board/team-scope.ts'
import { readLaunch, type LaunchConfig, type LaunchProblem } from './members/config.ts'
import { launchFromDefinition } from './members/launch-operations.ts'
import { parseOtherTeams, parseOtherTeamsFromDefinition, parseUpperLeadFromDefinition, type OtherTeamsConfig } from './otherteams/config.ts'
import { isConfigPath } from './paths.ts'
import { isToolPattern } from './command-tools.ts'
import { withConfigAliases } from './compat.ts'
import { isPromptLead, type PromptLead } from './tickets/liveness-config.ts'

export type StatusNames = {
  readonly backlog: string
  readonly next: string
  readonly doing: string
  readonly release: string
  readonly done: string
}

/** Values specific to the board and the team. Written only in the config file (~/.claude/scrum/config.json) and not held in the source. */
export type ProjectConfig = {
  readonly projectId: string
  readonly repos: readonly string[]
  /** The repository that the board-rewriting scripts (scripts) point at with only a number */
  readonly defaultRepo: string
  readonly fields: {
    readonly status: string
    readonly reason: string
    readonly since: string
    readonly owner: string
    readonly assignee: string
    /** The single-select field that says what kind of work an item is (New feature, Improvement, ...). Optional: when absent it is not read */
    readonly workType?: string
    /** The number field that holds an item's points. Optional: `scrum forecast` reads it. With a `sprint` section its `pointsField` is read instead (and for the same purpose) */
    readonly points?: string
    /** The single-select field that holds an item's priority (highest, high, medium, low, deferred). Optional: it is read as "Priority" when absent */
    readonly priority?: string
  }
  readonly statusFieldId: string
  readonly statuses: StatusNames
  readonly reasonNone: string
  /** Optional, for a board that has a Status for blocked: an item with no blocked reason is given the reason `reasonNone` when it is taken, unless its Status is this one. Not set: the board has no such Status, and only a reason other than `reasonNone` says an item is blocked. */
  readonly blockedStatus?: string
  readonly reasonJudge: string
  readonly ownerUser: string
  readonly excludeAuthors: readonly string[]
  readonly techlead: string
  /** The names whose sessions are the team's for the guard besides those with a role, when the definition's are in use: the file's lead, members and liaison, and every agent of the team that the definition lists, a member or not */
  readonly guardedNames?: readonly string[]
  readonly members: readonly string[]
}

/** The strength of the checks. It can be overridden in the config file. */
export type Tuning = {
  readonly wipLimit: number
  readonly staleBlockDays: number
  /** Hours after which an In Progress item that its assignee has not touched is reported (T-DOING-UNTOUCHED) */
  readonly doingStaleHours: number
  readonly idleMinutes: number
  readonly waitingMinutes: number
  readonly untrackedMinutes: number
  readonly refreshSeconds: number
  readonly isStopBlockEnabled: boolean
}

/**
 * Names of the scripts that rewrite the board. When set, the command is shown as how to fix a finding, and the hook reads their execution and
 * corrects the board copy. The shape of the arguments is fixed (see each item below). If absent, how to fix is given as text, and only gh commands are read.
 */
export type BoardScripts = {
  /** <number> <Status> (the item as `<repository name>#<number>` when `scriptsTakeRepo` is on) */
  readonly setStatus?: string
  /** <number> <blocked reason> [YYYY-MM-DD] */
  readonly setReason?: string
  /** <number> <assignee> */
  readonly setAssignee?: string
  /** <Status> <repository name#number>... */
  readonly bulkStatus?: string
  /** <owner/repo> <PR number> */
  readonly mergePr?: string
  /** The word passed when unassigning */
  readonly clearValue?: string
}

/** Team-specific names and tools used in the text of findings and in how to fix them. */
export type Adapters = {
  /** The name used in text to refer to the person who makes decisions (ownerUser) */
  readonly ownerLabel: string
  readonly scripts: BoardScripts
  /**
   * Whether the scripts of `scripts` take an item as `<repository name>#<number>` as well as a bare number of `defaultRepo`. A bare number is only an item when the
   * script's own default repository is `defaultRepo`; several teams share a board and the same number exists in several repositories, so with this on, a fix hint
   * names every item with its repository (`set-status app#12 Done`, as the text of the finding does, by its short name: two repositories of different owners with one name on a board cannot be told apart by it) and never a bare number. Off by default: a script that takes
   * only a number keeps its hint (a number of `defaultRepo`, and words for an item of another repository).
   */
  readonly scriptsTakeRepo?: boolean
}

/**
 * Sprint checkpoints and story points. If absent, this feature does not run.
 * Effort is counted as the number of checkpoints crossed while in In Progress (excluding checkpoints during a stall and checkpoints when all sessions were stalled),
 * and compared with the budget decided from the points.
 */
export type SprintConfig = {
  /** The times of day of the daily checkpoints ("HH:MM") */
  readonly checkpoints: readonly string[]
  /** The time zone offset of the checkpoint times ("+09:00") */
  readonly utcOffset: string
  /** The name of the Number field into which story points are put */
  readonly pointsField: string
  /** The name of the Number field into which the harness writes the number of exceeded checkpoints. If absent, it is not written to the board */
  readonly overrunField?: string
  /** The budget number of checkpoints per point. A point not among the keys is regarded as not being in the tiers */
  readonly pointBudgets: Readonly<Record<string, number>>
}

/**
 * Hands the next work to a free member without going through the LLM (rule A-DISPATCH). If absent or enabled is not true, it does not run.
 * It holds only the team-specific values used for the handover text and the selection conditions.
 */
export type DispatchConfig = {
  readonly enabled: boolean
  /** The handover text's "branch off origin/<this>" and "the PR targets <this>" */
  readonly baseBranch: string
  /** An issue with a label of this name is not handed over (the not-to-hand-over mark) */
  readonly skipLabels: readonly string[]
  /** The name of the Number field that decides the hand-over order (smaller comes first). If absent, items are not ordered by the field */
  readonly orderField?: string
  /** The time zone offset of the time in the acknowledgement reason "slot HH:MM" */
  readonly utcOffset: string
  /** The day's rules (one line each) added at the end of the handover text */
  readonly notes: readonly string[]
  /** The names of the members to hand over to automatically. If absent, everyone in the config's members */
  readonly members?: readonly string[]
  /** The directory where the scripts of scripts are. If absent, they are looked up from PATH by name as is */
  readonly scriptDir?: string
  /** On handover, creates a branch linked to the issue as `<this>/<number>` from the head of baseBranch. If absent, none is created */
  readonly linkedBranchPrefix?: string
  /** What is done with work that has no priority (its own or its epic's): `last` hands it over after `low` (the default), `skip` does not hand it over. `deferred` work is never handed over */
  readonly unprioritized?: 'last' | 'skip'
}

export const DEFAULT_DISPATCH: DispatchConfig = { enabled: false, baseBranch: 'main', skipLabels: [], utcOffset: '+09:00', notes: [] }

export type Config = ProjectConfig &
  Tuning &
  Adapters & { /** The board's team field, read into each item (`item.team`) by a team that has no `team` section, so that it reads the same board copy as the teams that have one; it scopes nothing */ readonly boardTeamField?: string; /** How the org definition names the unit of the team that carries an Epic, with `{number}` for the Epic's number (for example `epic-{number}`): an Epic of the default repository whose number gives the id of a unit that has a team is that team's, whatever its Team value on the board is */ readonly epicTeamName?: string; readonly sprint?: SprintConfig; readonly dispatch?: DispatchConfig; readonly links?: LinksConfig; readonly alerts?: AlertsConfig; /** The lead of other teams on this machine reads their findings (see `otherteams/`) */ readonly otherTeams?: OtherTeamsConfig; readonly runtime?: RuntimeConfig; /** What the runtime section holds that is not read (M-RUNTIME-UNREAD) */ readonly runtimeProblems?: readonly string[]; readonly readerGate?: ReaderGateConfig; readonly team?: TeamScope; /** Who may freeze this team besides its lead (see freeze/leads.ts) */ readonly freeze?: FreezeConfig; readonly mergeNotice?: MergeNoticeConfig; readonly host?: string; /** The lead of the unit above this team, told by agent message when this team's lead has stood at a permission prompt for `waitingMinutes` (see team/lead-wait.ts) */ readonly upperLead?: PromptLead; /** How long ready work may wait unassigned with no member idle before the lead is told to add members (`waitHours`, 24 when absent, 0 for never; see team/staffing.ts) */ readonly staffing?: StaffingConfig; /** The unit of the org definition this team is (`orgUnit`), when the unit's id is not the team's name in `runtime.talk.team` */ readonly orgUnit?: string; /** What the org's definition gave this team to run with (`withOperations`); absent when it gave none */ readonly orgOperations?: OrgOperations; readonly claudeConfigDirs?: readonly string[]; readonly offBoard?: OffBoardScope; readonly launch?: LaunchConfig; readonly launchProblems?: readonly LaunchProblem[]; readonly adapters?: AdaptersConfig; readonly hookTools?: readonly string[] }

/** The lead and the members, each name once (the lead may also be listed in `members`). */
export const teamNamesOf = (config: Config): readonly string[] => [...new Set([config.techlead, ...config.members])]

/** A name the harness writes (`AliceBot`) and an id or login another system writes (`alicebot`) are the same one. */
export const isSameName = (left: string, right: string): boolean => left.toLowerCase() === right.toLowerCase()

/** Whether a board item's assignee (absent, empty, or a name as the board spells it) is the person `name`. */
export const isAssignedTo = (assignee: string | null | undefined, name: string | undefined): boolean => assignee !== null && assignee !== undefined && name !== undefined && isSameName(assignee, name)

/** The name the configuration gives to the lead or member that `name` is, ignoring case (the board's assignee may be spelled `swe1` for the member `SWE1`); undefined when it is neither. */
export const teamMemberNamed = (config: Config, name: string): string | undefined => teamNamesOf(config).find((one) => isSameName(one, name))

export function dispatchOf(config: Config): DispatchConfig {
  return config.dispatch ?? DEFAULT_DISPATCH
}

export const DEFAULT_ADAPTERS: Adapters = { ownerLabel: 'the owner', scripts: {} }

export const DEFAULT_TUNING: Tuning = {
  wipLimit: 10,
  staleBlockDays: 7,
  doingStaleHours: 6,
  idleMinutes: 10,
  waitingMinutes: 5,
  untrackedMinutes: 30,
  refreshSeconds: 300,
  isStopBlockEnabled: true,
}

/** A name of the unit of an Epic's team: text with `{number}` once, which the number of the Epic takes the place of. */
const isEpicTeamName = (value: unknown): boolean => typeof value === 'string' && value.split('{number}').length === 2 && value.trim() !== '{number}'

export function stateDir(): string {
  return process.env.SCRUM_STATE_DIR ?? join(homedir(), '.claude', 'scrum')
}

const REQUIRED_STRINGS = ['defaultRepo', 'reasonNone', 'reasonJudge', 'ownerUser', 'techlead'] as const
/** The ids of a GitHub Project. A board module for another tracker does not have them, so they are required only without one. */
const GITHUB_BOARD_STRINGS = ['projectId', 'statusFieldId'] as const
const REQUIRED_LISTS = ['repos', 'excludeAuthors', 'members'] as const
const REQUIRED_OBJECTS = ['fields', 'statuses'] as const

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/
const OFFSET = /^[+-]\d{2}:\d{2}$/

/** Validates the sprint config. If the shape differs, only this feature is stopped (undefined). */
export function parseSprint(raw: unknown): SprintConfig | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const record = raw as Record<string, unknown>
  const { checkpoints, utcOffset, pointsField, overrunField, pointBudgets } = record
  const isValid =
    Array.isArray(checkpoints) &&
    checkpoints.length > 0 &&
    checkpoints.every((time) => typeof time === 'string' && CLOCK.test(time)) &&
    typeof utcOffset === 'string' &&
    OFFSET.test(utcOffset) &&
    typeof pointsField === 'string' &&
    (overrunField === undefined || typeof overrunField === 'string') &&
    typeof pointBudgets === 'object' &&
    pointBudgets !== null &&
    Object.values(pointBudgets).every((budget) => typeof budget === 'number')
  return isValid ? (record as SprintConfig) : undefined
}

/**
 * The sprint section as the org's definition gives it, or undefined for a shape it does not have. The names of the fields (`pointsField`, `overrunField`) are said to the
 * sessions that estimate and to the people the points gate refuses, so they are the file's: a section that gives one that is not the file's own is refused, and a team whose
 * file has no sprint section has no field to use. The tiers of `pointBudgets` are plain whole numbers.
 */
const POINT_TIER = /^[0-9]{1,6}$/
export function parseSprintFromDefinition(raw: unknown, own: unknown): SprintConfig | undefined {
  const file = parseSprint(own)
  const given = parseSprint(raw)
  if (file === undefined || given === undefined) return undefined
  if (given.pointsField !== file.pointsField || (given.overrunField !== undefined && given.overrunField !== file.overrunField)) return undefined
  if (!Object.keys(given.pointBudgets).every((tier) => POINT_TIER.test(tier))) return undefined
  return { ...given, ...(file.overrunField === undefined ? {} : { overrunField: file.overrunField }) }
}

const isStringList = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every((one) => typeof one === 'string')

/** Reads the dispatch config. If the shape differs, only this feature is stopped (undefined). Missing items are filled with defaults. */
function parseDispatch(raw: unknown): DispatchConfig | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const { enabled, baseBranch, skipLabels, orderField, utcOffset, notes, members, scriptDir, linkedBranchPrefix, unprioritized } = raw as Record<string, unknown>
  const isValid =
    typeof enabled === 'boolean' &&
    (baseBranch === undefined || (typeof baseBranch === 'string' && baseBranch !== '')) &&
    (skipLabels === undefined || isStringList(skipLabels)) &&
    (orderField === undefined || typeof orderField === 'string') &&
    (utcOffset === undefined || (typeof utcOffset === 'string' && OFFSET.test(utcOffset))) &&
    (notes === undefined || isStringList(notes)) &&
    (members === undefined || isStringList(members)) &&
    (scriptDir === undefined || (typeof scriptDir === 'string' && scriptDir !== '')) &&
    (unprioritized === undefined || unprioritized === 'last' || unprioritized === 'skip') &&
    (linkedBranchPrefix === undefined || (typeof linkedBranchPrefix === 'string' && /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(linkedBranchPrefix)))
  if (!isValid) return undefined
  return {
    enabled,
    baseBranch: (baseBranch as string | undefined) ?? DEFAULT_DISPATCH.baseBranch,
    skipLabels: (skipLabels as readonly string[] | undefined) ?? DEFAULT_DISPATCH.skipLabels,
    ...(orderField === undefined ? {} : { orderField: orderField as string }),
    utcOffset: (utcOffset as string | undefined) ?? DEFAULT_DISPATCH.utcOffset,
    notes: (notes as readonly string[] | undefined) ?? DEFAULT_DISPATCH.notes,
    ...(members === undefined ? {} : { members: members as readonly string[] }),
    ...(scriptDir === undefined ? {} : { scriptDir: scriptDir as string }),
    ...(linkedBranchPrefix === undefined ? {} : { linkedBranchPrefix: linkedBranchPrefix as string }),
    ...(unprioritized === undefined ? {} : { unprioritized: unprioritized as 'last' | 'skip' }),
  }
}

/**
 * The dispatch section as the org's definition gives it, or undefined for a shape it does not have. `scriptDir` names a folder of programs that are run, so it is a setting of
 * the machine: a section that holds it is refused, and the value in use is the configuration file's (`own`), or none. The members it hands to must be members of the team
 * (`team.members`): a name outside the team refuses the section, so a handover cannot be pointed at someone who is not on the team.
 * What the handover says and does with a branch is limited to a plain branch name (`baseBranch`, `linkedBranchPrefix`: no leading `-` or `.`, no spaces, no control characters).
 * `notes` is free text that is put into the message a member is handed, so it is the file's too: a section that holds it is refused, and the file's notes stay in use.
 * What stops work from being handed over is never given up by the definition: it keeps every label of the file's `skipLabels`, and a file that does not hand over work with no
 * priority (`unprioritized: skip`) keeps it so.
 */
export function parseDispatchFromDefinition(raw: unknown, own: unknown, team: TeamContext): DispatchConfig | undefined {
  if (typeof raw !== 'object' || raw === null || 'scriptDir' in raw || 'notes' in raw) return undefined
  const parsed = parseDispatch(raw)
  const ownDispatch = typeof own === 'object' && own !== null ? (own as Partial<DispatchConfig>) : {}
  if (parsed === undefined || !(parsed.members ?? []).every((name) => team.members.includes(name))) return undefined
  if (!isBranchName(parsed.baseBranch) || !(parsed.linkedBranchPrefix === undefined || isBranchName(parsed.linkedBranchPrefix))) return undefined
  if (!(ownDispatch.skipLabels ?? []).every((label) => parsed.skipLabels.includes(label))) return undefined
  if (ownDispatch.unprioritized === 'skip' && parsed.unprioritized !== 'skip') return undefined
  return { ...parsed, notes: ownDispatch.notes ?? parsed.notes, ...(typeof ownDispatch.scriptDir === 'string' ? { scriptDir: ownDispatch.scriptDir } : {}) }
}

/** A branch name that is safe to say in a handover and to pass on: starts with a letter or digit, and holds only letters, digits and . _ - / with no empty or dotted part. */
function isBranchName(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(value) && !value.includes('..') && !value.includes('//') && !value.includes('/.') && !/[/.]$/.test(value) && !value.endsWith('.lock')
}

/** The name of the work type field, when given, is text; it goes into a query. */
const isValidWorkTypeField = (fields: unknown): boolean => {
  const name = (fields as { readonly workType?: unknown }).workType
  const points = (fields as { readonly points?: unknown }).points
  const priority = (fields as { readonly priority?: unknown }).priority
  // a field name goes into a query between double quotes, so a quote, a backslash, or a line break is not one
  const isName = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '' && !/["\\\n\r]/.test(value)
  return (name === undefined || (typeof name === 'string' && name.trim() !== '')) && (points === undefined || isName(points)) && (priority === undefined || isName(priority))
}

const HOST = /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:\d{1,5})?$/

/** The GitHub host name for gh (GH_HOST). Absent is fine; a value that is not a host name is not used, because a call would then go to another host. */
/** A unit's id in the org definition: one word with no space in it. */
export const isOrgUnitId = (value: unknown): value is string => typeof value === 'string' && /^\S{1,100}$/.test(value)

export const isHostName = (value: unknown): value is string => typeof value === 'string' && HOST.test(value)

/** The Claude Code configuration directories, when given, are a non-empty list of absolute paths (or `~/...`); a relative one would mean a different place in every process. */
const isValidConfigDirs = (value: unknown): boolean => value === undefined || (Array.isArray(value) && value.length > 0 && value.every(isConfigPath))

/** Names of tools besides the harness's own list (install.ts) whose calls the hooks read: each is a tool name or a pattern of name characters and `*`, joined into the hooks' matcher. */
const isValidHookTools = (value: unknown): boolean => value === undefined || (Array.isArray(value) && value.every((one) => typeof one === 'string' && isToolPattern(one)))

/** The config file is a system boundary, so a missing value is not used. */
export function parseConfig(raw: unknown): Config | null {
  if (typeof raw !== 'object' || raw === null) return null
  const record = withConfigAliases(raw as Record<string, unknown>)
  const isValid =
    REQUIRED_STRINGS.every((key) => typeof record[key] === 'string') &&
    GITHUB_BOARD_STRINGS.every((key) => (record.adapters !== undefined && record[key] === undefined) || typeof record[key] === 'string') &&
    REQUIRED_LISTS.every((key) => Array.isArray(record[key])) &&
    REQUIRED_OBJECTS.every((key) => typeof record[key] === 'object' && record[key] !== null) &&
    isValidWorkTypeField(record.fields)
  if (!isValid || (record.boardTeamField !== undefined && (typeof record.boardTeamField !== 'string' || record.boardTeamField.trim() === '')) || (record.epicTeamName !== undefined && !isEpicTeamName(record.epicTeamName)) || (record.host !== undefined && !isHostName(record.host)) || (record.orgUnit !== undefined && !isOrgUnitId(record.orgUnit)) || (record.upperLead !== undefined && !isPromptLead(record.upperLead)) || !isValidConfigDirs(record.claudeConfigDirs) || !isValidHookTools(record.hookTools)) return null
  const { sprint: rawSprint, dispatch: rawDispatch, links: rawLinks, alerts: rawAlerts, otherTeams: rawOtherTeams, runtime: rawRuntime, team: rawTeam, freeze: rawFreeze, mergeNotice: rawMergeNotice, launch: rawLaunch, offBoard: rawOffBoard, readerGate: rawReaderGate, adapters: rawAdapters, ...rest } = record
  const sprint = parseSprint(rawSprint)
  const dispatch = parseDispatch(rawDispatch)
  const links = parseLinks(rawLinks)
  const alerts = parseAlerts(rawAlerts)
  const otherTeams = parseOtherTeams(rawOtherTeams)
  const { runtime, problems: runtimeProblems } = readRuntime(rawRuntime)
  const team = parseTeamScope(rawTeam)
  const freeze = parseFreeze(rawFreeze)
  const mergeNotice = parseMergeNotice(rawMergeNotice)
  const { launch, problems: launchProblems } = readLaunch(rawLaunch)
  if (team === null) return null
  const offBoard = parseOffBoardScope(rawOffBoard)
  if (offBoard === null) return null
  const readerGate = rawReaderGate === undefined ? undefined : parseReaderGate(rawReaderGate)
  if (readerGate === null) return null
  const adapters = parseAdapterModule(rawAdapters)
  if (adapters === null) return null
  return {
    ...DEFAULT_TUNING,
    ...DEFAULT_ADAPTERS,
    ...(adapters === undefined ? {} : { projectId: '', statusFieldId: '' }),
    ...rest,
    ...(sprint === undefined ? {} : { sprint }),
    ...(dispatch === undefined ? {} : { dispatch }),
    ...(links === undefined ? {} : { links }),
    ...(alerts === undefined ? {} : { alerts }),
    ...(otherTeams === undefined ? {} : { otherTeams }),
    ...(runtime === undefined ? {} : { runtime }),
    ...(runtimeProblems.length === 0 ? {} : { runtimeProblems }),
    ...(team === undefined ? {} : { team }),
    ...(freeze === undefined ? {} : { freeze }),
    ...(mergeNotice === undefined ? {} : { mergeNotice }),
    ...(offBoard === undefined ? {} : { offBoard }),
    ...(readerGate === undefined ? {} : { readerGate }),
    ...(adapters === undefined ? {} : { adapters }),
    ...(launch === undefined ? {} : { launch }),
    ...(launchProblems.length === 0 ? {} : { launchProblems }),
  } as Config
}

export function configPath(dir: string = stateDir()): string {
  return join(dir, 'config.json')
}

/** null if the config is absent or broken. The hook finishes without doing anything. */
/** The sections of the configuration that can be taken from the org's definition, each with the reader its own text goes through. A section is one more entry here. */
export const SECTION_READERS = { sprint: parseSprintFromDefinition, staffing: parseStaffing, readerGate: (raw: unknown) => parseReaderGate(raw) ?? undefined, alerts: parseAlertsFromDefinition, otherTeams: parseOtherTeamsFromDefinition, upperLead: parseUpperLeadFromDefinition, dispatch: parseDispatchFromDefinition, launch: launchFromDefinition } satisfies SectionReaders

export function loadConfig(dir: string = stateDir()): Config | null {
  try {
    const config = parseConfig(JSON.parse(readFileSync(configPath(dir), 'utf8')))
    return config === null ? null : withOperations(config, readAppliedState(join(dir, 'talk')), SECTION_READERS, readHeldDelegations(join(dir, 'talk'), config))
  } catch {
    return null
  }
}

export function shortRepo(repo: string): string {
  return repo.split('/').pop() ?? repo
}
