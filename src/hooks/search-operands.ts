/** How the options of a search program are written: which take a value (joined to them, or in the next word), which of those give the pattern or a folder, and which are followed by a command of its own. */
type Options = { readonly short: string; readonly long: readonly string[]; readonly patterns: readonly string[]; readonly folders: readonly string[]; readonly commands: readonly string[] }

const OPTIONS: Readonly<Record<string, Options>> = {
  grep: { short: 'efABCmdD', long: ['--regexp', '--file', '--after-context', '--before-context', '--context', '--max-count', '--directories', '--devices', '--binary-files', '--include', '--include-dir', '--exclude', '--exclude-from', '--exclude-dir', '--label', '--group-separator'], patterns: ['e', 'f', '--regexp', '--file'], folders: [], commands: [] },
  rg: { short: 'efEmjgdtTABCMr', long: ['--regexp', '--file', '--pre', '--pre-glob', '--dfa-size-limit', '--encoding', '--engine', '--max-count', '--regex-size-limit', '--threads', '--glob', '--iglob', '--ignore-file', '--max-depth', '--maxdepth', '--max-filesize', '--type', '--type-not', '--type-add', '--type-clear', '--after-context', '--before-context', '--color', '--colors', '--context', '--context-separator', '--field-context-separator', '--field-match-separator', '--hostname-bin', '--hyperlink-format', '--max-columns', '--path-separator', '--replace', '--sort', '--sortr', '--generate'], patterns: ['e', 'f', '--regexp', '--file', '--files'], folders: [], commands: [] },
  ag: { short: 'ABCGgmpW', long: ['--after', '--before', '--context', '--depth', '--file-search-regex', '--ignore', '--ignore-dir', '--max-count', '--pager', '--path-to-ignore', '--width', '--workers', '--color-line-number', '--color-match', '--color-path'], patterns: ['g'], folders: [], commands: [] },
  fd: { short: 'dEteSxXcjCo', long: ['--and', '--max-depth', '--min-depth', '--exact-depth', '--exclude', '--type', '--extension', '--size', '--changed-within', '--changed-before', '--owner', '--format', '--batch-size', '--ignore-file', '--color', '--ignore-contain', '--threads', '--max-results', '--base-directory', '--path-separator', '--search-path'], patterns: [], folders: ['C', '--base-directory', '--search-path'], commands: ['x', 'X', '--exec', '--exec-batch'] },
}
/** The other names of `grep`, which read folders with the same options. */
const GREPS = new Set(['grep', 'egrep', 'fgrep', 'rgrep', 'zgrep', 'zegrep', 'zfgrep', 'bzgrep', 'xzgrep', 'zstdgrep'])

/** The name whose options a search program takes. */
export const searchProgram = (name: string): string => (GREPS.has(name) ? 'grep' : name)

type Words = { readonly operands: readonly string[]; /** Each option with its value: a letter, or a long option, by its whole name where it takes a value */ readonly options: readonly (readonly [string, string | null])[] }

/** The options of a word of joined letters (`-rne`): the first letter that takes a value has the rest of the word for it, or the next word. */
function lettersOf(word: string, next: string | null, short: string): { readonly found: readonly (readonly [string, string | null])[]; readonly hasTakenNext: boolean } {
  const letters = [...word.slice(1)]
  const at = letters.findIndex((letter) => short.includes(letter))
  const flags = (at === -1 ? letters : letters.slice(0, at)).map((letter) => [letter, null] as const)
  if (at === -1) return { found: flags, hasTakenNext: false }
  const joined = letters.slice(at + 1).join('')
  return { found: [...flags, [letters[at] as string, joined === '' ? next : joined]], hasTakenNext: joined === '' }
}

/** The words of a search, told apart: its options with their values, and what is no option. An option may be cut short (`--recurs`), as the programs let it be. */
function wordsOf(rest: readonly string[], { short, long, commands }: Options): Words {
  const operands: string[] = []
  const options: (readonly [string, string | null])[] = []
  for (let at = 0; at < rest.length; at += 1) {
    const word = rest[at] as string
    const next = rest[at + 1] ?? null
    if (word === '--') return { operands: [...operands, ...rest.slice(at + 1)], options }
    if (word.startsWith('--')) {
      const equals = word.indexOf('=')
      const written = equals === -1 ? word : word.slice(0, equals)
      const known = long.find((one) => one === written) ?? long.find((one) => written.length > 4 && one.startsWith(written))
      const isInNext = equals === -1 && known !== undefined
      options.push([known ?? written, equals === -1 ? (isInNext ? next : null) : word.slice(equals + 1)])
      if (isInNext) at += 1
    } else if (word.startsWith('-') && word !== '-') {
      const { found, hasTakenNext } = lettersOf(word, next, short)
      options.push(...found)
      if (hasTakenNext) at += 1
    } else operands.push(word)
    if (commands.includes(options.at(-1)?.[0] ?? '')) break
  }
  return { operands, options }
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

/**
 * The folders a search program looks in, as the words that name them; empty where it names none, so that it looks in the working folder. Null for a program that is not a search of folders.
 * `find` names its folders before its first test; the others take the pattern first, unless an option gives it.
 */
export function foldersSearched(name: string, rest: readonly string[]): readonly string[] | null {
  if (name === 'find') return foldersOfFind(rest)
  const known = OPTIONS[searchProgram(name)]
  if (known === undefined) return null
  const words = wordsOf(rest, known)
  if (words.options.some(([option]) => option === '--version' || option === '--help')) return null
  if (searchProgram(name) === 'grep' && !isRecursiveGrep(name, words)) return null
  const given = words.options.flatMap(([option, value]) => (known.folders.includes(option) && value !== null ? [value] : []))
  const isPatternGiven = words.options.some(([option]) => known.patterns.includes(option))
  return [...given, ...(isPatternGiven ? words.operands : words.operands.slice(1))]
}
