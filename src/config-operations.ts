import type { Config } from './config.ts'
import { MEMBER_NAME, membersFromAgents, type SkippedAgent } from './config-members.ts'
import type { AppliedState } from './settings/applied.ts'
import type { AppliedAgent, AppliedUpper } from './settings/check.ts'
import { namesOfHolders, type HeldDelegations } from './settings/holders.ts'
import { canonicalJson } from './talk/canonical.ts'
import { hasHiddenCharacter } from './talk/text-rule.ts'

/**
 * How the team runs, as the org's definition gives it (`units[].team.workingSettings`, kept by `applySettings`): one JSON object for each section of the configuration it
 * takes over. A section the definition has is the one the team runs with, and the configuration file's own is the fallback for a team the definition does not give it to
 * (no `runtime.talk`, or no definition kept yet). The two are compared, and a difference is a finding (M-ORG-OPERATIONS).
 */

/** The head of the team's unit that the definition names and the harness cannot take as the team's lead, and why: its label cannot be a session's name (none, or not letters, digits, `_` and `-` up to 40), it is the liaison's, or another agent has the same label; or, where the settings are not handed over yet, it is listed as a member in the configuration file, or is an agent of another unit. */
export type UntakenLead = { readonly id: string | null; readonly label: string | null; readonly why: 'name' | 'liaison' | 'shared' | 'member' | 'elsewhere' }

/** What the definition gave the configuration: its version, the sections taken, the ones that were not (unknown, or not shaped as the section is), and the ones that differ from the file's. */
export type OrgOperations = {
  /** The version of the definition the settings are of; null when the applied settings could not be read */
  readonly version: number | null
  /** The applied settings are in the folder but cannot be read: the team runs with what it had (a long-lived process) or with the file's own sections */
  readonly isUnreadable?: boolean
  readonly taken: readonly string[]
  readonly unread: readonly string[]
  readonly differs: readonly string[]
  /** Agents of the definition that were not taken as members: a label that cannot be a member's name, or one that another agent has too */
  readonly skippedAgents?: readonly SkippedAgent[]
  /** The head of the unit that the definition names and that is not taken as the lead: the file's `techlead` stands */
  readonly untakenLead?: UntakenLead
}

/** What a reader may check a section against: what the team is, by the configuration file (the repositories the team's board is connected to) and the unit above it (what the definition says). */
export type TeamContext = {
  readonly repos: readonly string[]
  /** The names of the team's members: the ones the team runs with, once the definition's agents are taken as the members */
  readonly members: readonly string[]
  /** The unit above the team's, with its agents, as the definition kept them; null for a unit at the top or when no definition is kept */
  readonly upper: AppliedUpper | null
  /** Every name (id, participant name, label) of the team's agents, members and ticket agent that hold a delegation of the org's root: a section sets nothing they run on */
  readonly delegated?: readonly string[]
  /** Who holds a delegation cannot be told: definitions are kept, and none verifies against the pinned root key. A section then gives no `product`, `model` or `effort` to anyone */
  readonly delegationsUnknown?: true
}

/**
 * The sections that can be taken from the definition, each with the reader that checks its shape (the one the file's section goes through), undefined for a shape it refuses.
 * A reader is also given the file's own section and what the team is (`TeamContext`), so that a section can keep a value of the file's or be refused for naming what is not the team's.
 */
export type SectionReaders = Readonly<Record<string, (raw: unknown, own: unknown, team: TeamContext) => unknown>>

const isSame = (a: unknown, b: unknown): boolean => {
  try {
    return canonicalJson(a) === canonicalJson(b)
  } catch {
    return JSON.stringify(a) === JSON.stringify(b)
  }
}

/** The unit above the team as the kept settings hold it; null when there is none or what is kept is not shaped as one (the file is the node's, but a reader should not trust its shape). */
function readUpper(raw: unknown): AppliedUpper | null {
  const isAgent = (one: unknown): boolean => typeof one === 'object' && one !== null && typeof (one as { id?: unknown }).id === 'string' && ['string', 'object'].includes(typeof (one as { label?: unknown }).label)
  if (typeof raw !== 'object' || raw === null) return null
  const { unit, agents } = raw as { unit?: unknown; agents?: unknown }
  return typeof unit === 'string' && Array.isArray(agents) && agents.every(isAgent) ? (raw as AppliedUpper) : null
}

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/

/**
 * Whether a value holds text with a control character, or one that hides or reorders a line (the rule of text that reaches a prompt), in a string or in the name of a key. A section
 * gives values; what it says is read by agents and by people (a name, a label, a branch), so none of it may carry such a character. A value nested deeper than the org signs is refused.
 */
export function holdsHiddenText(value: unknown, depth = 0): boolean {
  if (typeof value === 'string') return hasHiddenCharacter(value) || CONTROL.test(value)
  if (typeof value !== 'object' || value === null) return false
  if (depth > 8) return true
  return Object.entries(value).some(([key, one]) => holdsHiddenText(key) || holdsHiddenText(one, depth + 1))
}

/** The sections the definition gives, as the configuration reads each: the ones taken, the ones that were not, and the ones whose value differs from the file's. */
function readSections(config: Config, workingSettings: Readonly<Record<string, unknown>>, readers: SectionReaders, team: TeamContext): { readonly sections: Record<string, unknown>; readonly taken: string[]; readonly unread: string[]; readonly differs: string[] } {
  const taken: string[] = []
  const unread: string[] = []
  const differs: string[] = []
  const sections: Record<string, unknown> = {}
  for (const [name, raw] of Object.entries(workingSettings)) {
    const own = (config as Record<string, unknown>)[name]
    const value = Object.hasOwn(readers, name) && !holdsHiddenText(raw) ? readers[name]?.(raw, own, team) : undefined
    if (value === undefined) {
      unread.push(name)
      continue
    }
    taken.push(name)
    sections[name] = value
    if (own !== undefined && !isSame(own, value)) differs.push(name)
  }
  return { sections, taken, unread, differs }
}

const sameNames = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((name) => b.some((other) => other.toLowerCase() === name.toLowerCase()))

/** The label the definition gives the agent that heads the unit, when it can be a session's name. */
function namedBy(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { label } = raw as { label?: unknown }
  return typeof label === 'string' && MEMBER_NAME.test(label) ? label : null
}

/** Why the head the definition names is not the team's lead, or null when it is taken or the definition names none. The order is the one `leadFrom` reads them in. */
export function whyLeadNotTaken(raw: unknown, config: Config): UntakenLead | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { id, label } = raw as { id?: unknown; label?: unknown }
  const named = { id: typeof id === 'string' ? id : null, label: typeof label === 'string' ? label : null }
  if (namedBy(raw) === null) return { ...named, why: 'name' }
  if ((raw as { isShared?: unknown }).isShared === true) return { ...named, why: 'shared' }
  return config.alerts?.liaison?.toLowerCase() === named.label?.toLowerCase() ? { ...named, why: 'liaison' } : null
}

/**
 * The name the team's lead runs under: the label the definition gives the agent that heads the unit, when it can be a session's name and is not the liaison's; null otherwise (the
 * file's `techlead` stands). A label that differs from the file's lead only in case is the file's lead, under the file's spelling, since that is the name the session runs under.
 */
function leadFrom(raw: unknown, config: Config): string | null {
  const label = namedBy(raw)
  if (label === null || (raw as { isShared?: unknown }).isShared === true) return null
  const same = (name: string | undefined): boolean => name?.toLowerCase() === label.toLowerCase()
  if (same(config.alerts?.liaison)) return null
  return same(config.techlead) ? config.techlead : label
}

/**
 * The members the definition names (`membersFromAgents`), and whether they replace the file's: they do when it names at least one, and the file's stay when it names none
 * (a definition that lists no agent must not stop every member). The roles the file names are not members.
 */
function readMembers(config: Config, lead: string | null, agents: readonly AppliedAgent[], contested: string | null): { readonly names: readonly string[]; readonly skipped: readonly SkippedAgent[]; readonly differs: boolean } | null {
  if (agents.length === 0) return null
  const { names, skipped } = membersFromAgents(agents, [lead === null ? config.techlead : undefined, config.alerts?.liaison, config.launch?.ticket?.agent], contested === null ? [] : [contested])
  return { names, skipped, differs: names.length > 0 && config.members.length > 0 && !sameNames(config.members, names) }
}

/**
 * The configuration the team runs with: `config` with each section the definition gives taken from it, and the members its agent participants name. The same
 * configuration when the definition gives neither. `held` is who holds a delegation in the newest verified definition kept (null when there is none: the applied settings' own marks are used).
 */
export function withOperations(config: Config, state: AppliedState, readers: SectionReaders, held: HeldDelegations | null = null): Config {
  if (state.kind === 'unreadable') return { ...config, orgOperations: { version: null, isUnreadable: true, taken: [], unread: [], differs: [] } }
  if (state.kind === 'absent') return config
  const applied = state.record
  const workingSettings = applied.settings.workingSettings ?? {}
  // The lead is read from the newest verified definition kept (as who holds a delegation is), since a version that only changes who heads the unit is never handed as settings.
  const rawLead = held !== null && held.isUnverified !== true ? (held.lead ?? null) : (applied.settings.lead ?? null)
  const lead = leadFrom(rawLead, config)
  const untakenLead = lead === null ? whyLeadNotTaken(rawLead, config) : null
  const leading: Config = lead === null ? config : { ...config, techlead: lead }
  const agents = applied.settings.agents ?? []
  // The definition's lead is one agent, known by its id: another agent whose id or participant name is spelled like the lead's label is a member all the same. The labels kept with the
  // applied settings can be older than the lead: an agent that still has the lead's label there is left out, since the session of that name is the lead's.
  const isLead = (agent: AppliedAgent): boolean => lead !== null && (agent.id === (rawLead as { id?: unknown }).id || agent.label?.toLowerCase() === lead.toLowerCase())
  const members = readMembers(leading, lead, agents.filter((agent) => !isLead(agent)), (rawLead as { isShared?: unknown } | null)?.isShared === true ? namedBy(rawLead) : null)
  if (Object.keys(workingSettings).length === 0 && members === null && lead === null && untakenLead === null) return config
  const isMembersTaken = members !== null && members.names.length > 0
  const ticketAgent = leading.launch?.ticket?.agent
  const delegated = namesOfHolders(held, agents, [config.techlead, leading.techlead, ...config.members, ...Object.keys(config.launch?.members ?? {}), ...(members?.names ?? []), ...(ticketAgent === undefined ? [] : [ticketAgent])])
  const team: TeamContext = { repos: config.repos, members: isMembersTaken ? members.names : config.members, upper: readUpper(applied.settings.upper), delegated, ...(held?.isUnverified === true ? { delegationsUnknown: true as const } : {}) }
  const { sections, taken, unread, differs } = readSections(config, workingSettings, readers, team)
  return {
    ...leading,
    ...sections,
    ...(isMembersTaken ? { members: members.names } : lead === null ? {} : { members: config.members.filter((name) => name.toLowerCase() !== lead.toLowerCase()) }),
    guardedNames: [config.techlead, ...config.members, ...(config.alerts?.liaison === undefined ? [] : [config.alerts.liaison]), ...agents.flatMap((agent) => (agent.label === null ? [] : [agent.label]))],
    orgOperations: {
      version: applied.version,
      taken: [...taken, ...(isMembersTaken ? ['members'] : []), ...(lead === null ? [] : ['techlead'])],
      unread,
      differs: [...differs, ...(members?.differs === true ? ['members'] : []), ...(lead !== null && lead !== config.techlead ? ['techlead'] : [])],
      ...(members === null || members.skipped.length === 0 ? {} : { skippedAgents: members.skipped }),
      ...(untakenLead === null ? {} : { untakenLead }),
    },
  }
}
