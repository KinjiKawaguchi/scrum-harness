import { canonicalJson } from '../talk/canonical.ts'
import type { Definition } from '../talk/definition.ts'
import { leadOf, type AppliedLead } from './lead.ts'
import { readHanded, type Participant } from './handed.ts'

/**
 * Settings a node hands (`applySettings`) checked against the signed definition they come with. The harness takes nothing that decides from the node's word:
 * the team must be one the definition describes (it names an owner): owner and participants are worked out from the definition and settings that differ are
 * refused, so that a node that hands another party makes no one a member who decides. For a team it does not describe the harness takes nothing and refuses
 * (`owner`). A team's practices and workingSettings and each agent's job, brief and what it runs on are always the definition's.
 */

export type SettingsRefusal = 'malformed' | 'owner' | 'participants' | 'agents' | 'practices' | 'workingSettings' | 'custody'

/** What the harness keeps once it has applied settings: the definition's own values, never the handed ones where they could differ. */
export type AppliedSettings = {
  readonly owner: string
  readonly participants: readonly Participant[]
  readonly talkCustody: readonly string[]
  readonly practices?: string
  readonly workingSettings?: Readonly<Record<string, unknown>>
  /** The agents among the participants, with the label the definition gives each (what the harness runs it under); left out when there is none */
  readonly agents?: readonly AppliedAgent[]
  /** The unit above the team's unit, with its agents (what the definition says of it, never handed); left out for a unit at the top */
  readonly upper?: AppliedUpper
  /** The agent that the team's unit itself names as its head (the head of a unit above is not it); left out when the unit names none that is an agent. `isShared` marks a head whose label another agent has as well */
  readonly lead?: AppliedLead
}

/** An agent participant: its name in the harness's participants, its id in the org, and the definition's label for it. */
export type AppliedAgent = {
  readonly participant: string
  readonly id: string
  readonly label: string | null
  /** The definition's root holds a delegation to the agent (by its id, its participant name or its label); left out when it does not */
  readonly holdsDelegation?: true
}

/** The unit above the team's, and the agents of that unit by their id in the org and the label the definition gives each. */
export type AppliedUpper = { readonly unit: string; readonly agents: readonly { readonly id: string; readonly label: string | null }[] }

export type Checked = { readonly ok: true; readonly settings: AppliedSettings } | { readonly ok: false; readonly reason: SettingsRefusal }

/** The names a team's runtime keeps for itself: no participant has one. */
const RESERVED_NAMES = new Set(['owner', 'board', 'unverified', 'rules'])
/** The kinds of key custody a device may have (agency-runtime/1). */
const CUSTODIES = new Set(['hardware', 'browser'])

const refuse = (reason: SettingsRefusal): Checked => ({ ok: false, reason })

/**
 * The participant `name` is, as the definition says it: a member for an id of a person who is on the org's chart (not an account that only hosts teams), an
 * agent with its settings for an id of `agents`, and none for anything else (a seat, an external party, an account that only hosts teams, an id the definition
 * lacks). An id that is both is a member's. Written with its keys in one fixed order, so that two are the same when their JSON is.
 */
export function participantOf(definition: Definition, name: string, id: string): Participant | null {
  const people = definition.people.filter((person) => person.id === id)
  if (people.some((person) => !person.isNode)) return { name, kind: 'member', id }
  if (people.length > 0) return null
  const agent = definition.agents.find((one) => one.id === id)
  if (agent === undefined) return null
  const { job, brief, runsOn } = agent.settings
  return { name, kind: 'agent', id, ...(job === null ? {} : { job }), ...(brief === null ? {} : { brief }), ...(runsOn === null ? {} : { runsOn }) }
}

/** Whether two JSON values are the same one in the canonical form the definition is signed in; a value that has none (a fraction) is not the definition's. */
function isSameValue(handed: unknown, defined: unknown): boolean {
  try {
    return canonicalJson(handed) === canonicalJson(defined)
  } catch {
    return false
  }
}

const isSameParticipant = (a: Participant, b: Participant): boolean => JSON.stringify(a) === JSON.stringify(b)

/** The participants a described team's definition gives, other than the reserved names. */
const definedParticipants = (definition: Definition, named: Readonly<Record<string, string>>): readonly Participant[] =>
  Object.entries(named)
    .filter(([name]) => !RESERVED_NAMES.has(name))
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .flatMap(([name, id]) => participantOf(definition, name, id) ?? [])

function participantsProblem(handed: readonly Participant[], described: readonly Participant[]): SettingsRefusal | null {
  const names = new Set(handed.map((one) => one.name))
  // The defined names leave out the reserved ones and must equal the handed ones, so the second test is a guard that decides nothing alone.
  if (names.size !== handed.length || handed.some((one) => RESERVED_NAMES.has(one.name))) return 'participants'
  if (described.length !== handed.length || described.some((one) => !names.has(one.name))) return 'participants'
  for (const one of handed) {
    const want = described.find((defined) => defined.name === one.name)
    if (want === undefined || want.kind !== one.kind || want.id !== one.id) return 'participants'
    if (!isSameParticipant(want, one)) return 'agents'
  }
  return null
}

function custodyProblem(handed: readonly string[], unitCustody: readonly string[] | null): boolean {
  const given = new Set(handed)
  if (unitCustody === null) return !handed.every((word) => CUSTODIES.has(word))
  const defined = new Set(unitCustody)
  return given.size !== defined.size || [...given].some((word) => !defined.has(word))
}

/** The settings as the harness takes them, or why it refuses them. `team` is the team this harness serves; `raw` is `settings` of the call as it came. */
export function checkSettings(raw: unknown, definition: Definition, team: string): Checked {
  const handed = readHanded(raw)
  if (handed === null) return refuse('malformed')
  const unit = definition.units.find((one) => one.id === team)
  const entry = unit?.team ?? null
  // A team the definition does not describe has no owner the harness can take from it, and the node's word decides nothing.
  const owner = entry?.owner ?? null
  if (owner === null) return refuse('owner')
  const isMember = definition.people.some((person) => person.id === owner && !person.isNode)
  if (handed.owner !== owner || !isMember) return refuse('owner')
  const problem = participantsProblem(handed.participants, definedParticipants(definition, entry?.participants ?? {}))
  if (problem !== null) return refuse(problem)
  if ((handed.practices ?? null) !== (entry?.practices ?? null)) return refuse('practices')
  const workingSettings = entry?.workingSettings ?? null
  if (!isSameValue(handed.workingSettings ?? null, workingSettings)) return refuse('workingSettings')
  if (custodyProblem(handed.talkCustody, unit?.talkCustody ?? null)) return refuse('custody')
  const talkCustody = [...new Set(handed.talkCustody)].toSorted()
  const agents = handed.participants.filter((one) => one.kind === 'agent').map((one): AppliedAgent => appliedAgent(definition, one))
  const upper = upperOf(definition, unit?.parent ?? null)
  const lead = leadOf(definition, team)
  return { ok: true, settings: { owner, participants: handed.participants, talkCustody, ...(handed.practices === undefined ? {} : { practices: handed.practices }), ...(workingSettings === null ? {} : { workingSettings }), ...(agents.length === 0 ? {} : { agents }), ...(upper === null ? {} : { upper }), ...(lead === null ? {} : { lead }) } }
}

/** An agent participant as the definition describes it: its label, and whether the root holds a delegation to it. */
function appliedAgent(definition: Definition, participant: Participant): AppliedAgent {
  const label = definition.agents.find((agent) => agent.id === participant.id)?.label ?? null
  const holds = definition.delegatedAgents.some((name) => name === participant.id || name === participant.name || (label !== null && name === label))
  return { participant: participant.name, id: participant.id, label, ...(holds ? { holdsDelegation: true as const } : {}) }
}

/** The unit above the team's unit and its agents, from the definition; null for a unit at the top. */
function upperOf(definition: Definition, parent: string | null): AppliedUpper | null {
  if (parent === null) return null
  return { unit: parent, agents: definition.agents.filter((agent) => agent.unit === parent).map((agent) => ({ id: agent.id, label: agent.label })) }
}
