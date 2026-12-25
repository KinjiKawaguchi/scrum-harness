import { unwrap } from './command-reach.ts'
import { toolOf } from './tool-names.ts'

/** What the programs that stand in front of a command give it: the variables that they set, and the files of settings that they read. Each word is read by the form of the program it belongs to. */

export type Setting = readonly [string, string]
export type FrontWords = {
  readonly settings: readonly Setting[]
  readonly files: readonly string[]
  /** Whether a file is named that the program reads as a script or as json, which this guard does not read. */
  readonly hasUnreadableFile: boolean
}

const NAMED_VALUE = /^([A-Za-z_]\w*)=([\s\S]*)$/
const UNIT_ITEM = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|(\S+)/g
const SCRIPT_FILE = /\.(?:json|[cm]?js|ts)$/i

const settingOf = (text: string): readonly Setting[] => {
  const found = NAMED_VALUE.exec(text)
  return found === null ? [] : [[found[1] as string, found[2] as string]]
}

/** The settings that the text of a property `Environment=` gives: items that a blank separates, each of which may stand in quotes. */
const unitSettings = (text: string): readonly Setting[] => [...text.matchAll(UNIT_ITEM)].flatMap((item) => settingOf(item[1] ?? item[2] ?? item[3] ?? ''))

/** The values that the options give, whether written apart (`-e file`), stuck to the option (`-efile`, `-e=file`) or after `=` (`--file=file`). */
function valuesOf(words: readonly string[], short: readonly string[], long: readonly string[]): readonly string[] {
  const values: string[] = []
  words.forEach((word, at) => {
    if (short.includes(word) || long.includes(word)) values.push(words[at + 1] ?? '')
    const stuck = short.find((name) => word.length > name.length && word.startsWith(name))
    if (stuck !== undefined) values.push(word.slice(stuck.length).replace(/^=/, ''))
    const joined = long.find((name) => word.startsWith(`${name}=`))
    if (joined !== undefined) values.push(word.slice(joined.length + 1))
  })
  return values
}

/** What the words of `systemd-run` give: variables by `--setenv` and `-E`, and by the properties `Environment=` and `EnvironmentFile=`. */
function ofSystemdRun(words: readonly string[]): FrontWords {
  const properties = valuesOf(words, ['-p'], ['--property'])
  const settings = [...valuesOf(words, ['-E'], ['--setenv']).flatMap(settingOf), ...properties.flatMap((text) => (text.startsWith('Environment=') ? unitSettings(text.slice('Environment='.length)) : []))]
  const files = properties.flatMap((text) => (text.startsWith('EnvironmentFile=') ? [text.slice('EnvironmentFile='.length).replace(/^-/, '')] : []))
  return { settings, files, hasUnreadableFile: false }
}

/** The programs that read a file of settings, each read by its own form. */
const READERS: ReadonlyMap<string, (words: readonly string[]) => FrontWords> = new Map([
  ['systemd-run', ofSystemdRun],
  ['dotenv', (words) => ({ settings: valuesOf(words, ['-v'], []).flatMap(settingOf), files: valuesOf(words, ['-e'], []), hasUnreadableFile: false })],
  ['env-cmd', (words) => {
    const files = valuesOf(words, ['-f'], ['--file'])
    return { settings: [], files, hasUnreadableFile: files.some((file) => SCRIPT_FILE.test(file)) }
  }],
])

/** What the programs in front of the command that these words make give it: only the words up to where the command starts, each by the program it follows. */
export function frontWordsOf(words: readonly string[]): FrontWords {
  const inFront = words.length - unwrap(words).rest.length
  const starts = words.flatMap((word, at) => (at < inFront && READERS.has(toolOf(word)) ? [at] : []))
  const found = starts.map((start, index) => (READERS.get(toolOf(words[start] as string)) as (words: readonly string[]) => FrontWords)(words.slice(start + 1, starts[index + 1] ?? inFront)))
  return {
    settings: found.flatMap((one) => one.settings),
    files: found.flatMap((one) => one.files),
    hasUnreadableFile: found.some((one) => one.hasUnreadableFile),
  }
}
