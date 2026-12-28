import { isWrittenOut } from './gh-downloads.ts'
import { checkTime } from './judging-time.ts'

/*
 * Where the download tools other than `curl`, `gh` and `wget` put a file whose name the line does not say, by the documentation of each. The other side may give the name, or a part of it, so the one
 * in the address is no answer: the folder is judged, unless the line names the output or another folder.
 */

/** A folder that is written in: `isBelowToo` says that folders below it are made as well. */
type Folder = { readonly place: string; readonly isBelowToo: boolean }
const at = (place: string, isBelowToo = false): Folder => ({ place, isBelowToo })

/**
 * How a tool is read. `folder` and `file` are the options that name a folder and the output, and `lists` those with which more outputs are written, under names of their own. Nothing is written without
 * one of `needs`, where there are any, and nothing with one of `nothing`, but for `undoes`. A tool goes on to the files that a fetched one lists, unless each of `follows` is off. `letters` are the
 * short names of these options, and `plain` the letters of others that take no value.
 */
type Tool = {
  readonly folder?: string; readonly file: string; readonly lists?: readonly string[]; readonly needs?: string; readonly nothing?: readonly string[]; readonly undoes?: string
  readonly follows?: readonly string[]
  readonly letters: Readonly<Record<string, string>>; readonly plain: string
}
/** HTTPie and `xh` print what they fetch, but for `--download`. */
const HTTP: Tool = { file: '--output', needs: '--download', letters: { o: '--output', d: '--download' }, plain: 'bcfhjmqxFSvI46' }
const ARIA2C: Tool = {
  folder: '--dir', file: '--out', lists: ['--input-file', '--torrent-file', '--metalink-file', '--force-sequential'], nothing: ['--dry-run', '--show-files'], follows: ['--follow-torrent', '--follow-metalink'],
  letters: { d: '--dir', o: '--out', i: '--input-file', T: '--torrent-file', M: '--metalink-file', Z: '--force-sequential', S: '--show-files' }, plain: 'cqDnPV',
}
const AXEL: Tool = { file: '--output', letters: { o: '--output' }, plain: 'acknpqvN46' }
const YT_DLP: Tool = {
  folder: '--paths', file: '--output', nothing: ['--simulate', '--dump-json', '--dump-single-json', '--list-formats'], undoes: '--no-simulate',
  letters: { P: '--paths', o: '--output', s: '--simulate', j: '--dump-json', J: '--dump-single-json', F: '--list-formats' }, plain: 'cegiklnqvwxACU46',
}
const TOOLS: ReadonlyMap<string, Tool> = new Map([['aria2c', ARIA2C], ['axel', AXEL], ['http', HTTP], ['https', HTTP], ['xh', HTTP], ['xhs', HTTP], ['yt-dlp', YT_DLP]])
/** Switches among the options above: they take no word behind them. */
const SWITCHES = new Set(['--download', '--force-sequential', '--dry-run', '--show-files', '--simulate', '--no-simulate', '--dump-json', '--dump-single-json', '--list-formats'])

/** How a line names the output of each download tool that the guard knows, or its folder. */
export const NAMES_OUTPUT: ReadonlyMap<string, string> = new Map([
  ['aria2c', '--dir'], ['axel', '--output'], ['curl', '--output'], ['gh', '--dir'], ['http', '--output'], ['https', '--output'], ['lwp-download', 'a path behind the address'],
  ['rclone', 'a path behind the address'], ['wget', '--output-document'], ['xh', '--output'], ['xhs', '--output'], ['yt-dlp', '--output'],
])

/** What the words give: the options of the table with all their values, the words that are no option, and whether no option may be the value of an unknown one in front of it. */
type Read = { readonly given: ReadonlyMap<string, readonly string[]>; readonly operands: readonly string[]; readonly isCertain: boolean }

function read(tool: Tool, words: readonly string[]): Read {
  const names = [tool.folder, tool.file, tool.needs, tool.undoes, ...(tool.lists ?? []), ...(tool.nothing ?? []), ...(tool.follows ?? [])].filter((name) => name !== undefined)
  const found: { readonly name: string; readonly value: string }[] = []
  const operands: string[] = []
  let isCertain = true
  for (let index = 0; index < words.length; index += 1) {
    checkTime()
    const word = words[index] as string
    const next = words[index + 1] ?? ''
    if (!/^-./s.test(word)) {
      operands.push(word)
      continue
    }
    const letters = word.startsWith('--') ? [] : [...word.slice(1)]
    const from = letters.findIndex((letter) => !tool.plain.includes(letter) && !SWITCHES.has(tool.letters[letter] ?? ''))
    for (const letter of new Set(from === -1 ? letters : letters.slice(0, from))) if (tool.letters[letter] !== undefined) found.push({ name: tool.letters[letter], value: word.endsWith('false') ? 'false' : '' })
    if (letters.length > 0 && from === -1) continue
    const [, long = '', isSet = '', joined = ''] = /^(--[^=]*)(=?)(.*)$/s.exec(word) ?? []
    // A long name may be cut short.
    const name = letters.length > 0 ? tool.letters[letters[from] as string] : names.includes(long) ? long : long.length < 5 ? undefined : names.find((one) => one.startsWith(long))
    const value = letters.length > 0 ? letters.slice(from + 1).join('') : joined
    const hasValue = value !== '' || isSet !== ''
    if (name === undefined) isCertain &&= hasValue || !next.startsWith('-')
    else if (hasValue || SWITCHES.has(name)) found.push({ name, value })
    else found.push({ name, value: next }), (index += 1)
  }
  const given = new Map([...new Set(found.map(({ name }) => name))].map((name) => [name, found.filter((one) => one.name === name).map(({ value }) => value)]))
  return { given, operands, isCertain }
}

/** The folder that a template of `yt-dlp` leads to, where the site fills in the name. Its own template has the mark of the site in brackets, which no kept file has. */
function ofTemplate(base: string | undefined, written: string): readonly Folder[] {
  // `%%` is a sign of the name.
  const template = written.replace(/^[a-z_]+:/, '').replaceAll('%%', '__')
  const field = template.indexOf('%')
  if (field === -1) return base === undefined ? [] : [at(`${base}/${template}`)]
  const folder = template.slice(0, field).replace(/[^/]*$/, '') || '.'
  return [at(base === undefined || /^[/~]/.test(folder) ? folder : `${base}/${folder}`, template.slice(field).includes('/'))]
}

/** `yt-dlp --print-to-file template file` adds what is printed to a file, whose name is a template too. A long name may be cut short. */
function printedTo(words: readonly string[], bases: readonly (string | undefined)[]): readonly Folder[] {
  return words.flatMap((word, index) => {
    const file = word.length >= '--print-to'.length && '--print-to-file'.startsWith(word) ? words[index + 2] : undefined
    if (file === undefined) return []
    return bases.flatMap((base) => (file.includes('%') ? ofTemplate(base, file) : [at(base === undefined || /^[/~]/.test(file) ? file : `${base}/${file}`)]))
  })
}

function byTool(program: string, tool: Tool, words: readonly string[], isMoreGiven: boolean): readonly Folder[] {
  const { given, operands, isCertain } = read(tool, words)
  const isList = tool.lists?.some((name) => given.has(name)) === true
  // The files of a list are fetched, not shown.
  const isOn = (name: string): boolean => given.get(name)?.every((value) => value !== 'false') === true && !(name === '--show-files' && given.has('--input-file'))
  const isNothing = tool.nothing?.some(isOn) === true && !given.has(tool.undoes ?? '')
  if (isNothing || (tool.needs !== undefined && !given.has(tool.needs)) || (operands.length === 0 && !isList && !isMoreGiven)) return []
  const folders = given.get(tool.folder ?? '') ?? []
  const files = given.get(tool.file) ?? []
  if (program === 'yt-dlp') {
    const bases = folders.length === 0 ? [undefined] : folders.map((folder) => folder.replace(/^[a-z_]+:/, ''))
    return [...printedTo(words, bases), ...files.flatMap((file) => bases.flatMap((base) => ofTemplate(base, file)))]
  }
  // What a list names, or a file that was fetched, has names of its own, with folders.
  const isMany = isList || tool.follows?.some((name) => given.get(name)?.every((value) => value === 'false') !== true) === true
  const isFile = files.length > 0 && !isMany && !(isMoreGiven && program === 'aria2c')
  const isNamed = isCertain && [folders.at(-1), isFile ? files.at(-1) : undefined].some((value) => value !== undefined && isWrittenOut(value))
  // An output that is named stands in the folder that is named.
  const outputs = files.flatMap((file) => {
    checkTime()
    return folders.length === 0 ? [file] : folders.map((folder) => `${folder}/${file}`)
  })
  return [...outputs.map((place) => at(place)), ...[...(isFile ? [] : folders), ...(isNamed ? [] : ['.'])].map((place) => at(place, isMany))]
}

/** `lwp-download [-a] [-s] address [folder or file]`: the ending of the name goes by the kind that the other side gives. */
function byLwp(words: readonly string[], isMoreGiven: boolean): readonly Folder[] {
  const [address, to] = words.filter((word) => !/^-./s.test(word))
  if (address === undefined && !isMoreGiven) return []
  return [...(to === undefined ? [] : [at(to)]), ...(to !== undefined && isWrittenOut(to) ? [] : [at('.')])]
}

/** `rclone copyurl address folder-or-file`. A place on another machine has a `:` in it, and a list may name folders. */
function byRclone(words: readonly string[]): readonly Folder[] {
  const command = words.indexOf('copyurl')
  return command === -1 ? [] : words.slice(command + 1).map((word) => word.replace(/^:local[^:]*:/, '')).filter((word) => !/^-./s.test(word) && !/^[^/]*:/.test(word)).map((place) => at(place, words.includes('--urls')))
}

/** Where a download tool writes under a name that the line does not say. With `isMoreGiven`, `xargs` gives more words than the line has. */
export function foldersOfTool(program: string, words: readonly string[], isMoreGiven: boolean): readonly Folder[] {
  const tool = TOOLS.get(program)
  if (tool !== undefined) return byTool(program, tool, words, isMoreGiven)
  return program === 'lwp-download' ? byLwp(words, isMoreGiven) : program === 'rclone' ? byRclone(words) : []
}
