import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { minutesSince, spanText } from '../alerts/text.ts'
import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import { isDelegatedVersion } from './delegated.ts'
import { participantOf } from './target.ts'
import { appendFeedHeld, isMessageId, readFeed, withStoreLock } from './store.ts'

/**
 * What the harness keeps of an org definition version the node holds and the harness cannot verify. While it stands, every message of the owner is refused as
 * `definition`, so the lead is told (M-TALK-DEFINITION) and each refused message leaves a `refused` entry in the feed, which the sender's app reads. The record
 * is `<state dir>/talk/definition-refused.json`; it goes when a version is verified again. Its fields come from a document that did not verify: only a number
 * and ids that fit the rule of an id are kept, never other text of it.
 */
export type DefinitionRefusal = {
  /** When the harness first could not verify this version */
  readonly since: string
  /** The version the document claims, or null when it names none */
  readonly version: number | null
  /** For a version a delegated key signed: the unit and the signer it names */
  readonly unit: string | null
  readonly signer: string | null
  /** How many messages of the owner were refused for it */
  readonly refusedMessages: number
}

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const idOrNull = (value: unknown): string | null => (typeof value === 'string' && ID.test(value) ? value : null)
const recordPath = (dir: string): string => join(dir, 'definition-refused.json')

/** The version a document claims, as a whole number, or null. */
export const claimedVersion = (signed: unknown): number | null => {
  const version = isRecord(signed) && isRecord(signed.body) ? signed.body.version : undefined
  return typeof version === 'number' && Number.isSafeInteger(version) ? version : null
}

export function readDefinitionRefusal(dir: string): DefinitionRefusal | null {
  try {
    const value: unknown = JSON.parse(readFileSync(recordPath(dir), 'utf8'))
    if (!isRecord(value) || typeof value.since !== 'string' || Number.isNaN(Date.parse(value.since))) return null
    const version = typeof value.version === 'number' && Number.isSafeInteger(value.version) ? value.version : null
    const count = typeof value.refusedMessages === 'number' && Number.isSafeInteger(value.refusedMessages) ? value.refusedMessages : 0
    return { since: value.since, version, unit: idOrNull(value.unit), signer: idOrNull(value.signer), refusedMessages: count }
  } catch {
    return null
  }
}

function writeRecord(dir: string, record: DefinitionRefusal): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = `${recordPath(dir)}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(record)}\n`, { mode: 0o600 })
  renameSync(tmp, recordPath(dir))
}

/**
 * Notes that the definition the node passed could not be verified, unless it is older than the highest version verified (a version played back is refused on
 * purpose, and says nothing of what the node holds now). A message refused for it counts. It never fails the call it rides on.
 */
export function noteDefinitionRefused(dir: string, signed: unknown, highest: number, now: Date, isMessage: boolean): void {
  const version = claimedVersion(signed)
  if (version !== null && version < highest) return
  try {
    const kept = readDefinitionRefusal(dir)
    const isSame = kept !== null && kept.version === version
    if (isSame && !isMessage) return
    const isDelegated = isDelegatedVersion(signed) && isRecord(signed)
    writeRecord(dir, {
      since: isSame ? kept.since : now.toISOString(),
      version,
      unit: isDelegated ? idOrNull(signed.unit) : null,
      signer: isDelegated ? idOrNull(signed.signer) : null,
      refusedMessages: (isSame ? kept.refusedMessages : 0) + (isMessage ? 1 : 0),
    })
  } catch {
    // The next call notes it again.
  }
}

/** Drops the record once a version verifies: the definition the node holds is one the harness takes again. */
export function clearDefinitionRefused(dir: string): void {
  try {
    if (existsSync(recordPath(dir))) rmSync(recordPath(dir), { force: true })
  } catch {
    // The next verified version tries again.
  }
}

/**
 * The `refused` entry the sender's app reads for a message refused because its definition could not be verified: the message's id, the agent it was for, and
 * the reason word, never its text. The message is not verified, so the member is the configured owner (the only one who writes to the team's agents), and an
 * entry is written only when the id and the target are of the shape a message has and the target is an agent of this team; the same id gets one entry.
 */
export function feedDefinitionRefused(dir: string, config: Config, signed: unknown, owner: string, now: Date): void {
  const body = isRecord(signed) && isRecord(signed.body) ? signed.body : null
  const id = body?.id
  const participant = typeof body?.to === 'string' ? participantOf(config, body.to) : null
  if (!isMessageId(id) || participant === null || !ID.test(owner)) return
  try {
    withStoreLock(dir, () => {
      if (readFeed(dir).some((entry) => entry.id === `f-${id}`)) return
      appendFeedHeld(dir, { id: `f-${id}`, at: now.toISOString(), kind: 'refused', member: owner, participant, message: id, refusedBecause: 'definition' })
    })
  } catch {
    // The node has the refusal from the answer of the call either way.
  }
}

/**
 * M-TALK-DEFINITION: the node holds an org definition version the harness cannot verify, so the owner's messages to the team are refused as `definition`, and
 * none reaches a session. It goes when a version verifies again.
 */
export function lintTalkDefinition(refusal: DefinitionRefusal | null, now: Date): readonly Finding[] {
  if (refusal === null) return []
  const version = refusal.version === null ? 'the org definition' : `version ${refusal.version} of the org definition`
  const signedBy = refusal.unit === null ? '' : ` (signed by ${refusal.signer ?? 'a delegated key'} for the unit ${refusal.unit})`
  const count = refusal.refusedMessages === 0 ? 'no message was sent yet' : `${refusal.refusedMessages} refused so far`
  return [
    makeFinding({
      rule: 'M-TALK-DEFINITION',
      subject: 'talk',
      keySuffix: String(refusal.version ?? 'none'),
      severity: 'high',
      message: `The harness cannot verify ${version} that the node holds${signedBy}, for ${spanText(Math.max(0, minutesSince(refusal.since, now)))}, so it refuses every message of the owner to this team as 'definition' (${count}); the sender's app sees them as not delivered`,
      fix: 'A version a delegated key signed is taken when it follows the last version the root key signed and leaves alone what a message is checked against: the root, the people and their devices, the revoked keys and who may write to each team (team.talk.custody); a unit it adds may have a team only at or below the delegated unit. Also check talk.rootKey and talk.org. A version the root key signs is taken as it is: ask the owner for one with scrum request add',
    }),
  ]
}
