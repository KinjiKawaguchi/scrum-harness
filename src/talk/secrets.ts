import { escapesDecoded } from './secret-escapes.ts'
import { shown } from './secret-lookalikes.ts'
import { holdsEncodedMarker } from './secret-encoded.ts'
import { hasNamedValue } from './secret-generic.ts'
import { hasLooseToken, hasUrlCredentials } from './secret-loose.ts'

/**
 * Whether a reply looks as if it holds a secret. The frame tells the agent that its reply leaves the machine and holds none; this is the second line behind that
 * rule, for the moment the agent forgets it: a reply that matches is held back, and the owner is told that it was, with no part of its text. The patterns are
 * the high-confidence ones, so that a reply is not held for nothing: private key blocks, tokens of GitHub, Anthropic, AWS and Slack, a JSON web token, a bearer
 * token, an AWS secret key next to its name, and an Agency key. Every private key of Agency on disk is one line, the 32-byte Ed25519 seed as padded standard
 * base64 (44 characters ending in `=`), and a public key has the same shape and is in every definition, so a bare line of that shape is held only when the
 * reply also names a place such a key is kept (`account.key`, `cli-device.key`, `root-keys/`, `sequencer-keys/`, `agent-keys/`, a keychain read), or the word that names it
 * stands next to it. A 64-hex string is never an Agency key (it is a digest) and is never held. Every pattern is read again on the text with its whitespace and
 * invisible characters taken out, and a long run of base64 or hex is held (see `isLongToken`). A text is read as it was written and with its escapes undone (`%XX` up to three
 * times, then JSON and hex escapes and HTML character references), once with each escape that stands for no character kept as written and once with it taken out, and each of
 * these in NFKC and with the letters that look Latin read as Latin (`secret-lookalikes.ts`). A token's start is also read with up to 3 signs between the groups of its value
 * (`secret-loose.ts`), and a URL with a user and a password is held. A letter with a mark on it (an accent, a line under it) is not read as the plain letter, and an escape of a kind
 * not named here (`\U0000XXXX`, `\x{…}`, an octal one, `%uXXXX`), or one cut in two by another put inside it, is not read as what it stands for.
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

/**
 * A basic authorization header: the word and 12 or more characters of base64, which is what a user and a password make. Like a bearer token it is held only when the characters
 * are not a word: a digit or a base64 symbol in them, or a user and a password (a colon) in what they decode to, so "basic configuration" is a phrase and "Basic dXNlcjpwYXNz" is not.
 */
const BASIC = /\bbasic\s+([A-Za-z0-9+/]{12,}={0,2})/gi
const isBasicCredential = (text: string): boolean => /[0-9+/=]/.test(text) || Buffer.from(text, 'base64').toString('latin1').includes(':')

/** A bearer token: the word and a token of 20 or more characters of the set a token is written in. */
const BEARER = /\bbearer\s+([A-Za-z0-9._~+/=-]{20,})/gi
/**
 * Whether the characters after `bearer` are a token and not words: a token has a digit, or one of the characters tokens use and words do not, so a long hyphenated
 * word ("bearer authentication-token-validation-flow") is a phrase and not held, and an opaque token of 20 characters has a digit as good as always.
 */
const isTokenLike = (text: string): boolean => /[0-9._~+/=]/.test(text)

/**
 * The patterns that start with a marker of their own, as they read once what a person puts between the characters of a token is taken out: whitespace and invisible characters
 * as above, and `.`, `,`, `;`, `:`, quotes, `|` and `-` (`PUNCTUATION`). The underscore stays, since it is in the markers `ghp_` and `github_pat_`, and a prose that is run
 * together ("high priority") does not make one. The hyphens of `sk-ant-` and `xox?-` are gone from the text, so they are gone from the patterns. The value of an Anthropic key has a digit
 * or a capital in it, as a word has not: "task antipattern review" is run together to the letters of the marker and no more.
 */
const PUNCTUATION = /[.,;:'"`|-]/g
const MARKED_PATTERNS: readonly RegExp[] = [
  /gh[pousr]_[A-Za-z0-9]{20,}/,
  /github_pat_[A-Za-z0-9_]{20,}/,
  /skant(?=[A-Za-z0-9_]*[0-9A-Z])[A-Za-z0-9_]{10,}/,
  /(?:AKIA|ASIA)[0-9A-Z]{16}/,
  /xox[abeprs][A-Za-z0-9]{10,}/,
]

/** An Agency key (32 bytes as 44 characters of base64) within 20 characters after the word that names it. */
const NAMED_KEY = /\b(?:seed|secret|private[ _-]?key|signing[ _-]?key)\b([^\n]{0,20}?)[A-Za-z0-9+/]{43}=/gi
/** What between the word and the string says that it is a digest (a hash of something, which `secret` was only near), not a key. */
const DIGEST_WORD = /sha\d{3}|digest|hash|integrity|checksum/i

/** The files and places where Agency keeps a private key. */
const KEY_PLACES = /account\.key|cli-device\.key|root-keys\/|sequencer-keys\/|agent-keys\/|find-generic-password|keychain/i
/** A key of Agency's shape alone on a line, as a key file is. */
const BARE_KEY_LINE = /^\s*[A-Za-z0-9+/]{43}=\s*$/m

/**
 * The text with whitespace and the characters that show nothing taken out, which is how a token split over lines, spaced out or broken with invisible characters is
 * read whole again. What shows nothing is every control character (`Cc`: U+0000 to U+001F and U+007F to U+009F), every character Unicode marks as ignorable by default
 * (zero-width characters, joiners, variation selectors, tags, the fillers of Hangul), every format character (`Cf`: bidirectional marks, soft hyphen, the invisible operators)
 * and the blank of Braille.
 */
const INVISIBLE = /[\s\p{Cc}\p{Default_Ignorable_Code_Point}\p{Cf}\u2800]/gu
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
const BREAKS = new RegExp(`${INVISIBLE.source}+`, 'u')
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

/** Where the sequence of UTF-8 that starts at `at` ends, or nothing when what stands there is no character (a byte that starts none, a cut sequence, an overlong or surrogate form). */
function utf8End(bytes: readonly number[], at: number): number | undefined {
  const first = bytes[at] ?? 0
  if (first < 0x80) return at + 1
  const length = first >= 0xf0 && first <= 0xf4 ? 4 : first >= 0xe0 && first <= 0xef ? 3 : first >= 0xc2 && first <= 0xdf ? 2 : 0
  if (length === 0 || at + length > bytes.length) return undefined
  const rest = bytes.slice(at + 1, at + length)
  if (!rest.every((byte) => byte >= 0x80 && byte <= 0xbf)) return undefined
  const second = rest[0] ?? 0
  const isOverlongOrOut = (first === 0xe0 && second < 0xa0) || (first === 0xed && second > 0x9f) || (first === 0xf0 && second < 0x90) || (first === 0xf4 && second > 0x8f)
  return isOverlongOrOut ? undefined : at + length
}

/**
 * The text with each run of `%XX` read once as UTF-8: a token written as escapes is the token. A byte of a run that is no part of a character (`%FF`, or `%C3` with no byte after it),
 * which `decodeURIComponent` refuses, stays as written, or is taken out when `isDropping`; the escapes before and after it are still read. A `%` of another width (U+FF05) starts no escape.
 */
export const percentDecoded = (text: string, isDropping = false): string =>
  text.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
    const bytes = Array.from({ length: run.length / 3 }, (_, index) => Number.parseInt(run.slice(index * 3 + 1, index * 3 + 3), 16))
    let decoded = ''
    for (let at = 0; at < bytes.length; ) {
      const end = utf8End(bytes, at)
      if (end === undefined) {
        decoded += isDropping ? '' : run.slice(at * 3, at * 3 + 3)
        at += 1
      } else {
        decoded += Buffer.from(bytes.slice(at, end)).toString('utf8')
        at = end
      }
    }
    return decoded
  })

/**
 * Whether a text looks as if it holds a secret, as it is written and as it reads once its escapes are undone (with an escape that stands for no character kept as written, and
 * taken out), each also in its compatibility form (NFKC), so that a token in full-width or mathematical letters is the token in plain ones, and as `shown` reads it.
 */
export const looksSecret = (text: string): boolean => {
  const written = [text, unescaped(text), unescaped(text, true)]
  return [...new Set([...written, ...written.map((one) => one.normalize('NFKC')), ...written.map(shown)])].some(holdsSecret)
}

/**
 * The text with its escapes undone, in at most three rounds: each round percent-decodes once, then reads `\uXXXX`, `\u{…}`, `\xXX` and an HTML character reference once each. So an escape
 * written in escapes, of the same kind (`%255F` is `_`) or of another (`&#37;5F`, `\u00255F`), is read as what it stands for, to three levels. An escape that stands for no
 * character stays as written, or is taken out when `isDropping`, so that one put inside a token (`%FF`, `\uD800`, `&#xD800;`) does not keep the token from being read whole.
 */
const unescaped = (text: string, isDropping = false): string => [0, 1, 2].reduce((one) => escapesDecoded(percentDecoded(one, isDropping), isDropping), text)

/** Whether `bare`, a text with its breaks taken out, holds one of the marker patterns. */
const holdsMarker = (bare: string): boolean => UNBROKEN_PATTERNS.some((pattern) => pattern.test(bare))

const holdsSecret = (text: string): boolean => {
  const bare = withoutBreaks(text)
  return (
    UNBROKEN_PATTERNS.some((pattern) => pattern.test(bare)) ||
    MARKED_PATTERNS.some((pattern) => pattern.test(bare.replace(PUNCTUATION, ''))) ||
    hasLooseToken(text) ||
    hasUrlCredentials(text) ||
    [...text.matchAll(BEARER)].some((match) => isTokenLike(match[1] ?? '')) ||
    [...text.matchAll(BASIC)].some((match) => isBasicCredential(match[1] ?? '')) ||
    [...text.matchAll(NAMED_KEY)].some((match) => !DIGEST_WORD.test(match[1] ?? '')) ||
    [...text.matchAll(NAMED_HEX_KEY)].some((match) => !DIGEST_WORD.test(match[1] ?? '')) ||
    ((BARE_KEY_LINE.test(text) || KEY_SHAPE.test(bare) || HEX_KEY.test(bare)) && KEY_PLACES.test(bare)) ||
    hasNamedValue(text) ||
    holdsEncodedMarker(text, { withoutBreaks, holdsMarker }) ||
    isLongToken(text)
  )
}
