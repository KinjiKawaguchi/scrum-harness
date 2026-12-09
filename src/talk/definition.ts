import { canonicalJson } from './canonical.ts'
import { isSignedBy, parsePublicKey } from './keys.ts'

/**
 * The org definition the harness checks a message against: one version, signed by the root key that the harness's configuration pins. The harness reads no
 * file of the node's; the node passes the version it holds. Only what a check needs is read here, and a field this reader does not know is left alone.
 */

export type DeviceEntry = { readonly id: string; readonly publicKey: string; readonly custody: string | null }
export type PersonEntry = { readonly id: string; readonly label: string; readonly account: string; readonly devices: readonly DeviceEntry[] }
/** A unit of the org (`units`), and an agent of the org (`agents`) with the unit it is in, when it is in one. A definition written without units has neither. */
export type UnitEntry = {
  readonly id: string
  /** The unit this one is in; null for a unit at the top */
  readonly parent: string | null
  /** Whether the unit has a team of its own (`team`): the agents of a unit below it are its team's, not those of a team above */
  readonly hasTeam: boolean
  /** The kinds of key custody a device may have to write to the unit's team (`team.talk.custody`); null while the definition says nothing of it */
  readonly talkCustody: readonly string[] | null
}
export type AgentEntry = { readonly id: string; readonly unit: string | null }
export type Definition = {
  readonly org: string
  readonly version: number
  readonly people: readonly PersonEntry[]
  readonly revoked: ReadonlySet<string>
  readonly units: readonly UnitEntry[]
  readonly agents: readonly AgentEntry[]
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
  return { id: value.id, label: value.label, account: value.account, devices: devices.filter((device): device is DeviceEntry => device !== null) }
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
      isText(entry.id) ? { id: entry.id, parent: isText(entry.parent) ? entry.parent : null, hasTeam: isRecord(entry.team), talkCustody: talkCustodyOf(entry) } : null,
    ),
    agents: entriesOf(body.agents, (entry) => (isText(entry.id) ? { id: entry.id, unit: isText(entry.unit) ? entry.unit : null } : null)),
  }
}

/**
 * The definition a signed version holds, when the pinned root key signed it, it names that key as the org's root, and it is not older than `highest`, the
 * highest version the harness has verified. Null for anything else, so a version a removed device still appears in can not be played back, and a version
 * signed by another key (a root rotated, or a made-up one) is refused until the owner updates the pin.
 */
export function verifiedDefinition(signed: unknown, pinnedRoot: string, highest: number): Definition | null {
  if (!isRecord(signed) || !isRecord(signed.body) || typeof signed.signature !== 'string') return null
  const root = signed.body.root
  if (!isRecord(root) || root.publicKey !== pinnedRoot) return null
  if (signed.signer !== undefined && signed.signer !== root.account) return null
  const key = parsePublicKey(pinnedRoot)
  if (key === null || key.kind !== 'ed25519') return null
  let text: string
  try {
    text = `agency/v1/org\n${canonicalJson(signed.body)}`
  } catch {
    return null
  }
  if (text.length > MAX_DEFINITION_CHARACTERS || !isSignedBy(key, text, signed.signature)) return null
  const definition = definitionOf(signed.body)
  return definition === null || definition.version < highest ? null : definition
}
