/**
 * Whether a reply looks as if it holds a secret. The frame tells the agent that its reply leaves the machine and holds none; this is the second line behind that
 * rule, for the moment the agent forgets it: a reply that matches is held back, and the owner is told that it was, with no part of its text. The patterns are
 * the high-confidence ones, so that a reply is not held for nothing: private key blocks, tokens of GitHub, Anthropic, AWS and Slack, a JSON web token, a bearer
 * token, an AWS secret key next to its name, and an Agency key. Every private key of Agency on disk is one line, the 32-byte Ed25519 seed as padded standard
 * base64 (44 characters ending in `=`), and a public key has the same shape and is in every definition, so a bare line of that shape is held only when the
 * reply also names a place such a key is kept (`account.key`, `cli-device.key`, `root-keys/`, `sequencer-keys/`, a keychain read), or the word that names it
 * stands next to it. A 64-hex string is never an Agency key (it is a digest) and is never held.
 */
const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bsk-ant-[A-Za-z0-9_-]{10,}/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bxox[abeprs]-[A-Za-z0-9-]{10,}/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  // An AWS secret access key next to its name: 40 characters of base64.
  /\baws_?secret_?access_?key\b\W{0,12}[A-Za-z0-9/+=]{40}\b/i,
]

/** A bearer token: the word and a token of 20 or more characters of the set a token is written in. */
const BEARER = /\bbearer\s+([A-Za-z0-9._~+/=-]{20,})/gi
/**
 * Whether the characters after `bearer` are a token and not words: a token has a digit, or one of the characters tokens use and words do not, so a long hyphenated
 * word ("bearer authentication-token-validation-flow") is a phrase and not held, and an opaque token of 20 characters has a digit as good as always.
 */
const isTokenLike = (text: string): boolean => /[0-9._~+/=]/.test(text)

/** An Agency key (32 bytes as 44 characters of base64) within 20 characters after the word that names it. */
const NAMED_KEY = /\b(?:seed|secret|private[ _-]?key|signing[ _-]?key)\b([^\n]{0,20}?)[A-Za-z0-9+/]{43}=/gi
/** What between the word and the string says that it is a digest (a hash of something, which `secret` was only near), not a key. */
const DIGEST_WORD = /sha\d{3}|digest|hash|integrity|checksum/i

/** The files and places where Agency keeps a private key. */
const KEY_PLACES = /account\.key|cli-device\.key|root-keys\/|sequencer-keys\/|find-generic-password|keychain/i
/** A key of Agency's shape alone on a line, as a key file is. */
const BARE_KEY_LINE = /^\s*[A-Za-z0-9+/]{43}=\s*$/m

export const looksSecret = (text: string): boolean =>
  SECRET_PATTERNS.some((pattern) => pattern.test(text)) ||
  [...text.matchAll(BEARER)].some((match) => isTokenLike(match[1] ?? '')) ||
  [...text.matchAll(NAMED_KEY)].some((match) => !DIGEST_WORD.test(match[1] ?? '')) ||
  (BARE_KEY_LINE.test(text) && KEY_PLACES.test(text))
