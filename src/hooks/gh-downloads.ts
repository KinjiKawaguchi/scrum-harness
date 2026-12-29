import { checkTime } from './judging-time.ts'

/**
 * The folders in which `gh` puts what it downloads, under names that the line does not show: those of the files of a release, and the paths in what a run of a workflow has kept.
 * The options are those of `gh release download --help` and `gh run download --help`. `gh` takes a long one only as a whole.
 */

/** The options that take a value, by the command: `folder` and `file` say where it writes, and the others say what it takes. */
type Options = { readonly folder: readonly string[]; readonly file: readonly string[]; readonly others: readonly string[]; readonly plain: readonly string[] }
const RELEASE: Options = { folder: ['-D', '--dir'], file: ['-O', '--output'], others: ['-R', '--repo', '-p', '--pattern', '-A', '--archive'], plain: ['--clobber', '--skip-existing', '--allow-escape-sequences'] }
const RUN: Options = { folder: ['-D', '--dir'], file: [], others: ['-R', '--repo', '-p', '--pattern', '-n', '--name'], plain: [] }

/** An option with its value: behind a `=`, stuck to its letter, or in the next word. A word that is no such option gives null. */
function valued(options: Options, word: string, next: string): { readonly name: string; readonly value: string; readonly isNext: boolean } | null {
  const [, name = '', isSet, value = ''] = /^(--[a-z-]+|-[A-Za-z])(=?)(.*)$/s.exec(word) ?? []
  if (![...options.folder, ...options.file, ...options.others].includes(name) || (name.startsWith('--') && isSet === '' && value !== '')) return null
  return isSet === '' && value === '' ? { name, value: next, isNext: true } : { name, value, isNext: false }
}

/** The ways to write a place that is not the folder the line is in: written out, a variable behind a folder that is written out (`out/$run`), and a name behind anything (`$TMP/out`), which stays where the variable is empty. */
const WRITTEN_OUT = /^[\w./,:@%+-]+$/
const BEHIND_A_FOLDER = /^(?:~?\/|\.\.?\/)*(?!\.\.?\/)[\w.@%+-]+\/(?:[\w./,:@%+-]|\$\w|\$\{\w+\})*$/
const ENDS_IN_A_NAME = /^[\w./,:@%+${}~-]*\/(?!\.\.?$)[\w.@%+-]+$/
/** Whether a value is a place of its own: the shell may turn any other word into nothing, and `gh` then takes the folder the line is in. */
export const isWrittenOut = (value: string): boolean => WRITTEN_OUT.test(value) || BEHIND_A_FOLDER.test(value) || ENDS_IN_A_NAME.test(value.replace(/\/$/, ''))

/** The folders that a download writes in: the one that an option names, of which the last counts, and the one the line is in unless the options say another place and all of them are known. */
function foldersNamed(options: Options, words: readonly string[]): readonly string[] {
  let folder: string | null = null
  let file: string | null = null
  let isKnown = true
  for (let at = 0; at < words.length && words[at] !== '--'; at += 1) {
    checkTime()
    const word = words[at] as string
    const option = valued(options, word, words[at + 1] ?? '')
    if (option === null) {
      isKnown &&= !word.startsWith('-') || options.plain.includes(word)
      continue
    }
    if (options.folder.includes(option.name)) folder = option.value
    if (options.file.includes(option.name)) file = option.value
    if (option.isNext) at += 1
  }
  const isElsewhere = isKnown && [folder, file].some((value) => value !== null && isWrittenOut(value))
  return [...(folder === null ? [] : [folder]), ...(isElsewhere ? [] : ['.'])]
}

/** Where a line of `gh` puts what it downloads (`rest` are the words behind its name). The files of a release stand in the folder itself, and those of a run anywhere below it. */
export function foldersOfDownload(rest: readonly string[]): readonly { readonly place: string; readonly isBelowToo: boolean }[] {
  const at = rest.indexOf('download')
  const front = rest.slice(0, Math.max(at, 0))
  // An option may stand in front of the command as well, with its value (`gh release --dir out download`): in the next word, unless it is in its own. Behind another word of its own, `download` is a name (`gh release view download`).
  const [group, ...others] = front.filter((word, index) => /^[a-z][a-z-]*$/.test(word) && !/^-(?:-[^=]*|[^-])$/.test(front[index - 1] ?? ''))
  if (others.length > 0 || (group !== 'release' && group !== 'run')) return []
  return foldersNamed(group === 'release' ? RELEASE : RUN, [...front, ...rest.slice(at + 1)]).map((place) => ({ place, isBelowToo: group === 'run' }))
}
