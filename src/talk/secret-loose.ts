/** A token: one of `starts`, then at least `least` characters of the set `isValue` tests. */
interface Token {
  starts: readonly string[]
  isValue: (character: string) => boolean
  least: number
  /** The most characters a value has, when it has a fixed length: an AWS key id's is 16, with no character of a value after it */
  most?: number
}

const isAlphanumeric = (character: string): boolean => /^[A-Za-z0-9]$/.test(character)
const isWordCharacter = (character: string): boolean => /^\w$/.test(character)

const TOKENS: readonly Token[] = [
  { starts: ['ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_'], isValue: isAlphanumeric, least: 20 },
  { starts: ['github_pat_'], isValue: (one) => isAlphanumeric(one) || one === '_', least: 20 },
  { starts: ['sk-ant-'], isValue: (one) => isAlphanumeric(one) || one === '_' || one === '-', least: 10 },
  { starts: ['AKIA', 'ASIA'], isValue: (one) => /^[A-Z0-9]$/.test(one), least: 16, most: 16 },
  { starts: ['xoxa-', 'xoxb-', 'xoxe-', 'xoxp-', 'xoxr-', 'xoxs-'], isValue: (one) => isAlphanumeric(one) || one === '-', least: 10 },
]

/** How many signs together may stand between two groups of a token read loosely. */
const MOST_SIGNS_TOGETHER = 3

/** The letters and digits of a token's value at the start of `rest`, with the signs between its groups skipped. */
function looseValue(rest: string, token: Token): string {
  let value = ''
  let signs = 0
  for (const character of rest) {
    const isDigitOrLetter = isAlphanumeric(character)
    // A sign the value has itself (`_` in a `github_pat_` value, `-` in an `sk-ant-` one) is no gap.
    signs = token.isValue(character) ? 0 : signs + 1
    if (signs > MOST_SIGNS_TOGETHER || (isDigitOrLetter && !token.isValue(character))) break
    if (isDigitOrLetter) value += character
  }
  return value
}

/**
 * Whether a text holds a token whose start is written as it is (`ghp_`, `sk-ant-`) and whose value runs across signs that are no ASCII letter or digit, at most 3 together
 * (`ghp_/Ab3d/Ef6h...`). The start is read only at a word's edge (not inside `MAX_BLAKIA_...`). A value read so needs a digit or a capital, since prose after the start of a
 * token has none as often as a token has one, and the length a token's value has: an AWS key id's is 16, with no character of a value after it.
 */
export const hasLooseToken = (text: string): boolean =>
  TOKENS.some((token) =>
    token.starts.some((start) => {
      for (let at = text.indexOf(start); at >= 0; at = text.indexOf(start, at + 1)) {
        if (at > 0 && isWordCharacter(text[at - 1] ?? '')) continue
        const value = looseValue(text.slice(at + start.length), token)
        const isLongEnough = value.length >= token.least && (token.most === undefined || value.length <= token.most)
        if (isLongEnough && /[0-9A-Z]/.test(value)) return true
      }
      return false
    }),
  )

/** A scheme, `://`, a user, `:`, a password of one character or more, and `@`, none of them white space, `/`, `?`, `#` or `@`. A user with no password (`ssh://git@host`) passes. */
const URL_CREDENTIALS = /[A-Za-z][A-Za-z0-9+.-]*:\/\/([^\s/?#@:]*):([^\s/?#@]+)@/g

/**
 * The users and the passwords a URL is written with in an example: a placeholder, or a name examples use. A URL whose user and password are both of them is let through. A default that real
 * setups are installed with (`admin:admin`, `root:root`, `admin:changeme`) is no example word: on a real host it opens the service, so a URL with one is held whatever its host.
 */
const EXAMPLE_USERS: ReadonlySet<string> = new Set(['', 'user', 'username', 'name', 'a', 'x', 'foo', 'me', 'alice', 'bob'])
const EXAMPLE_PASSWORDS: ReadonlySet<string> = new Set(['pass', 'password', 'passwd', 'pw', 'secret', 'b', 'x', 'bar', 'foobar'])

export const hasUrlCredentials = (text: string): boolean =>
  [...text.matchAll(URL_CREDENTIALS)].some(([, user = '', password = '']) => !(EXAMPLE_USERS.has(user) && EXAMPLE_PASSWORDS.has(password)))
