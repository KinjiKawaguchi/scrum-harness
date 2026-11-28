import { createPublicKey, verify, type KeyObject } from 'node:crypto'

/**
 * Public keys and signatures as the protocol writes them. A verifier holds no private key: it can say that a signature is good, never make one.
 * An Ed25519 key is its 32 bytes in standard base64 with padding. A P-256 key is `p256:` and its 65-byte uncompressed point in standard base64 with
 * padding; no other form is read, so a key has one text. A signature is 64 bytes in standard base64 (Ed25519, or P-256 as `r` then `s`).
 */

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')
const P256_SPKI_PREFIX = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex')
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/

export type PublicKey = { readonly kind: 'ed25519' | 'p256'; readonly key: KeyObject }

/** The bytes a standard base64 text with padding holds, or null when it is anything else (so the same bytes have one text). */
function strictBase64(text: string): Buffer | null {
  if (!BASE64.test(text) || text.length % 4 !== 0) return null
  const bytes = Buffer.from(text, 'base64')
  return bytes.toString('base64') === text ? bytes : null
}

export function parsePublicKey(text: string): PublicKey | null {
  const isP256 = text.startsWith('p256:')
  const bytes = strictBase64(isP256 ? text.slice('p256:'.length) : text)
  if (bytes === null) return null
  try {
    if (isP256) {
      if (bytes.length !== 65 || bytes[0] !== 0x04) return null
      return { kind: 'p256', key: createPublicKey({ key: Buffer.concat([P256_SPKI_PREFIX, bytes]), format: 'der', type: 'spki' }) }
    }
    if (bytes.length !== 32) return null
    return { kind: 'ed25519', key: createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, bytes]), format: 'der', type: 'spki' }) }
  } catch {
    return null
  }
}

/** Whether `signature` is the key's signature of `text`. Anything that does not parse or does not match is false, never an error. */
export function isSignedBy(key: PublicKey, text: string, signature: string): boolean {
  const bytes = strictBase64(signature)
  if (bytes === null || bytes.length !== 64) return false
  try {
    const data = Buffer.from(text, 'utf8')
    return key.kind === 'ed25519' ? verify(null, data, key.key, bytes) : verify('sha256', data, { key: key.key, dsaEncoding: 'ieee-p1363' }, bytes)
  } catch {
    return false
  }
}
