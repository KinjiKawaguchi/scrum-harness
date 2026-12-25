import { GROUPS, HANDS_OVER, type HandOver, type Value } from './hand-over-table.ts'
import { toolOf } from './tool-names.ts'

/**
 * The paths of this machine that a program hands to another environment: a folder that a container program mounts, the context that it builds from, the folders that a storage or a cluster
 * program uploads (`hand-over-table.ts`). What the program then does there is out of the guard's sight, so each such path is read as a folder that is copied whole to itself: the reasons that
 * stop a copy of a folder that holds a key, or of one that writes a file of the guard, stop the line. What a program only reads is read as a copy to another machine.
 */

/** The values of an option: in the next word, or stuck to the name (`-v/path`, `--volume=/path`, `-v=/path`). A short one may stand behind letters that take no value (`-itv /path`). */
function valuesOf(words: readonly string[], name: string): readonly string[] {
  return words.flatMap((word, at) => {
    if (word === name) return words[at + 1] === undefined ? [] : [words[at + 1] as string]
    if (name.startsWith('--')) return word.startsWith(`${name}=`) ? [word.slice(name.length + 1)] : []
    const letters = word.startsWith(name) ? word : word.replace(/^-[ditPqR]+(?=[A-Za-z])/, '-')
    if (letters === name) return words[at + 1] === undefined ? [] : [words[at + 1] as string]
    return letters.startsWith(name) ? [letters.slice(name.length).replace(/^=/, '')] : []
  })
}

/** The fields of a mount or a secret (`type=bind,"source=/path",target=/in`) that name a path of the machine. */
const sourcesOf = (value: string): readonly string[] =>
  value.split(',').map((field) => /^"?(?:source|src)=(.*?)"?$/is.exec(field)?.[1]).filter((path): path is string => path !== undefined)

/** The paths of this machine in the value of an option. A path may have a colon in it, so one with a name in front is read with and without what stands behind the colon. */
const PATHS_IN: Readonly<Record<Value, (value: string) => readonly string[]>> = {
  path: (value) => [...new Set([value, value.replace(/^[\w.*-]+=/, '')])],
  volume: (value) => [value.split(':')[0] as string],
  fields: sourcesOf,
  behind: (value) => [value, ...value.split(':')],
}

/**
 * The words behind the command of a rule, or null where the line gives another one. In front of each of its words stand options, what may be the value of one, groups of commands, and words that
 * the shell decides. A command of more than one word is also taken where its words stand side by side, whatever is in front.
 */
function behindCommand(words: readonly string[], command: readonly string[]): readonly string[] | null {
  const together = command.length < 2 ? -1 : words.findIndex((_, at) => command.every((word, index) => words[at + index] === word))
  const otherwise = together === -1 ? null : words.slice(together + command.length)
  let next = 0
  for (const [at, word] of words.entries()) {
    if (next === command.length) return words.slice(at)
    if (word === command[next]) next += 1
    else if (!word.startsWith('-') && !/[$`]/.test(word) && !GROUPS.has(word) && !(words[at - 1] ?? '').startsWith('-')) return otherwise
  }
  return next === command.length ? [] : null
}

/** The options whose value is a name or a setting and no path, in the commands that build. */
const NAMES_NO_PATH = new Set(['-t', '--tag', '--build-arg', '--label', '--target', '--platform', '--progress', '--network', '--add-host', '--cache-from', '--cache-to'])
/** The options of a copy that take no value, so that what stands behind them is a path. */
const TAKES_NONE = /^(?:-[aAdDfgLmPqrRuvz]|--(?:recursive|recurse|quiet|dryrun|dry-run|delete|only-show-errors|no-progress|follow-symlinks|no-follow-symlinks|archive|force|overwrite|verbose|progress))$/
/** The options of a copy that always have a value, which is no operand of the copy. */
const TAKES_A_VALUE = /^--(?:zone|project|profile|region|account|container|namespace|context|config|endpoint-url|exclude|include|filter|acl|storage-class|content-type|cache-control|port|transfers|checkers|bwlimit|max-age|max-size|min-size|log-level)$/

/**
 * What a copy is given: the paths that it takes, and the places where they go. The place is its last word. No word is left out: one that may be the value of an option is read as a path that
 * is taken and as a place, and where the last word may be one, so is each word of the copy.
 */
function copied(words: readonly string[]): { readonly taken: readonly string[]; readonly places: readonly string[] } {
  const given = words.flatMap((word, at) => (word.startsWith('-') ? [] : [{ word, option: /^-[^=]*$/.exec(words[at - 1] ?? '')?.[0] ?? '' }]))
  const mayBeValue = ({ option }: { readonly option: string }): boolean => option !== '' && !TAKES_NONE.test(option)
  const operands = given.filter(({ option }) => !TAKES_A_VALUE.test(option))
  const last = operands.at(-1)
  const isOpen = last === undefined || mayBeValue(last)
  const wordsOf = (isRead: (one: (typeof given)[number]) => boolean): readonly string[] => given.filter((one) => isOpen || mayBeValue(one) || isRead(one)).map(({ word }) => word)
  return { taken: wordsOf((one) => one !== last), places: wordsOf((one) => one === last) }
}

export const quoted = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`
/** Whether a variable or a substitution decides the path, other than the two folders that the guard knows. */
export const isDecidedLater = (path: string): boolean => /[$`]/.test(path.replace(/^\$(?:(?:HOME|PWD)(?!\w)|\{(?:HOME|PWD)\})/, ''))
/** The line of shell that stands for a path being handed over: a copy of the folder to itself, or to another machine where the line does not show the path (`$(pwd)`), which is then only read. */
export const asCopy = (path: string): string => `rsync -a ${quoted(path)} ${isDecidedLater(path) ? 'handed:over' : quoted(path)}`
/** The line of shell that stands for a path that is only read: the guard lets the programs of the harness be read, and not be copied on this machine. */
const asRead = (path: string): string => `scp -r ${quoted(path)} handed:over`

/** The line of shell that stands for a file that is fetched: its place is written, and not read. A place that the line does not show gives none. */
export const asFetched = (path: string): string => `rsync -a handed:over ${quoted(path)}`

/** The lines of shell that stand for what a program hands over by one of its rules. */
function linesOfRule({ command, operands, options = {}, onlyReads, otherwise }: HandOver, words: readonly string[]): readonly string[] {
  const behind = behindCommand(words, command)
  if (behind === null) return []
  const named = Object.entries(options).flatMap(([name, value]) => valuesOf(words, name).flatMap(PATHS_IN[value]))
  const sent = operands === 'sent' ? behind.filter((word, at) => !word.startsWith('-') && !NAMES_NO_PATH.has(behind[at - 1] ?? '')) : []
  const { taken, places } = operands === 'copied' || operands === 'synced' ? copied(behind) : { taken: [], places: [] }
  const paths = [...named, ...sent, ...taken].filter((path) => path !== '')
  const handed = (paths.length === 0 && otherwise !== undefined ? [otherwise] : paths).map(onlyReads === true ? asRead : asCopy)
  return [...handed, ...(operands === 'synced' ? places.map(asCopy) : places.filter((place) => !isDecidedLater(place)).map(asFetched))]
}

/** The lines of shell that stand for what a program hands over. */
export function handedPathLines(name: string, words: readonly string[]): readonly string[] {
  return [...new Set((HANDS_OVER.get(toolOf(name)) ?? []).flatMap((rule) => linesOfRule(rule, words)))]
}

/** The list behind `commands=` where other parameters stand beside it (`commands=["a","b"],workingDirectory=["/srv"]`). */
const LIST_OF_COMMANDS = /(?:^|,)commands=(\[(?:[^\]"]|"(?:[^"\\]|\\.)*")*\])/s

/** The command lines in the parameters of a command that a cloud program runs on a machine (`commands=line`, `{"commands":["line"]}`, `commands=["line"]`). */
export function parameterLines(name: string, words: readonly string[]): readonly string[] {
  if (toolOf(name) !== 'aws' || !words.includes('ssm')) return []
  return valuesOf(words, '--parameters').flatMap((value) => {
    const text = LIST_OF_COMMANDS.exec(value)?.[1] ?? value.replace(/^commands=/, '')
    try {
      const parsed: unknown = JSON.parse(text)
      const lines = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as { commands?: unknown }).commands : parsed
      return Array.isArray(lines) ? lines.filter((line): line is string => typeof line === 'string') : []
    } catch {
      // In the short form a comma stands between two commands.
      return [...new Set([text, ...text.split(',')])]
    }
  })
}
