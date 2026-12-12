import { canonicalJson } from './canonical.ts'
import { verifiedDefinition, type Definition, type DeviceEntry } from './definition.ts'
import { isSignedBy, parsePublicKey } from './keys.ts'
import { textProblem } from './text-rule.ts'

/**
 * Whether a message really is the team owner's, checked by the harness itself with a verifier that holds no key: the message's device signature, against the
 * devices an org definition signed by the pinned root key lists. The node's word is not taken: who wrote, and under what name, is read from the definition.
 * A refusal names one reason, which the node logs and the conversation shows; it never holds a word of the text.
 */

export type Refusal = 'signature' | 'device' | 'custody' | 'owner' | 'definition' | 'expired' | 'malformed'

/** How long a message is good for, and how far ahead of the clock its time may be. */
export const MESSAGE_LIFETIME_MS = 60 * 60_000
export const MESSAGE_AHEAD_MS = 5 * 60_000

export type VerifyContext = {
  /** The org's root public key, as the configuration pins it. */
  readonly rootKey: string
  /** The member id of the team's owner. */
  readonly owner: string
  /** The kinds of key custody a device may have to write (`hardware`, `browser`), as the configuration lists them: used only while the org's definition says nothing for the team's unit (the unit whose id is the team's name, as the node reads it, whatever `orgUnit` says). */
  readonly custody: readonly string[]
  /** The org and the team the runtime call is about. */
  readonly org: string
  readonly team: string
  /** The highest definition version already verified; a lower one is refused. */
  readonly highestVersion: number
  /** The definitions kept before this one, oldest first, which a version a delegated key signed is checked from */
  readonly earlier?: readonly unknown[]
  readonly now: Date
}

export type VerifiedMessage = {
  readonly id: string
  readonly org: string
  readonly team: string
  readonly to: string
  readonly text: string
  readonly at: string
  readonly inReplyTo: string | null
  /** The member's id in the definition, and the label the definition gives (not yet made printable). */
  readonly by: string
  readonly byLabel: string
  readonly deviceId: string
}

export type Verification = { readonly ok: true; readonly message: VerifiedMessage; readonly definitionVersion: number } | { readonly ok: false; readonly reason: Refusal }

const refuse = (reason: Refusal): Verification => ({ ok: false, reason })

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/
const MESSAGE_ID = /^[0-9a-f]{32}$/
const REPLY_ID = /^[a-z0-9-]{1,64}$/
/** A `talkWith`: a letter or digit, then up to 119 letters, digits, `_` and `-` (the node's `is_talk_with`; unlike a decision's target it has no `#`, and no `.`, so `..` is never a path segment of a URL). */
const TARGET = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/
/** The protocol's `Timestamp`: RFC 3339 in UTC, ending in Z, fractional seconds allowed. */
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/
const BODY_FIELDS = new Set(['id', 'org', 'team', 'to', 'text', 'inReplyTo', 'account', 'at'])

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

type Body = { readonly id: string; readonly org: string; readonly team: string; readonly to: string; readonly text: string; readonly inReplyTo: string | null; readonly account: string; readonly at: string }

/** The signed body when it has exactly the fields of a message, each of the shape the protocol gives it. */
function bodyOf(value: unknown): Body | null {
  if (!isRecord(value) || !Object.keys(value).every((key) => BODY_FIELDS.has(key))) return null
  const { id, org, team, to, text, inReplyTo, account, at } = value
  const isShaped =
    typeof id === 'string' && MESSAGE_ID.test(id) && typeof org === 'string' && ID.test(org) && typeof team === 'string' && ID.test(team) &&
    typeof to === 'string' && TARGET.test(to) && typeof text === 'string' && typeof account === 'string' && ID.test(account) && typeof at === 'string' && TIME.test(at) &&
    (inReplyTo === undefined || inReplyTo === null || (typeof inReplyTo === 'string' && REPLY_ID.test(inReplyTo)))
  // An explicit null is absent, as it is in the canonical text the device signed.
  return isShaped ? { id, org, team, to, text, inReplyTo: inReplyTo ?? null, account, at } : null
}

function isFresh(at: string, now: Date): boolean {
  const written = Date.parse(at)
  return !Number.isNaN(written) && now.getTime() - written <= MESSAGE_LIFETIME_MS && written - now.getTime() <= MESSAGE_AHEAD_MS
}

/** The custody a device may have to write to the team: the definition's word for the unit whose id is the team's name (the node's rule), and the configuration's list only while the definition says nothing. */
export function custodyOf(definition: Definition, team: string, configured: readonly string[]): readonly string[] {
  return definition.units.find((one) => one.id === team)?.talkCustody ?? configured
}

function deviceProblem(device: DeviceEntry | undefined, revoked: ReadonlySet<string>, custody: readonly string[]): Refusal | null {
  if (device === undefined || revoked.has(device.publicKey)) return 'device'
  return device.custody !== null && custody.includes(device.custody) ? null : 'custody'
}

/**
 * Checks a signed message and the definition that comes with it, in the order the design gives (revision 2, B.5). The org and team are checked here; the target
 * (`to`) is checked by the op against the team's agents, before anything is stored, because it needs the harness's configuration of the team.
 */
export function verifyMessage(signed: unknown, definitionInput: unknown, context: VerifyContext): Verification {
  if (!isRecord(signed) || typeof signed.signer !== 'string' || typeof signed.signature !== 'string') return refuse('malformed')
  const body = bodyOf(signed.body)
  if (body === null) return refuse('malformed')
  const definition = verifiedDefinition(definitionInput, context.rootKey, context.highestVersion, context.earlier)
  if (definition === null || definition.org !== context.org) return refuse('definition')
  const person = definition.people.find((one) => one.id === context.owner)
  if (person === undefined || person.account !== body.account) return refuse('owner')
  const device = person.devices.find((one) => one.id === signed.signer)
  const problem = deviceProblem(device, definition.revoked, custodyOf(definition, context.team, context.custody))
  if (problem !== null || device === undefined) return refuse(problem ?? 'device')
  const key = parsePublicKey(device.publicKey)
  let text: string
  try {
    text = `agency/v1/message\n${canonicalJson(signed.body)}`
  } catch {
    return refuse('malformed')
  }
  if (key === null || !isSignedBy(key, text, signed.signature)) return refuse('signature')
  if (!isFresh(body.at, context.now)) return refuse('expired')
  if (body.org !== context.org || body.team !== context.team || textProblem(body.text) !== null) return refuse('malformed')
  const message: VerifiedMessage = { id: body.id, org: body.org, team: body.team, to: body.to, text: body.text, at: body.at, inReplyTo: body.inReplyTo, by: person.id, byLabel: person.label, deviceId: device.id }
  return { ok: true, message, definitionVersion: definition.version }
}
