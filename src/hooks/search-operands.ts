import { ownEntry } from './own-entry.ts'

/** The options that name the files a search takes in, and the pattern of a name that a value of one stands for. */
type NamesFiles = readonly (readonly [string, (value: string) => string])[]
/** How the options of a search program are written: which take a value (joined to them, or in the next word), which of those give the pattern or a folder, which are followed by a command of its own, and which name files. */
type Options = { readonly short: string; readonly long: readonly string[]; readonly patterns: readonly string[]; readonly folders: readonly string[]; readonly commands: readonly string[]; readonly namesFiles: NamesFiles }

const OPTIONS: Readonly<Record<string, Options>> = {
  grep: { short: 'efABCmdD', long: ['--regexp', '--file', '--after-context', '--before-context', '--context', '--max-count', '--directories', '--devices', '--binary-files', '--include', '--include-dir', '--exclude', '--exclude-from', '--exclude-dir', '--label', '--group-separator'], patterns: ['e', 'f', '--regexp', '--file'], folders: [], commands: [], namesFiles: [['--include', (value) => value]] },
  rg: { short: 'efEmjgdtTABCMr', long: ['--regexp', '--file', '--pre', '--pre-glob', '--dfa-size-limit', '--encoding', '--engine', '--max-count', '--regex-size-limit', '--threads', '--glob', '--iglob', '--ignore-file', '--max-depth', '--maxdepth', '--max-filesize', '--type', '--type-not', '--type-add', '--type-clear', '--after-context', '--before-context', '--color', '--colors', '--context', '--context-separator', '--field-context-separator', '--field-match-separator', '--hostname-bin', '--hyperlink-format', '--max-columns', '--path-separator', '--replace', '--sort', '--sortr', '--generate'], patterns: ['e', 'f', '--regexp', '--file', '--files'], folders: [], commands: [], namesFiles: [['g', (value) => value], ['--glob', (value) => value], ['--iglob', (value) => value]] },
  ag: { short: 'ABCGgmpW', long: ['--after', '--before', '--context', '--depth', '--file-search-regex', '--ignore', '--ignore-dir', '--max-count', '--pager', '--path-to-ignore', '--width', '--workers', '--color-line-number', '--color-match', '--color-path'], patterns: ['g'], folders: [], commands: [], namesFiles: [] },
  fd: { short: 'dEteSxXcjCo', long: ['--and', '--max-depth', '--min-depth', '--exact-depth', '--exclude', '--type', '--extension', '--size', '--changed-within', '--changed-before', '--owner', '--format', '--batch-size', '--ignore-file', '--color', '--ignore-contain', '--threads', '--max-results', '--base-directory', '--path-separator', '--search-path'], patterns: [], folders: ['C', '--base-directory', '--search-path'], commands: ['x', 'X', '--exec', '--exec-batch'], namesFiles: [['e', (value) => `*.${value}`], ['--extension', (value) => `*.${value}`]] },
}
/** The other names of `grep`, which read folders with the same options. */
const GREPS = new Set(['grep', 'egrep', 'fgrep', 'rgrep', 'zgrep', 'zegrep', 'zfgrep', 'bzgrep', 'xzgrep', 'zstdgrep'])

/** The name whose options a search program takes. */
export const searchProgram = (name: string): string => (GREPS.has(name) ? 'grep' : name)
const optionsOf = (name: string): Options | undefined => ownEntry(OPTIONS, searchProgram(name))

/** An option (a letter, or a long option, by its whole name where it takes a value), its value, and the place of the word that holds them. */
type Given = readonly [string, string | null, number]
type Words = { readonly operands: readonly string[]; /** The place of the first operand, or -1 */ readonly firstAt: number; readonly options: readonly Given[] }

/** The options of a word of joined letters (`-rne`): the first letter that takes a value has the rest of the word for it, or the next word. */
function lettersOf(word: string, next: string | null, short: string, place: number): { readonly found: readonly Given[]; readonly hasTakenNext: boolean } {
  const letters = [...word.slice(1)]
  const at = letters.findIndex((letter) => short.includes(letter))
  const flags = (at === -1 ? letters : letters.slice(0, at)).map((letter) => [letter, null, place] as const)
  if (at === -1) return { found: flags, hasTakenNext: false }
  const joined = letters.slice(at + 1).join('')
  return { found: [...flags, [letters[at] as string, joined === '' ? next : joined, joined === '' ? place + 1 : place]], hasTakenNext: joined === '' }
}

/** The words of a search, told apart: its options with their values, and what is no option. An option may be cut short (`--recurs`), as the programs let it be. */
function wordsOf(rest: readonly string[], { short, long, commands }: Options): Words {
  const operands: string[] = []
  const options: Given[] = []
  let firstAt = -1
  for (let at = 0; at < rest.length; at += 1) {
    const word = rest[at] as string
    const next = rest[at + 1] ?? null
    if (word === '--') return { operands: [...operands, ...rest.slice(at + 1)], firstAt: firstAt === -1 && at + 1 < rest.length ? at + 1 : firstAt, options }
    if (word.startsWith('--')) {
      const equals = word.indexOf('=')
      const written = equals === -1 ? word : word.slice(0, equals)
      const known = long.find((one) => one === written) ?? long.find((one) => written.length > 4 && one.startsWith(written))
      const isInNext = equals === -1 && known !== undefined
      options.push([known ?? written, equals === -1 ? (isInNext ? next : null) : word.slice(equals + 1), isInNext ? at + 1 : at])
      if (isInNext) at += 1
    } else if (word.startsWith('-') && word !== '-') {
      const { found, hasTakenNext } = lettersOf(word, next, short, at)
      options.push(...found)
      if (hasTakenNext) at += 1
    } else {
      if (firstAt === -1) firstAt = at
      operands.push(word)
    }
    if (commands.includes(options.at(-1)?.[0] ?? '')) break
  }
  return { operands, firstAt, options }
}

/** Whether `grep`, with the options it is given, looks through folders. */
const isRecursiveGrep = (name: string, { options }: Words): boolean =>
  name === 'rgrep' || options.some(([option, value]) => option === 'r' || option === 'R' || (option.length > 4 && ['--recursive', '--dereference-recursive'].some((one) => one.startsWith(option))) || ((option === 'd' || (option.length > 4 && '--directories'.startsWith(option))) && value === 'recurse'))

/** The folders that `find` is given: the words behind its own options (`-L`, `-f <folder>`) and in front of its first test. */
function foldersOfFind(rest: readonly string[]): readonly string[] {
  const named: string[] = []
  let at = 0
  for (; at < rest.length && /^-(?:[HLPEXdsx]+|O\d*|f|D|-)$/.test(rest[at] as string); at += 1) {
    if (rest[at] === '-f' || rest[at] === '-D') at += 1
    if (rest[at - 1] === '-f' && rest[at] !== undefined) named.push(rest[at] as string)
  }
  const behind = rest.slice(at)
  const test = behind.findIndex((word) => word.startsWith('-') || word === '!' || word === '(' || word === ')')
  return [...named, ...(test === -1 ? behind : behind.slice(0, test))]
}

/** The programs that are told by name what to leave out of a copy or to take into it. */
const FILTERING = new Set(['rsync', 'tar', 'gtar', 'bsdtar'])
const FILTERS = ['--exclude', '--include']

/** Where the values of `--exclude` and `--include` stand, up to a `--`, behind which every word is a file. */
function filterPlaces(rest: readonly string[]): readonly number[] {
  const end = rest.indexOf('--')
  const read = end === -1 ? rest : rest.slice(0, end)
  return read.flatMap((word, at) => (FILTERS.some((filter) => word.startsWith(`${filter}=`)) ? [at] : FILTERS.includes(read[at - 1] ?? '') ? [at] : []))
}

/** Whether an option is one that a search is known to take, with a value that names no folder to look in. */
const isNoFolderOption = ({ short, long, folders }: Options, option: string): boolean => (option.length === 1 ? short.includes(option) : long.includes(option)) && !folders.includes(option)

/**
 * Where the words stand that name no folder that is read: what a search looks for, the value of an option of a search that is no folder (a filter, a replacement), and what
 * `rsync` and `tar` are told to leave out or to take.
 */
export function noFolderPlaces(name: string, rest: readonly string[]): readonly number[] {
  const known = optionsOf(name)
  if (known === undefined) return FILTERING.has(name) ? filterPlaces(rest) : []
  const words = wordsOf(rest, known)
  const values = words.options.flatMap(([option, value, place]) => (value !== null && isNoFolderOption(known, option) ? [place] : []))
  const isGiven = words.options.some(([option]) => known.patterns.includes(option))
  return isGiven || words.firstAt === -1 ? values : [...values, words.firstAt]
}

/** The commands that `fd` runs on what it finds, each up to its `;`, and the words left without them. The folder of a file (`{//}`) counts for the file. */
function commandsOf(rest: readonly string[]): { readonly runs: readonly (readonly string[])[]; readonly left: readonly string[] } {
  const at = rest.findIndex((word) => /^(?:-[A-Za-z0-9]*[xX]|--exec(?:-batch)?)$/.test(word))
  if (at === -1) return { runs: [], left: rest }
  const end = [...rest, ';'].indexOf(';', at)
  const command = rest.slice(at + 1, end).map((word) => word.replaceAll('{//}', '{}'))
  const { runs, left } = commandsOf(rest.slice(end + 1))
  return { runs: [command.some((word) => word.includes('{')) ? command : [...command, '{}'], ...runs], left: [...rest.slice(0, at), ...left] }
}

/**
 * A search of another program as the folders and the tests of the `find` that finds the same files or more, or null: what the options leave out by name, and for `fd` the command that it runs
 * on the files. A pattern that is not one of a name alone leaves nothing out.
 */
export function asFind(name: string, rest: readonly string[]): { readonly roots: readonly string[]; readonly tests: readonly string[] } | null {
  const known = optionsOf(name)
  if (known === undefined) return null
  const { runs, left } = known.commands.length === 0 ? { runs: [], left: rest } : commandsOf(rest)
  const folders = foldersSearched(name, left)
  if (folders === null) return null
  const { options } = wordsOf(left, known)
  const patterns = options.flatMap(([option, value]) => known.namesFiles.flatMap(([one, patternOf]) => (one === option && value !== null && !value.startsWith('!') ? [patternOf(value)] : [])))
  const tests = patterns.length === 0 || patterns.some((one) => /[/{}]/.test(one)) ? [] : ['(', ...patterns.flatMap((one, at) => [...(at === 0 ? [] : ['-o']), '-iname', one]), ')']
  // Each command is run on the same files: one after another, whatever the one before it answers.
  return { roots: folders.length === 0 ? ['.'] : folders, tests: runs.length === 0 ? tests : [...tests, '(', ...runs.flatMap((command, at) => [...(at === 0 ? [] : [',']), '-exec', ...command, ';']), ')'] }
}

/**
 * The folders a search program looks in, as the words that name them; empty where it names none, so that it looks in the working folder. Null for a program that is not a search of folders.
 * `find` names its folders before its first test; the others take the pattern first, unless an option gives it.
 */
export function foldersSearched(name: string, rest: readonly string[]): readonly string[] | null {
  if (name === 'find') return foldersOfFind(rest)
  const known = optionsOf(name)
  if (known === undefined) return null
  const words = wordsOf(rest, known)
  if (words.options.some(([option]) => option === '--version' || option === '--help')) return null
  if (searchProgram(name) === 'grep' && !isRecursiveGrep(name, words)) return null
  const given = words.options.flatMap(([option, value]) => (known.folders.includes(option) && value !== null ? [value] : []))
  const isPatternGiven = words.options.some(([option]) => known.patterns.includes(option))
  return [...given, ...(isPatternGiven ? words.operands : words.operands.slice(1))]
}
