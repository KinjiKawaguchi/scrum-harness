import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { parseRuntime } from '../src/agency-runtime/config.ts'
import type { Config } from '../src/config.ts'
import { canonicalJson } from '../src/talk/canonical.ts'
import { createMessage, raiseHighestVersion, writeDefinition, type StoredMessage } from '../src/talk/store.ts'
import type { VerifyContext } from '../src/talk/verify.ts'

/** Keys and signed documents for the talk tests, made here so that no key is written in a file. */

export type Signer = { readonly publicKey: string; readonly sign: (text: string) => string }

export function ed25519Signer(): Signer {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return { publicKey: publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64'), sign: (text) => sign(null, Buffer.from(text), privateKey).toString('base64') }
}

export function p256Signer(): Signer {
  const { publicKey, privateKey }: { publicKey: KeyObject; privateKey: KeyObject } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const point = publicKey.export({ type: 'spki', format: 'der' }).subarray(-65).toString('base64')
  return { publicKey: `p256:${point}`, sign: (text) => sign('sha256', Buffer.from(text), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64') }
}

export const NOW = new Date('2026-11-29T12:00:00Z')
export const AT = '2026-11-29T11:30:00Z'

export type World = {
  readonly root: Signer
  readonly device: Signer
  readonly definition: Record<string, unknown>
  readonly signedDefinition: (body?: Record<string, unknown>, by?: Signer) => Record<string, unknown>
  readonly message: (changes?: Record<string, unknown>, by?: Signer, signer?: string) => Record<string, unknown>
  readonly context: VerifyContext
}

/** An org `acme` whose root is alice, with one member `owner` (account `alice`) who has the device `phone` of the given custody. */
export function world(options: { readonly custody?: string | null; readonly device?: Signer } = {}): World {
  const root = ed25519Signer()
  const device = options.device ?? p256Signer()
  const custody = options.custody === undefined ? 'hardware' : options.custody
  const definition = {
    org: 'acme', label: 'Acme', version: 3, prev: 'a'.repeat(64), root: { account: 'alice', publicKey: root.publicKey },
    departments: [], teams: [{ id: 'app', label: 'app', department: 'dev', node: 'https://alice.example' }], revoked: [], at: '2026-11-24T12:00:00Z',
    people: [{ id: 'owner', label: 'Alice', account: 'alice', department: 'dev', role: 'member', devices: [{ id: 'phone', label: 'Phone', publicKey: device.publicKey, addedAt: '2026-11-24T12:00:00Z', ...(custody === null ? {} : { custody }) }] }],
  }
  const signedDefinition = (body: Record<string, unknown> = definition, by: Signer = root) => ({ body, signer: 'alice', signature: by.sign(`agency/v1/org\n${canonicalJson(body)}`) })
  const message = (changes: Record<string, unknown> = {}, by: Signer = device, signer = 'phone') => {
    const body = { id: '00112233445566778899aabbccddeeff', org: 'acme', team: 'app', to: 'lead', text: 'Where are we on the sign-in page?', account: 'alice', at: AT, ...changes }
    return { body, signer, signature: by.sign(`agency/v1/message\n${canonicalJson(body)}`) }
  }
  const context: VerifyContext = { rootKey: root.publicKey, owner: 'owner', custody: ['hardware'], org: 'acme', team: 'app', highestVersion: 0, now: NOW }
  return { root, device, definition, signedDefinition, message, context }
}

export type Seed = { readonly team?: string; readonly id?: string; readonly to?: string; readonly text?: string; readonly at?: string; readonly participant?: string; readonly inReplyTo?: string }

/**
 * A message as the `message` op stores it: signed by the world's device, with the definition kept and its version recorded. `participant` is where it is
 * filed, which is the target's agent unless a test files it elsewhere.
 */
export function stored(w: World, seed: Seed = {}): StoredMessage {
  const to = seed.to ?? 'SWE1'
  const at = seed.at ?? AT
  const signed = w.message({ to, ...(seed.team === undefined ? {} : { team: seed.team }), ...(seed.id === undefined ? {} : { id: seed.id }), ...(seed.text === undefined ? {} : { text: seed.text }), at, ...(seed.inReplyTo === undefined ? {} : { inReplyTo: seed.inReplyTo }) })
  return {
    id: (signed.body as { id: string }).id, to, participant: seed.participant ?? to, at, expiresAt: new Date(Date.parse(at) + 3_600_000).toISOString(),
    by: 'owner', signed, definitionVersion: 3, state: 'queued',
  }
}

/** Keeps the world's definition as the op would, and queues the messages. */
export function queue(w: World, dir: string, seeds: readonly Seed[] = [{}]): readonly StoredMessage[] {
  writeDefinition(dir, 3, w.signedDefinition())
  raiseHighestVersion(dir, 3)
  return seeds.map((seed) => {
    const record = stored(w, seed)
    createMessage(dir, record)
    return record
  })
}

/** The configuration with messages on, pinned to the world's root. */
export const talkConfig = (base: Config, w: World): Config => ({ ...base, runtime: parseRuntime({ talk: { enabled: true, rootKey: w.root.publicKey, owner: 'owner', org: 'acme', team: 'app' } }) }) as Config
