import { optionsOfWords } from './curl-fields.ts'
import { asValue, expanded, NOTHING_SHOWN, variablesOf, type Option, type ShownText } from './curl-variables.ts'

/*
 * The options of `curl` that name a file, where the line does not write them as `--name file`: in the settings that `curl` reads (`-K`, `tool_parsecfg.c`), and as an option that has the
 * variables of `curl` put into its value (`--expand-name`). They are given to the command as words of it, so the rules for a word judge them. Only the options that name a file are taken,
 * and only where the value has the form that names one. The fields of a form are read in curl-fields.ts.
 */

/** A line of the settings: an option without dashes, with them or short, and its value, in quotes or up to a space. */
const LINE = /^[^\S\n]*(?:([A-Za-z][A-Za-z0-9.-]*)(?:[^\S\n]|[=:])+|(--[A-Za-z0-9.-]+)[^\S\n]+|(-[^-\s"'][^\s"']*)[^\S\n]*)(?:"((?:\\.|[^"\\\n])*)"?|(\S+))?/gm
/** What a backslash and a letter stand for in the quotes of the settings; another letter stands for itself. */
const ESCAPES: Readonly<Record<string, string>> = { t: '\t', n: '\n', r: '\r', v: '\v' }
/** The short options that take a value: in a bundle, the first of them takes what stands behind it, or else the next word. */
const TAKES_VALUE = new Set('AbcCdDeEFHKmoPQrtTuUwxXyYz')
const LONG_OF_SHORT: Readonly<Record<string, string>> = { b: 'cookie', c: 'cookie-jar', d: 'data', D: 'dump-header', E: 'cert', H: 'header', K: 'config', o: 'output', T: 'upload-file', w: 'write-out' }

/** The word that names the file in a value, or null where the value has a form that names none. */
type Named = (value: string) => string | null
const whole: Named = (value) => value
const beforePassword: Named = (value) => value.split(':')[0] as string
const withoutEquals: Named = (value) => (value.includes('=') ? null : value)
const behindAt: Named = (value) => (value.startsWith('@') ? value : null)
const namedAt: Named = (value) => (/^[^=]*@/.test(value) ? value : null)

const OPTIONS: ReadonlyMap<string, Named> = new Map<string, Named>([
  // Read.
  ...['upload-file', 'config', 'key', 'cacert', 'capath', 'netrc-file', 'proxy-key', 'proxy-cacert', 'proxy-capath', 'proxy-crlfile', 'crlfile', 'pubkey', 'etag-compare', 'random-file', 'egd-file'].map((name): [string, Named] => [name, whole]),
  ['cert', beforePassword], ['proxy-cert', beforePassword], ['cookie', withoutEquals],
  ...['data', 'data-ascii', 'data-binary', 'json', 'header', 'proxy-header', 'write-out'].map((name): [string, Named] => [name, behindAt]),
  ['data-urlencode', namedAt], ['url-query', namedAt], ['variable', namedAt],
  // Written.
  ...['output', 'dump-header', 'cookie-jar', 'trace', 'trace-ascii', 'stderr', 'etag-save', 'libcurl', 'output-dir', 'hsts', 'alt-svc'].map((name): [string, Named] => [name, whole]),
])

/** An option with its long name, without dashes and `expand-`. */
type Given = Option & { readonly name: string }

const given = (long: string, value: string): Given => {
  const name = long.replace(/^expand-/, '')
  return { name, isVariable: name === 'variable', isExpanded: name !== long, value }
}

/** The long name of the option that a short bundle gives a value to, and the value that is stuck to it. */
export function ofBundle(bundle: string): { readonly name: string; readonly stuck: string } | null {
  const letters = bundle.slice(1)
  const at = [...letters].findIndex((letter) => TAKES_VALUE.has(letter))
  return at === -1 ? null : { name: LONG_OF_SHORT[letters[at] as string] ?? '', stuck: letters.slice(at + 1) }
}

const linesOf = (text: string): readonly Given[] =>
  [...text.matchAll(LINE)].flatMap((found) => {
    const [, bare, dashed, bundle, quoted, plain] = found
    const value = quoted?.replace(/\\(.)/g, (_escape, letter: string) => ESCAPES[letter] ?? letter) ?? plain ?? ''
    if (bundle === undefined) return [given(bare ?? (dashed as string).slice(2), value)]
    const short = ofBundle(bundle)
    return short === null ? [] : [given(short.name, short.stuck === '' ? value : short.stuck)]
  })

/** The options of a text of settings, as it is written, and with the letters that `printf` and `echo -e` take for the end of a line. */
export const settingsOf = (text: string): readonly Given[] => [...linesOf(text), ...(text.includes('\\n') ? linesOf(text.replace(/\\n/g, '\n')) : [])]

/** The options of the words that have variables put into their value. */
const expandedOf = (words: readonly string[]): readonly Given[] => words.flatMap((word, at) => (word.startsWith('--expand-') ? [given(word.slice(2), words[at + 1] ?? '')] : []))

/** The options that name a file, as words of the command: those of the texts of its settings, and those of its own words that have variables put in, with the variables of both. */
export function fileOptionsOf(words: readonly string[], texts: readonly string[], shown: ShownText = NOTHING_SHOWN): readonly string[] {
  const settings = texts.flatMap(settingsOf)
  const variables = variablesOf([...optionsOfWords(words), ...settings], shown)
  return [...expandedOf(words), ...settings].flatMap(({ name, isExpanded, value }) => {
    const named = OPTIONS.get(name)
    if (named === undefined) return []
    const values = isExpanded ? expanded(value, variables).map(asValue) : [value]
    return [...new Set(values.map(named))].flatMap((file) => (file === null || file === '' || file === '-' ? [] : [`--${name}`, file]))
  })
}

/** The options of the words that have their value behind a `=`, as newer versions of `curl` take them, each as two words. */
export const withValueApart = (words: readonly string[]): readonly string[] => words.flatMap((word) => /^(--[A-Za-z0-9.-]+)=(.*)$/s.exec(word)?.slice(1) ?? [])

/** The files of settings that the words behind `curl` name. */
export function configsOf(words: readonly string[]): readonly string[] {
  return words.flatMap((word, at) => {
    if (word === '--config') return words.slice(at + 1, at + 2)
    if (!/^-[^-]/.test(word)) return []
    const short = ofBundle(word)
    return short?.name !== 'config' ? [] : short.stuck === '' ? words.slice(at + 1, at + 2) : [short.stuck]
  })
}
