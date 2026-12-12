import { createHash } from 'node:crypto'
import { canonicalJson } from './canonical.ts'
import { isSignedBy, parsePublicKey } from './keys.ts'

/**
 * An org definition version that a delegated key signed (`unit` beside the signature, and the sequencer's mark in `sequence`), checked against the version
 * before it, which names the key. The node already checked what such a version may change; the harness checks that it is the version it claims to be (the
 * key of the delegation signed it, the sequencer marked it, it follows the one before) and that it leaves alone what a message is checked against: the root, the
 * people and their devices, the revoked keys and the teams of the units.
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
function delegationFor(root: Doc, next: Doc): { readonly publicKey: string; readonly text: string } | null {
  const unit = next.unit
  if (typeof unit !== 'string' || !isRecord(next.body)) return null
  const body = canonicalJson(next.body)
  const agents = Array.isArray(root.agentDelegations) ? root.agentDelegations : []
  const agent = agents.find((one) => isRecord(one) && one.unit === unit && one.agent === next.signer)
  if (isRecord(agent) && typeof agent.publicKey === 'string') {
    const note = typeof next.note === 'string' ? next.note : ''
    return { publicKey: agent.publicKey, text: `agency/v1/org-agent-unit\n${unit}\n${note}\n${body}` }
  }
  const people = Array.isArray(root.delegations) ? root.delegations : []
  const person = people.find((one) => isRecord(one) && one.unit === unit && one.account === next.signer)
  if (isRecord(person) && typeof person.publicKey === 'string' && next.note === undefined) return { publicKey: person.publicKey, text: `agency/v1/org-unit\n${unit}\n${body}` }
  return null
}

const teamsOf = (body: Doc): ReadonlyMap<string, unknown> => new Map((Array.isArray(body.units) ? body.units : []).flatMap((unit) => (isRecord(unit) && typeof unit.id === 'string' ? [[unit.id, unit.team] as const] : [])))

/** Whether the units that are in both versions keep their teams, and no unit that is new has one: a delegated key never moves where a team runs or who may write to it. */
function keepsTeams(current: Doc, next: Doc): boolean {
  const before = teamsOf(current)
  return [...teamsOf(next)].every(([id, team]) => (before.has(id) ? sameText(before.get(id), team) : team === undefined))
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
  return ['root', 'people', 'revoked'].every((field) => sameText(now[field], then[field])) && keepsTeams(now, then)
}
