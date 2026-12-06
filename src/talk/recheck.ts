import { DEFAULT_TALK_CUSTODY, talkOf } from '../agency-runtime/config.ts'
import type { Config } from '../config.ts'
import { orgUnitOf } from '../members/org-check.ts'
import { participantOf } from './target.ts'
import { readHighestVersion, readLatestDefinition, type StoredMessage } from './store.ts'
import { verifyMessage, type Refusal, type VerifiedMessage } from './verify.ts'

/**
 * Verifies a stored message again at the moment it is delivered, with the pinned root key and the newest org definition kept: what a session is shown is
 * what this check returns, never a field of the record. A record written by hand (a file and an empty marker are all it takes to make one) has no valid
 * signature, so it shows nothing; a message whose device was removed since it was queued is refused too, because the newest definition is the one it is
 * checked against; and one whose target is not this participant is refused, so a real message cannot be moved into another member's inbox.
 */
export type Rechecked = { readonly ok: true; readonly message: VerifiedMessage } | { readonly ok: false; readonly reason: Refusal | 'participant' }
export type Recheck = (record: StoredMessage, participant: string, at?: Date) => Rechecked

/** The check, or null while messages are off. The definition is read once, for the whole delivery. */
export function recheckerFor(config: Config, dir: string, now: Date): Recheck | null {
  const talk = talkOf(config)
  if (talk === null) return null
  const definition = readLatestDefinition(dir)
  const highestVersion = readHighestVersion(dir)
  const unit = orgUnitOf(config)
  return (record, participant, at) => {
    const verdict = verifyMessage(record.signed, definition, {
      rootKey: talk.rootKey, owner: talk.owner, custody: talk.custody ?? DEFAULT_TALK_CUSTODY, ...(unit === null ? {} : { unit }), org: talk.org, team: talk.team, highestVersion, now: at ?? now,
    })
    if (!verdict.ok) return verdict
    if (verdict.message.id !== record.id) return { ok: false, reason: 'malformed' }
    // The target the owner signed names the member it is delivered to, not what the record or the inbox it was found in says.
    return participantOf(config, verdict.message.to) === participant && record.participant === participant ? { ok: true, message: verdict.message } : { ok: false, reason: 'participant' }
  }
}
