/**
 * A value next to a generic name of a credential: `password: …`, `api_key=…`, `export SERVICE_TOKEN=…`, `the token is …`. It is held when the value looks like one: no space, and at
 * least `LEAST` ASCII letters and digits, a letter and a digit among them, so that `token: <redacted>`, `password=$DB_PASSWORD` and `the secret is out` pass.
 */

/** The names of a credential, as the last part of a longer name: `token`, `SERVICE_TOKEN`, `authToken` and `api-token` end in one; `tokens` and `token_count` do not. */
const NAMES: readonly string[] = [
  'password',
  'passwd',
  'passphrase',
  'pwd',
  'secret',
  'token',
  'credential',
  'credentials',
  'apikey',
  'api_key',
  'api-key',
  'accesskey',
  'access_key',
  'access-key',
  'secretkey',
  'secret_key',
  'secret-key',
  'privatekey',
  'private_key',
  'private-key',
]

/** The fewest ASCII letters and digits of a value: the signs between them do not count, so that `false|\1#` passes. */
const LEAST = 8

const QUOTES = '"\'`'
const isSpace = (character: string | undefined): boolean => character !== undefined && /^\s$/.test(character)
const isQuote = (character: string | undefined): boolean => character !== undefined && QUOTES.includes(character)
/** Whether `text` has `word` at `at`, in any case of the ASCII letters (not of others: the Kelvin sign is no `k`). */
const startsWithAnyCase = (text: string, at: number, word: string): boolean =>
  text.slice(at, at + word.length).replace(/[A-Z]/g, (letter) => letter.toLowerCase()) === word

/** Where the white space that starts at `from` ends. */
const skipSpaces = (text: string, from: number): number => {
  let at = from
  while (isSpace(text[at])) at += 1
  return at
}

/**
 * Whether a part of a name starts at `at`: at the start of the text, after a character that is no ASCII letter or digit (`SERVICE_TOKEN`, `api-token`), or at a capital (`authToken`,
 * `DBPASSWORD`), so that only a name in small letters (`mypassword`) does not part.
 */
function startsANamePart(text: string, at: number): boolean {
  const before = text[at - 1]
  return before === undefined || !/^[A-Za-z0-9]$/.test(before) || /^[A-Z]$/.test(text[at] ?? '')
}

/**
 * The value given after a name that ends at `end`: a closing quote may follow the name, then `:`, `:=`, `=` or ` is ` (a comparison, `==`, gives none), then the value up to the next
 * space or quote, without an opening quote.
 */
function valueAfter(text: string, end: number): string | undefined {
  const afterQuote = end + (isQuote(text[end]) ? 1 : 0)
  const spaced = skipSpaces(text, afterQuote)
  const isSpaced = spaced > afterQuote
  let at = spaced
  if (text[at] === ':') at += text[at + 1] === '=' ? 2 : 1
  else if (text[at] === '=' && text[at + 1] !== '=') at += 1
  else if (isSpaced && startsWithAnyCase(text, at, 'is') && skipSpaces(text, at + 2) > at + 2) at += 2
  else return undefined
  at = skipSpaces(text, at)
  if (isQuote(text[at])) at += 1
  const rest = text.slice(at)
  const valueEnd = rest.search(/[\s"'`]/)
  return valueEnd < 0 ? rest : rest.slice(0, valueEnd)
}

/** Whether a value looks like a credential: `LEAST` ASCII letters and digits or more, a letter and a digit among them. */
const looksLikeAValue = (value: string): boolean =>
  (value.match(/[A-Za-z0-9]/g) ?? []).length >= LEAST && /[A-Za-z]/.test(value) && /[0-9]/.test(value)

/** Whether `text` gives a value that looks like a credential right after a name of one. */
export const hasNamedValue = (text: string): boolean => {
  for (let at = 0; at < text.length; at += 1) {
    for (const name of NAMES) {
      if (!startsWithAnyCase(text, at, name) || !startsANamePart(text, at)) continue
      const value = valueAfter(text, at + name.length)
      if (value !== undefined && looksLikeAValue(value)) return true
    }
  }
  return false
}
