/**
 * Whether a reply looks as if it holds a secret. The frame tells the agent that its reply leaves the machine and holds none; this is the second line behind that
 * rule, for the moment the agent forgets it: a reply that matches is held back, and the owner is told that it was, with no part of its text. The patterns are
 * the high-confidence ones, so that a reply is not held for nothing: private key blocks, tokens of GitHub, Anthropic, AWS and Slack, a JSON web token, a bearer
 * token, an AWS secret key next to its name, and an Agency key. Every private key of Agency on disk is one line, the 32-byte Ed25519 seed as padded standard
 * base64 (44 characters ending in `=`), and a public key has the same shape and is in every definition, so a bare line of that shape is held only when the
 * reply also names a place such a key is kept (`account.key`, `cli-device.key`, `root-keys/`, `sequencer-keys/`, a keychain read), or the word that names it
 * stands next to it. A 64-hex string is never an Agency key (it is a digest) and is never held. Every pattern is read again on the text with its whitespace and
 * invisible characters taken out, and a long run of base64 or hex is held (see `isLongToken`).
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

/**
 * The text with whitespace and the characters that show nothing (zero-width, joiners, bidirectional marks, soft hyphen) taken out, which is how a token split
 * over lines, spaced out or broken with invisible characters is read whole again.
 */
const INVISIBLE = /[\s\u00AD\u034F\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g
export const withoutBreaks = (text: string): string => text.replace(INVISIBLE, '')

/**
 * The patterns, read on text with its breaks taken out (so a token split over lines, spaced out or broken with invisible characters is whole again, and so is
 * one that was not): there are no word boundaries left, and a pattern that names a place (`PRIVATE KEY`) has no space in it. Only the patterns that start with a
 * marker of their own are read this way; a bearer token has none, and words run together would make it match prose, so it is read as written.
 */
const unbroken = (pattern: RegExp): RegExp => new RegExp(pattern.source.replace(/\\b/g, '').replace(/ /g, ''), pattern.flags)
const UNBROKEN_PATTERNS: readonly RegExp[] = SECRET_PATTERNS.map(unbroken)
/** An Agency key, 43 characters of base64 and `=`, in text with its breaks taken out; held when the reply also names a place such a key is kept. */
const KEY_SHAPE = /[A-Za-z0-9+/]{43}=/

/**
 * A long run of what base64 is written in: 48 characters or more with a digit, an upper-case and a lower-case letter in it, and at most three `/` (a path has
 * more, and a word or a name has no digit and no capital together). It is how a secret that was encoded, or any long token that matches none of the patterns above,
 * looks, and a label next to it (`hash`, `checksum`, `digest`) does not make it a digest. What is let through is only what a lock file writes: an integrity string
 * of exactly the form of `sha256-` (43 characters and `=`, which with the prefix is 51 characters long), `sha384-` (64 characters) or `sha512-` (86 characters and `==`); a SHA-256 and a commit id are hex runs shorter than the 96 that are held.
 *
 * The run is also looked for across breaks: pieces of 8 or more characters of that alphabet, one after the other with whitespace or invisible characters between,
 * are joined, so an encoded secret broken into lines or into words is one run again. Only pieces that long are joined, so that prose (short words, punctuation)
 * is never joined into a run.
 */
const LONG_RUN = /[A-Za-z0-9+/_-]{48,}={0,2}/g
const INTEGRITY = /^(?:sha256-[A-Za-z0-9+/]{43}=|sha384-[A-Za-z0-9+/]{64}|sha512-[A-Za-z0-9+/]{86}==)$/
const PIECE = /^[A-Za-z0-9+/_-]{8,}={0,2}$/
const BREAKS = new RegExp(`${INVISIBLE.source}+`)
const hasAllClasses = (run: string): boolean => /[0-9]/.test(run) && /[a-z]/.test(run) && /[A-Z]/.test(run) && (run.match(/\//g) ?? []).length <= 3
const LONG_HEX = /[0-9a-fA-F]{96,}/

/** The pieces of text that were split by breaks and are each long enough to be a part of a token, joined: one string for each stretch of two or more. */
function joinedPieces(text: string): readonly string[] {
  const joined: string[] = []
  let stretch: string[] = []
  const flush = (): void => {
    if (stretch.length >= 2) joined.push(stretch.join(''))
    stretch = []
  }
  for (const piece of text.split(BREAKS)) {
    if (PIECE.test(piece)) stretch.push(piece)
    else flush()
  }
  flush()
  return joined
}

const isLongToken = (text: string): boolean =>
  LONG_HEX.test(text) ||
  [...text.matchAll(LONG_RUN)].some((match) => hasAllClasses(match[0]) && !INTEGRITY.test(match[0])) ||
  joinedPieces(text).some((run) => LONG_HEX.test(run) || (run.length >= 48 && hasAllClasses(run)))

/**
 * An Agency key as 64 hex characters, the same 32 bytes. A hex string of that length is also a digest, so it is held on the same conditions as the base64 form:
 * a word that names a key within 20 characters before it (and no word of a digest between), or a place such a key is kept anywhere in the reply.
 */
const HEX_KEY = /[0-9a-fA-F]{64}/
const NAMED_HEX_KEY = /\b(?:seed|secret|private[ _-]?key|signing[ _-]?key)\b([^\n]{0,20}?)\b[0-9a-fA-F]{64}\b/gi

export const looksSecret = (text: string): boolean => {
  const bare = withoutBreaks(text)
  return (
    UNBROKEN_PATTERNS.some((pattern) => pattern.test(bare)) ||
    [...text.matchAll(BEARER)].some((match) => isTokenLike(match[1] ?? '')) ||
    [...text.matchAll(NAMED_KEY)].some((match) => !DIGEST_WORD.test(match[1] ?? '')) ||
    [...text.matchAll(NAMED_HEX_KEY)].some((match) => !DIGEST_WORD.test(match[1] ?? '')) ||
    ((BARE_KEY_LINE.test(text) || KEY_SHAPE.test(bare) || HEX_KEY.test(bare)) && KEY_PLACES.test(bare)) ||
    isLongToken(text)
  )
}
