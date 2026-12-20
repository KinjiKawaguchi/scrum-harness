import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Config } from '../config.ts'
import { readJson, writeJson, type Paths } from '../store.ts'
import { canonicalJson } from '../talk/canonical.ts'
import { isSignedBy, parsePublicKey } from '../talk/keys.ts'
import { runtimeOf } from './config.ts'
import { nodeProofOf } from './node-proof-source.ts'
import type { RuntimeError } from './types.ts'

/**
 * The proof of the node on a call that changes a team's work. With `runtime.nodeProof` set to `warn` or `require`, a call of `prioritize`, `moveTicket` or
 * `createTicket` carries `proof: { at, id, sig }`: the node key's signature of the text below, which names the whole body of that one call. The harness holds only
 * the node's public key (`runtime.nodeProof.key`), never a secret, and the key is the node's own, not the org's root key.
 *
 *   agency-runtime-op/v1 \n <at> \n <id> \n <lower-case hexadecimal SHA-256 of the canonical JSON of the body without `proof`>
 *
 * The first line marks what the signature is for, so that no signature made for anything else (a definition, a message) can stand for a call. `at` is
 * `YYYY-MM-DDTHH:MM:SSZ` and must be within `PROOF_WINDOW_MS` of the harness's clock; `id` is 32 lower-case hexadecimal digits and is taken once: it is kept
 * for as long as `at` can still pass, and at most `MAX_KEPT_PROOFS` of them, so the record does not grow without bound.
 */
export const PROOF_DOMAIN = 'agency-runtime-op/v1'
export const WORK_OPS: readonly string[] = ['prioritize', 'moveTicket', 'createTicket']
export const PROOF_WINDOW_MS = 120_000
export const MAX_KEPT_PROOFS = 2000

const AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/
const ID = /^[0-9a-f]{32}$/

export type NodeProofMode = 'off' | 'warn' | 'require'
/**
 * `keys` are the node's public keys as the protocol writes them: one, or two while the node's key is being replaced (a proof by either passes). None when the setting
 * could not be read, which refuses every call of these ops.
 */
export type NodeProofSetting = { readonly mode: NodeProofMode; readonly keys: readonly string[] }

export const MAX_NODE_KEYS = 2

/** Whether the setting is the one that was written, and not what a mistake in it turned into (the keys are checked when the configuration is read). */
export const isNodeProofReadable = (setting: NodeProofSetting): boolean => setting.keys.length > 0

const refuse = (status: number, message: string): RuntimeError => ({ status, message })

/** The state of the unsigned calls the harness took while the mode is `warn` (nodeProof.ts, `M-NODE-PROOF-UNSIGNED`): when the last one came, and how many. */
export type UnsignedRecord = { readonly lastAt: string; readonly count: number }

function noteUnsigned(p: Paths, now: Date): void {
  const before = readJson<Partial<UnsignedRecord>>(p.nodeProofUnsigned, {})
  const count = typeof before.count === 'number' && Number.isSafeInteger(before.count) ? before.count : 0
  writeJson(p.nodeProofUnsigned, { lastAt: now.toISOString(), count: count + 1 })
}

/** Takes the id for good: false when it was taken before, or when the record is full. */
function takeId(folder: string, id: string, at: Date, now: Date): 'taken' | 'seen' | 'full' {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const names = readdirSync(folder)
  const oldest = now.getTime() - 2 * PROOF_WINDOW_MS
  const kept = names.filter((name) => {
    const isOld = (() => {
      try {
        return statSync(join(folder, name)).mtimeMs < oldest
      } catch {
        return true
      }
    })()
    if (isOld) rmSync(join(folder, name), { force: true })
    return !isOld
  })
  if (kept.includes(id)) return 'seen'
  if (kept.length >= MAX_KEPT_PROOFS) return 'full'
  const path = join(folder, id)
  try {
    writeFileSync(path, '', { flag: 'wx', mode: 0o600 })
  } catch {
    return existsSync(path) ? 'seen' : 'full'
  }
  utimesSync(path, at, at)
  return 'taken'
}

type Proof = { readonly at: string; readonly id: string; readonly sig: string }

function proofOf(value: unknown): Proof | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const { at, id, sig, ...rest } = value as Record<string, unknown>
  if (Object.keys(rest).length > 0 || typeof at !== 'string' || typeof id !== 'string' || typeof sig !== 'string') return null
  return AT.test(at) && ID.test(id) ? { at, id, sig } : null
}

/**
 * The refusal of a call of an op that changes a team's work, or null when it may go on. `input` is the call as the node wrote it. A call with no proof goes on in
 * `warn` (and is counted) and is refused in `require`; a call whose proof is not good is refused in both, whatever the reason.
 */
export function nodeProofRefusal(input: string, op: string, deps: { readonly p: Paths; readonly config: Config; readonly now: Date }): RuntimeError | null {
  const { setting } = nodeProofOf(deps)
  if (setting === undefined || setting.mode === 'off' || !WORK_OPS.includes(op)) return null
  const raw = JSON.parse(input) as Record<string, unknown>
  const { proof: given, ...body } = raw
  if (given === undefined) {
    if (setting.mode === 'require') return refuse(403, 'this call changes work and carries no proof from the node')
    noteUnsigned(deps.p, deps.now)
    return null
  }
  return proofRefusal(body, given, setting, deps)
}

/** The refusal of a proof that is there: null when it is the node's, for this team, in its time, for exactly this body, and not used before. */
function proofRefusal(body: Record<string, unknown>, given: unknown, setting: NodeProofSetting, deps: { readonly p: Paths; readonly config: Config; readonly now: Date }): RuntimeError | null {
  if (!isNodeProofReadable(setting)) return refuse(403, 'runtime.nodeProof does not hold a usable key of the node')
  const team = runtimeOf(deps.config).talk
  // The proof names the body, org and team included: a call made for another team's harness is not this one's, though the same node key signed it.
  if (team !== undefined && (body.org !== team.org || body.team !== team.team)) return refuse(403, 'the proof of the node is for another team')
  const keys = setting.keys.flatMap((key) => parsePublicKey(key) ?? [])
  const proof = proofOf(given)
  if (proof === null) return refuse(403, 'the proof of the node is malformed')
  const at = new Date(proof.at)
  // A time that has the shape and is not a date (month 13, February 30) is no time: it would pass the window below as NaN does.
  if (Number.isNaN(at.getTime()) || `${at.toISOString().slice(0, 19)}Z` !== proof.at) return refuse(403, 'the proof of the node is malformed')
  if (Math.abs(at.getTime() - deps.now.getTime()) > PROOF_WINDOW_MS) return refuse(403, 'the proof of the node is outside the time it is taken in')
  let hash: string
  try {
    hash = createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex')
  } catch {
    return refuse(403, 'the body of the call has no canonical form to check the proof against')
  }
  const text = `${PROOF_DOMAIN}\n${proof.at}\n${proof.id}\n${hash}`
  if (!keys.some((key) => isSignedBy(key, text, proof.sig))) return refuse(403, 'the proof of the node does not match the call')
  const taken = takeId(deps.p.nodeProofIds, proof.id, at, deps.now)
  if (taken === 'seen') return refuse(403, 'the proof of the node was used before')
  return taken === 'full' ? refuse(503, 'too many calls with a proof in the time it is taken in; ask again') : null
}

/**
 * Whether the figures a `view` call carries may be kept. With `runtime.nodeProof` at `warn` or `require` they may only when the call carries the node's proof, which names
 * the whole body, the figures included: a process of the same account that writes to the harness's input cannot make a figure the node did not hand. The call itself is
 * never refused (a node that does not sign its views is served as before, and its figures are left out). With the setting `off` or absent nothing can be checked, so the
 * figures are kept and said not to be authenticated.
 */
export type FiguresTrust = 'proven' | 'unauthenticated' | 'refused'
export function figuresTrust(input: string, deps: { readonly p: Paths; readonly config: Config; readonly now: Date }): FiguresTrust {
  const { setting } = nodeProofOf(deps)
  if (setting === undefined || setting.mode === 'off') return 'unauthenticated'
  try {
    const { proof: given, ...body } = JSON.parse(input) as Record<string, unknown>
    return given !== undefined && proofRefusal(body, given, setting, deps) === null ? 'proven' : 'refused'
  } catch {
    return 'refused'
  }
}

/** The harness's `describe` lists `nodeProof` when it takes the proof and can check it, so that the node signs only for a harness that reads it. */
export const offersNodeProof = (deps: { readonly p: Paths; readonly config: Config }): boolean => {
  const { setting } = nodeProofOf(deps)
  return setting !== undefined && setting.mode !== 'off' && isNodeProofReadable(setting)
}
