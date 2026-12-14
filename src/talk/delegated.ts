import { createHash } from 'node:crypto'
import { canonicalJson } from './canonical.ts'
import { isSignedBy, parsePublicKey } from './keys.ts'

/**
 * An org definition version that a delegated key signed (`unit` beside the signature, and the sequencer's mark in `sequence`), checked against the version
 * before it, which names the key. The node checks what such a version may change, and marks it; the harness checks that it is the version it claims to be (the
 * key of the delegation signed it, the sequencer marked it, it follows the one before) and that it leaves alone what a message is checked against: the root, the
 * people and their devices, the revoked keys, and who may write to each unit's team (`team.talk.custody`, of every unit in either version). Where a team runs,
 * and whether a unit has one, is the node's to decide, with the one bound that a unit the version adds has a team only within the delegation's reach (the
 * delegated unit and the units below it). A rule stricter than the node's would refuse every message of the owner from such a version on, while the node goes on.
 */

type Doc = Record<string, unknown>

const isRecord = (value: unknown): value is Doc => typeof value === 'object' && value !== null && !Array.isArray(value)
const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')

/** Whether a signed version names a unit or carries a mark, which a version of the root key never does. */
export const isDelegatedVersion = (signed: unknown): boolean => isRecord(signed) && (signed.unit !== undefined || signed.sequence !== undefined || signed.note !== undefined)

/** The digest the next version's `prev` names: the SHA-256 of the whole signed document's canonical JSON. */
export const digestOf = (signed: Doc): string => sha256(canonicalJson(signed))

const sameText = (one: unknown, other: unknown): boolean => canonicalJson(one ?? null) === canonicalJson(other ?? null)

/** The delegation of `unit` in a version's root, and the text its key signs: an agent's over `org-agent-unit` with the note, a person's over `org-unit`. */
function delegationFor(root: Doc, next: Doc): { readonly unit: string; readonly publicKey: string; readonly text: string } | null {
  const unit = next.unit
  if (typeof unit !== 'string' || !isRecord(next.body)) return null
  const body = canonicalJson(next.body)
  const agents = Array.isArray(root.agentDelegations) ? root.agentDelegations : []
  const agent = agents.find((one) => isRecord(one) && one.unit === unit && one.agent === next.signer)
  if (isRecord(agent) && typeof agent.publicKey === 'string') {
    const note = typeof next.note === 'string' ? next.note : ''
    return { unit, publicKey: agent.publicKey, text: `agency/v1/org-agent-unit\n${unit}\n${note}\n${body}` }
  }
  const people = Array.isArray(root.delegations) ? root.delegations : []
  const person = people.find((one) => isRecord(one) && one.unit === unit && one.account === next.signer)
  if (isRecord(person) && typeof person.publicKey === 'string' && next.note === undefined) return { unit, publicKey: person.publicKey, text: `agency/v1/org-unit\n${unit}\n${body}` }
  return null
}

type UnitShape = { readonly team: unknown; readonly parent: unknown }

/** The units of a body by id, or null when an id is there twice: a reader that takes the first and a check that takes the last would not see the same unit. */
function unitsOf(body: Doc): ReadonlyMap<string, UnitShape> | null {
  const entries = (Array.isArray(body.units) ? body.units : []).flatMap((unit) => (isRecord(unit) && typeof unit.id === 'string' ? [[unit.id, { team: unit.team, parent: unit.parent }] as const] : []))
  const units = new Map(entries)
  return units.size === entries.length ? units : null
}

/** The deepest a chain of units is followed: deeper than any org is drawn, and it ends a chain that loops. */
const MAX_UNIT_DEPTH = 64

/**
 * Whether the unit `id` lies within the reach of the delegation of `delegated`: it is that unit or below it. A unit that was there before is placed where the
 * version before put it, so a version cannot move a unit of another part of the org into its reach; a unit it adds is placed by its own `parent`.
 */
function isWithinReach(id: string, delegated: string, before: ReadonlyMap<string, UnitShape>, after: ReadonlyMap<string, UnitShape>): boolean {
  let current: unknown = id
  for (let depth = 0; depth < MAX_UNIT_DEPTH && typeof current === 'string'; depth += 1) {
    if (current === delegated) return true
    current = (before.get(current) ?? after.get(current))?.parent
  }
  return false
}

const custodyOf = (unit: UnitShape | undefined): unknown => (isRecord(unit?.team) && isRecord(unit.team.talk) ? unit.team.talk.custody : undefined)

/**
 * Whether every unit keeps who may write to its team, as the node's own check does over the units of both versions (one added or removed has none), and a unit
 * that is new has a team only within the delegation's reach: a delegated key never changes who may write to a team, nor makes one outside its part of the org.
 */
function keepsWriters(current: Doc, next: Doc, delegated: string): boolean {
  const [before, after] = [unitsOf(current), unitsOf(next)]
  if (before === null || after === null) return false
  const ids = new Set([...before.keys(), ...after.keys()])
  if (![...ids].every((id) => sameText(custodyOf(before.get(id)), custodyOf(after.get(id))))) return false
  return [...after].every(([id, unit]) => before.has(id) || unit.team === undefined || isWithinReach(id, delegated, before, after))
}

/** Whether `next`, a version signed by a delegated key, is a good successor of `current`, a version already verified. */
export function isDelegatedSuccessor(current: Doc, next: unknown): next is Doc {
  if (!isRecord(next) || !isRecord(next.body) || !isRecord(current.body) || !isRecord(current.body.root) || !isRecord(next.sequence)) return false
  const [now, then, root] = [current.body, next.body, current.body.root]
  if (typeof next.signature !== 'string' || typeof next.sequence.signature !== 'string' || root.pending !== undefined) return false
  if (then.org !== now.org || typeof now.version !== 'number' || then.version !== now.version + 1 || then.prev !== digestOf(current)) return false
  const delegation = delegationFor(root, next)
  const key = delegation === null ? null : parsePublicKey(delegation.publicKey)
  if (delegation === null || key === null || key.kind !== 'ed25519' || !isSignedBy(key, delegation.text, next.signature)) return false
  const { sequence: _mark, ...unmarked } = next
  const sequencer = typeof root.sequencer === 'string' ? parsePublicKey(root.sequencer) : null
  const marked = `agency/v1/org-sequence\n${canonicalJson({ org: then.org, version: then.version, digest: digestOf(unmarked) })}`
  if (sequencer === null || sequencer.kind !== 'ed25519' || !isSignedBy(sequencer, marked, next.sequence.signature)) return false
  return ['root', 'people', 'revoked'].every((field) => sameText(now[field], then[field])) && keepsWriters(now, then, delegation.unit)
}
