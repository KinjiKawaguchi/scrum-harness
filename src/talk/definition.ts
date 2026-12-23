import { canonicalJson } from './canonical.ts'
import { isDelegatedSuccessor, isDelegatedVersion } from './delegated.ts'
import { aimsOf, kpisOf, skippedAimsOf, targetsOf, teamAimsOf, teamSkippedAimsOf, type AimEntry, type KpiEntry, type TargetEntry } from './definition-aims.ts'
import { agentSettingsOf, teamEntryOf, type AgentSettingsEntry, type TeamEntry } from './definition-settings.ts'
import { isSignedBy, parsePublicKey } from './keys.ts'

/**
 * The org definition the harness checks a message against: one version, signed by the root key that the harness's configuration pins. The harness reads no
 * file of the node's; the node passes the version it holds. Only what a check needs is read here, and a field this reader does not know is left alone.
 */

export type DeviceEntry = { readonly id: string; readonly publicKey: string; readonly custody: string | null }
/** `isNode` marks an account that only hosts teams (`kind: "node"`): it is no one on the org's chart, so never a member who decides. */
export type PersonEntry = { readonly id: string; readonly label: string; readonly account: string; readonly isNode: boolean; readonly devices: readonly DeviceEntry[] }
/** A unit of the org (`units`), and an agent of the org (`agents`) with the unit it is in, when it is in one. A definition written without units has neither. */
export type UnitEntry = {
  readonly id: string
  /** The unit this one is in; null for a unit at the top */
  readonly parent: string | null
  /** Who heads the unit (`head`): the id of a person or of an agent; null when the definition names none */
  readonly head: string | null
  /** Whether the unit has a team of its own (`team`): the agents of a unit below it are its team's, not those of a team above */
  readonly hasTeam: boolean
  /** The kinds of key custody a device may have to write to the unit's team (`team.talk.custody`); null while the definition says nothing of it */
  readonly talkCustody: readonly string[] | null
  /** The team's owner, participants and practices (`team`); null for a unit with no team */
  readonly team: TeamEntry | null
  /** The unit's own targets (`targets`), and what its plan aims at (`plan.aims`); none when the definition says none */
  readonly targets: readonly TargetEntry[]
  readonly aims: readonly AimEntry[]
  /** How many entries of its `plan.aims` are not shaped as an aim and are left out */
  readonly skippedAims: number
}
/** `label` is the name the org shows for the agent, which the harness runs it under (`agentEntryFor` writes the harness's name there); null when the definition has none */
export type AgentEntry = { readonly id: string; readonly label: string | null; readonly unit: string | null; readonly settings: AgentSettingsEntry }
export type Definition = {
  readonly org: string
  readonly version: number
  readonly people: readonly PersonEntry[]
  readonly revoked: ReadonlySet<string>
  readonly units: readonly UnitEntry[]
  readonly agents: readonly AgentEntry[]
  /** The org's head (`head`): the id of a person or of an agent; null when the definition names none (the root's person is then the head) */
  readonly head: string | null
  /** The KPIs the org states (`kpis`), and the aims of each team of a definition written in departments and teams (`teams[].plan.aims`), by the team's id */
  /** The agents (by the id, or the name the org gives) that hold a delegation of the root (`root.agentDelegations[].agent`) */
  readonly delegatedAgents: readonly string[]
  readonly kpis: readonly KpiEntry[]
  readonly teamAims: Readonly<Record<string, readonly AimEntry[]>>
  /** How many entries of each team's `plan.aims` are not shaped as an aim and are left out, by the team's id */
  readonly teamSkippedAims: Readonly<Record<string, number>>
}

/** The largest definition the harness reads, in characters of its JSON. */
export const MAX_DEFINITION_CHARACTERS = 1024 * 1024

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isText = (value: unknown): value is string => typeof value === 'string' && value !== ''

function deviceOf(value: unknown): DeviceEntry | null {
  if (!isRecord(value) || !isText(value.id) || !isText(value.publicKey)) return null
  return { id: value.id, publicKey: value.publicKey, custody: typeof value.custody === 'string' ? value.custody : null }
}

function personOf(value: unknown): PersonEntry | null {
  if (!isRecord(value) || !isText(value.id) || !isText(value.account) || typeof value.label !== 'string') return null
  const devices = Array.isArray(value.devices) ? value.devices.map(deviceOf) : []
  if (devices.includes(null)) return null
  return { id: value.id, label: value.label, account: value.account, isNode: value.kind === 'node', devices: devices.filter((device): device is DeviceEntry => device !== null) }
}

/**
 * What a unit's team says of who may write to its agents: null when `team.talk.custody` is not there. A value that is there and is not a list of words stands
 * for the empty list, which no device matches, so a malformed setting never lets anyone in by falling back to the configuration.
 */
function talkCustodyOf(unit: Record<string, unknown>): readonly string[] | null {
  const talk = isRecord(unit.team) && isRecord(unit.team.talk) ? unit.team.talk : null
  if (talk === null || !('custody' in talk)) return null
  return Array.isArray(talk.custody) && talk.custody.every(isText) ? talk.custody : []
}

/** The units and agents a definition names. An entry that is not shaped as one is left out: the checks of a message read neither, so a bad one cannot refuse a message. */
const entriesOf = <T>(value: unknown, read: (entry: Record<string, unknown>) => T | null): readonly T[] =>
  Array.isArray(value) ? value.flatMap((entry) => (isRecord(entry) ? (read(entry) ?? []) : [])) : []

/** The agents that hold a delegation: the `agent` of each entry of `root.agentDelegations` that is text. */
function delegatedAgentsOf(body: Record<string, unknown>): readonly string[] {
  const delegations = isRecord(body.root) && Array.isArray(body.root.agentDelegations) ? body.root.agentDelegations : []
  return delegations.flatMap((one) => (isRecord(one) && isText(one.agent) ? [one.agent] : []))
}

function definitionOf(body: Record<string, unknown>): Definition | null {
  if (!isText(body.org) || typeof body.version !== 'number' || !Number.isSafeInteger(body.version) || body.version < 1) return null
  if (!Array.isArray(body.people) || !Array.isArray(body.revoked) || !body.revoked.every(isText)) return null
  const people = body.people.map(personOf)
  if (people.includes(null)) return null
  return {
    org: body.org,
    version: body.version,
    people: people.filter((person): person is PersonEntry => person !== null),
    revoked: new Set(body.revoked),
    units: entriesOf(body.units, (entry) =>
      isText(entry.id) ? { id: entry.id, parent: isText(entry.parent) ? entry.parent : null, head: isText(entry.head) ? entry.head : null, hasTeam: isRecord(entry.team), talkCustody: talkCustodyOf(entry), team: teamEntryOf(entry), targets: targetsOf(entry), aims: aimsOf(entry), skippedAims: skippedAimsOf(entry) } : null,
    ),
    head: isText(body.head) ? body.head : null,
    delegatedAgents: delegatedAgentsOf(body),
    kpis: kpisOf(body),
    teamAims: teamAimsOf(body),
    teamSkippedAims: teamSkippedAimsOf(body),
    agents: entriesOf(body.agents, (entry) => (isText(entry.id) ? { id: entry.id, label: isText(entry.label) ? entry.label : null, unit: isText(entry.unit) ? entry.unit : null, settings: agentSettingsOf(entry) } : null)),
  }
}

/**
 * A version signed by the pinned root key: the body names that key as the org's root, and the signature is its own over the `org` text. A document that carries
 * the marks of a delegated version (`unit`, `sequence`, `note`) is never one, whatever signature it holds: the store keeps the chain from the newest version
 * without those marks, so both must tell the two kinds apart in the same way.
 */
function isSignedByRoot(signed: Record<string, unknown>, pinnedRoot: string): boolean {
  if (!isRecord(signed.body) || typeof signed.signature !== 'string' || isDelegatedVersion(signed)) return false
  const root = signed.body.root
  if (!isRecord(root) || root.publicKey !== pinnedRoot) return false
  if (signed.signer !== undefined && signed.signer !== root.account) return false
  const key = parsePublicKey(pinnedRoot)
  if (key === null || key.kind !== 'ed25519') return false
  try {
    const text = `agency/v1/org\n${canonicalJson(signed.body)}`
    return text.length <= MAX_DEFINITION_CHARACTERS && isSignedBy(key, text, signed.signature)
  } catch {
    return false
  }
}

const versionOf = (signed: unknown): number => (isRecord(signed) && isRecord(signed.body) && typeof signed.body.version === 'number' ? signed.body.version : 0)

/**
 * Whether `signed`, a version a delegated key signed, follows from the pinned root through `earlier`, the versions kept before it: the newest of them that the
 * root key signed, then each next version in turn, every one a good successor of the one before and the last one the one before `signed`.
 */
function followsFromRoot(signed: unknown, pinnedRoot: string, earlier: readonly unknown[]): boolean {
  const before = earlier.filter((one) => versionOf(one) < versionOf(signed)).toSorted((a, b) => versionOf(a) - versionOf(b))
  const anchor = before.findLastIndex((one) => isRecord(one) && isSignedByRoot(one, pinnedRoot))
  if (anchor < 0) return false
  const chain = [...before.slice(anchor), signed]
  return chain.every((next, index) => {
    const current = chain[index - 1]
    return index === 0 || (isRecord(current) && isDelegatedSuccessor(current, next))
  })
}

/**
 * The definition a signed version holds, when the pinned root key signed it, it names that key as the org's root, and it is not older than `highest`, the
 * highest version the harness has verified. Null for anything else, so a version a removed device still appears in can not be played back, and a version
 * signed by another key (a root rotated, or a made-up one) is refused until the owner updates the pin.
 *
 * A version that a delegated key signed (the node marks it with the sequencer's key) is taken too when it follows from the pinned root through `earlier`, the
 * versions the harness kept: without that the harness stays on the last version the root key signed, and refuses every message the owner signs under a newer one.
 */
export function verifiedDefinition(signed: unknown, pinnedRoot: string, highest: number, earlier: readonly unknown[] = []): Definition | null {
  if (!isRecord(signed) || !isRecord(signed.body)) return null
  const isAuthentic = isDelegatedVersion(signed) ? followsFromRoot(signed, pinnedRoot, earlier) : isSignedByRoot(signed, pinnedRoot)
  if (!isAuthentic || JSON.stringify(signed).length > MAX_DEFINITION_CHARACTERS) return null
  const definition = definitionOf(signed.body)
  return definition === null || definition.version < highest ? null : definition
}
