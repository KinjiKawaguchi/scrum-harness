import { parsePublicKey } from './keys.ts'

/**
 * What a definition says of the org's nodes (`nodes[]`) and of the node a team runs on (`units[].team.node`): the one thing read here is the proof a node signs its
 * calls with, so that the harness takes the node's key and the mode from the org's signed definition and not from its own configuration.
 *
 *   nodes[].proof = { mode: "warn" | "require", keys: [<public key>] or [<old key>, <new key>] }
 *
 * No `proof` is a node whose teams are not asked for one. A `proof` that is there and cannot be read is `unreadable`, never "none": a malformed setting must not
 * turn the check off.
 */
export type NodeProofEntry = { readonly mode: 'warn' | 'require'; readonly keys: readonly string[] }
export type NodeEntry = { readonly origin: string; readonly proof: NodeProofEntry | 'unreadable' | null }

/** The most keys a node names: one, or two while its key is replaced. */
export const MAX_PROOF_KEYS = 2

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function proofOf(value: unknown): NodeProofEntry | 'unreadable' {
  if (!isRecord(value)) return 'unreadable'
  const { mode, keys, ...rest } = value
  if (Object.keys(rest).length > 0 || (mode !== 'warn' && mode !== 'require')) return 'unreadable'
  const isGood = Array.isArray(keys) && keys.length >= 1 && keys.length <= MAX_PROOF_KEYS && keys.every((key) => typeof key === 'string' && parsePublicKey(key) !== null)
  return isGood ? { mode, keys: keys as string[] } : 'unreadable'
}

/** The nodes a definition describes, by origin; an entry that has no origin is left out. */
export function nodesOf(body: Record<string, unknown>): readonly NodeEntry[] {
  if (!Array.isArray(body.nodes)) return []
  return body.nodes.flatMap((entry): NodeEntry[] => {
    if (!isRecord(entry) || typeof entry.origin !== 'string' || entry.origin === '') return []
    return [{ origin: entry.origin, proof: 'proof' in entry ? proofOf(entry.proof) : null }]
  })
}

/** The origin of the node a unit's team runs on (`team.node`), or null for a unit with no team or none named. */
export function teamNodeOf(unit: Record<string, unknown>): string | null {
  return isRecord(unit.team) && typeof unit.team.node === 'string' && unit.team.node !== '' ? unit.team.node : null
}
