/** The options of each search program that take a value in the next word, so that the value is not taken for the pattern or a folder. */
const WITH_VALUE: Readonly<Record<string, ReadonlySet<string>>> = {
  grep: new Set(['-e', '-f', '-A', '-B', '-C', '-m', '-d', '-D', '--include', '--exclude', '--exclude-dir', '--regexp', '--file', '--max-count', '--context', '--label']),
  rg: new Set(['-e', '-f', '-A', '-B', '-C', '-m', '-g', '-t', '-T', '-j', '-M', '-r', '--regexp', '--file', '--glob', '--type', '--type-not', '--max-count', '--context', '--replace', '--threads', '--max-columns']),
  ag: new Set(['-A', '-B', '-C', '-G', '-g', '-m', '--depth', '--ignore', '--ignore-dir', '--file-search-regex']),
  fd: new Set(['-e', '-E', '-t', '-d', '-x', '-X', '-j', '-S', '-c', '--extension', '--exclude', '--type', '--max-depth', '--min-depth', '--size', '--color', '--threads']),
}
const PATTERN_GIVEN_BY_OPTION = /^(?:-[A-Za-z]*[ef]|--regexp|--file)$/
const IS_RECURSIVE_GREP = /^(?:-[A-Za-z]*[rR]|--recursive|--dereference-recursive)/

/** Whether a program, with the options it is given, looks through the folders under the ones it is told of (and under the working folder where it is told of none). */
export function searchesFolders(name: string, rest: readonly string[]): boolean {
  if (name === 'grep') return rest.some((word) => IS_RECURSIVE_GREP.test(word) || word === '-d=recurse') || rest.some((word, at) => word === '-d' && rest[at + 1] === 'recurse')
  return ['rg', 'ag', 'fd', 'find'].includes(name)
}

/** Whether a word of `find` starts its tests, so that the words in front of it are the folders it looks in. */
const isTestOfFind = (word: string): boolean => word.startsWith('-') || word === '!' || word === '(' || word === ')'

/** The words of a search that are not options, with the value an option takes and a `--` left out. */
function operandsOf(name: string, rest: readonly string[]): readonly string[] {
  const withValue = WITH_VALUE[name] ?? new Set<string>()
  const operands: string[] = []
  let isEnd = false
  for (let at = 0; at < rest.length; at += 1) {
    const word = rest[at] as string
    if (!isEnd && word === '--') isEnd = true
    else if (!isEnd && word.startsWith('-') && word !== '-') at += withValue.has(word) ? 1 : 0
    else operands.push(word)
  }
  return operands
}

/**
 * The folders a search program looks in, as the words that name them; empty where it names none, so that it looks in the working folder. Null for a program that is not a search.
 * `find` names its folders before its first test; the others take the pattern first, unless an option gives it.
 */
export function foldersSearched(name: string, rest: readonly string[]): readonly string[] | null {
  if (!searchesFolders(name, rest)) return null
  if (name === 'find') return rest.slice(0, Math.max(0, rest.findIndex(isTestOfFind) === -1 ? rest.length : rest.findIndex(isTestOfFind)))
  const operands = operandsOf(name, rest)
  const isPatternGiven = name === 'fd' ? false : rest.some((word) => PATTERN_GIVEN_BY_OPTION.test(word)) || (name === 'rg' && rest.includes('--files'))
  return isPatternGiven ? operands : operands.slice(1)
}
