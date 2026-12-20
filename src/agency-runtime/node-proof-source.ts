import type { Config } from '../config.ts'
import type { Paths } from '../store.ts'
import { verifiedDefinition, type Definition } from '../talk/definition.ts'
import { readDefinitions, readHighestVersion } from '../talk/store.ts'
import { orgUnitOf } from '../members/org-check.ts'
import { runtimeOf, talkOf } from './config.ts'
import type { NodeProofSetting } from './node-proof.ts'

/**
 * Where the node's proof key and mode come from. The org's signed definition names them for the node a team runs on (`nodes[].proof`, the entry whose origin is the one
 * `units[].team.node` gives for the team's unit): the harness reads the newest definition it kept, which it checked against the pinned root key and did not take
 * from before the highest version it has verified. A definition that names none leaves the setting to the harness's configuration (`runtime.nodeProof`, which is
 * `off` when it is not there), so a team that has no definition yet, or an org that names no key, is checked as before.
 *
 * The definition a `view` hands is kept after the call it rides on is checked, so a definition decides the calls that come after it, never the one that brings it.
 */
export type NodeProofSource = { readonly setting: NodeProofSetting | undefined; readonly from: 'definition' | 'configuration' | 'none' }

const versionOf = (signed: unknown): number => {
  const body = typeof signed === 'object' && signed !== null ? (signed as { body?: { version?: unknown } }).body : undefined
  return typeof body?.version === 'number' ? body.version : 0
}

/** The newest definition kept that the pinned root key signed for this org and that is not older than the highest version verified: one that cannot be verified stands for nothing. */
function verifiedLatest(deps: { readonly p: Paths; readonly config: Config }): Definition | null {
  const talk = talkOf(deps.config)
  if (talk === null) return null
  const kept = readDefinitions(deps.p.talk)
  const highest = readHighestVersion(deps.p.talk)
  for (const signed of kept.toSorted((a, b) => versionOf(b) - versionOf(a))) {
    const definition = verifiedDefinition(signed, talk.rootKey, highest, kept)
    if (definition !== null && definition.org === talk.org) return definition
  }
  return null
}

/** What the verified definition says of the node this team runs on, or null when it names no proof for it (or there is no verified definition to read). */
function definedSetting(deps: { readonly p: Paths; readonly config: Config }): NodeProofSetting | null {
  const unit = orgUnitOf(deps.config)
  const definition = unit === null ? null : verifiedLatest(deps)
  if (definition === null) return null
  const origin = definition.units.find((one) => one.id === unit)?.nodeOrigin ?? null
  const proof = origin === null ? null : (definition.nodes.find((node) => node.origin === origin)?.proof ?? null)
  if (proof === null) return null
  // A proof that is named and cannot be read asks for a proof and holds no key: it refuses the calls, as an unreadable configuration does, and never turns the check off.
  return proof === 'unreadable' ? { mode: 'require', keys: [] } : { mode: proof.mode, keys: proof.keys }
}

export function nodeProofOf(deps: { readonly p: Paths; readonly config: Config }): NodeProofSource {
  const defined = definedSetting(deps)
  if (defined !== null) return { setting: defined, from: 'definition' }
  const configured = runtimeOf(deps.config).nodeProof
  return configured === undefined ? { setting: undefined, from: 'none' } : { setting: configured, from: 'configuration' }
}
