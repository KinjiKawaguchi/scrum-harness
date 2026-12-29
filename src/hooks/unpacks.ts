import { foldersOfTool } from './download-outputs.ts'
import { foldersOfDownload } from './gh-downloads.ts'
import { nameOf } from './disk-names.ts'
import { gitSubcommand } from './git-commands.ts'
import { checkTime } from './judging-time.ts'
import { unpackedByPython } from './output-options.ts'
import { OTHER_NAMES, toolOf } from './tool-names.ts'
import { foldersOfWget } from './wget-outputs.ts'

/**
 * The folders in which a tool writes files whose names the line does not show: they are in an archive, in a patch or in what git keeps. A tool writes under the folder that an option names,
 * or else under the one the line is in. Where a line can be read in more than one way, each folder it may mean counts, and it counts as writing unless its first word says that it only reads.
 */

/** A folder that is written in: `isBelowToo` says that any file below it may be written, so that a folder above a guarded one counts as well. */
export type Unpacked = { readonly place: string; readonly isBelowToo: boolean }

/**
 * How a tool is read. `into` are the options that name the folder; `needs` are those of which one must be there for anything to be written, and `verbs` the words of which one must be.
 * `reads` is a first word, behind options that are known, with which nothing is written, and `anywhere` a word with which the archive may name any file of the disk. With `isBundled` the first word is a group of letters
 * without a dash too. `plain` is an option that takes no value, and `takes` one that takes the next word. With `isLast` the last word may be the folder, and with `isAlsoHere` the folder the line is in counts whatever an option names.
 */
type Tool = {
  readonly into: readonly string[]; readonly needs?: readonly string[]; readonly verbs?: readonly string[]; readonly reads?: RegExp; readonly anywhere?: RegExp
  readonly plain?: RegExp; readonly takes?: RegExp
  readonly isBundled?: true; readonly isLast?: true; readonly isAlsoHere?: true
}
const TAR: Tool = { into: ['C', 'directory', 'cd', 'one-top-level'], needs: ['x', 'extract', 'get'], reads: /^-?x[vzj]*O/, anywhere: /^-[a-eg-z]*P|^--(?:absolute-|insecure)/, plain: /^-[xvzjJpmk]+$/, takes: /^-[xvzjJpmk]*f$/, isBundled: true }
const UNZIP: Tool = { into: ['d'], reads: /^-[ltvzZpc][a-z]*$/, anywhere: /^-[a-ce-z]*:/, plain: /^-[oqnju]+$/ }
const CPIO: Tool = { into: ['D', 'directory'], needs: ['i', 'extract', 'p', 'pass-through'], reads: /^-itv?$/, isLast: true }
const SEVEN_ZIP: Tool = { into: ['o'], verbs: ['x', 'e'], anywhere: /^-spf/ }
const RAR: Tool = { into: ['op'], verbs: ['x', 'e'], isLast: true }
const PATCH: Tool = { into: ['d', 'directory'], reads: /^--(?:dry-run|check)$/, plain: /^-(?:p\d+|[sNfE])$/, takes: /^-[pi]$/ }
const APPLE_ARCHIVE: Tool = { into: ['d'], verbs: ['extract'] }
const TOOLS: ReadonlyMap<string, Tool> = new Map([
  ['tar', TAR],
  ['unzip', UNZIP],
  ...['cpio', 'bsdcpio', 'gcpio'].map((name) => [name, CPIO] as const),
  ...['7z', '7zz', '7za', '7zr'].map((name) => [name, SEVEN_ZIP] as const),
  ...['rar', 'unrar'].map((name) => [name, RAR] as const),
  ['patch', PATCH],
  ...['aa', 'yaa'].map((name) => [name, APPLE_ARCHIVE] as const),
  ['pax', { into: [], needs: ['r'], isLast: true }],
  ['jar', { into: ['C', 'dir'], needs: ['x', 'extract'], isBundled: true, isAlsoHere: true }],
  ['ar', { into: ['output'], needs: ['x'], isBundled: true }],
  ['unar', { into: ['o', 'output-directory'] }],
  ['xar', { into: ['C'], needs: ['x'] }],
  ['cabextract', { into: ['d', 'directory'], reads: /^-[lt]$|^--(?:list|test)$/ }],
  ['unsquashfs', { into: ['d', 'dest'] }],
  ['uudecode', { into: ['o'], reads: /^-p$/ }],
])

/** Whether a word may be one of the options: a letter in a group of letters, or a long option, whole or cut short, with one dash or two. */
function mayBe(names: readonly string[], word: string): boolean {
  const long = /^--?([^=]+)/.exec(word)?.[1] ?? ''
  return names.some((name) => (name.length === 1 ? /^-[^-]/.test(word) && word.includes(name) : long.length > 1 && name.startsWith(long)))
}

/** A text as it is, with a look at the time: a line may hold any number of folders, each read from the ones before it. */
function timed(text: string): string {
  checkTime()
  return text
}

/** The folder that an option names in a word: what is stuck to it, or else the next word. Each letter of a group may be the option. */
function namedAt(tool: Tool, words: readonly string[], at: number): readonly string[] {
  const word = words[at] as string
  const next = words[at + 1] ?? '.'
  return tool.into.flatMap((name) => {
    if (name.length === 1) return !mayBe([name], word) ? [] : [...word].flatMap((letter, index) => (letter === name ? [word.slice(index + 1) || next] : []))
    if (mayBe([name], word)) return [word.includes('=') ? word.slice(word.indexOf('=') + 1) : next]
    return word.startsWith(`-${name}`) ? [word.slice(name.length + 1)] : []
  })
}

/** The place of the first word behind the options that are known, from a place in the words on. */
function behindKnown(tool: Tool, words: readonly string[], from: number): number {
  let at = from
  while (tool.plain?.test(words[at] ?? '') === true || tool.takes?.test(words[at] ?? '') === true) at += tool.takes?.test(words[at] ?? '') === true ? 2 : 1
  return at
}

/**
 * Whether an option names the folder instead of the one the line is in: only where nothing but the archive and options that are known stand in front of it. Anything else there may take it
 * for a value, or be a file that is written before it. A folder that the shell may turn into another one (a variable, a pattern, `~+`) may be the one the line is in.
 */
function isElsewhere(tool: Tool, words: readonly string[], named: readonly string[]): boolean {
  const [first = ''] = words
  const behind = behindKnown(tool, words, tool.isBundled !== true || first.startsWith('-') ? 0 : /^x[vzj]*f$/.test(first) ? 2 : 1)
  // A tool that is not called with a group of letters takes the archive without an option.
  const at = tool.isBundled !== true && !(words[behind] ?? '-').startsWith('-') ? behind + 1 : behind
  // `xzC` is a group too: the folder is then the next word.
  const isGroup = /^x[a-z]*C$/.test(first)
  const word = isGroup ? `-${first}` : words[at] ?? ''
  const isNamed = tool.into.some((name) => (name.length > 1 ? word.startsWith(`--${name}`) : word.startsWith(`-${name}`) || (/^-[A-Za-z]+$/.test(word) && word.endsWith(name) && tool.plain?.test(word.slice(0, -1)) === true)))
  // This one takes a value behind a `=` alone, and makes up a folder in the one the line is in without it.
  const isMadeUp = words.some((one) => mayBe(['one-top-level'], one) && one.startsWith('--') && !one.includes('='))
  return tool.isAlsoHere !== true && isNamed && !isMadeUp && [...named, ...(isGroup ? [words[1] ?? ''] : [])].every((place) => /^[\w./,:@%+-]+$/.test(place))
}

const isWhole = (path: string): boolean => /^[/~$]/.test(path)

/** The most folders that are read from one another: a line that names more is taken as writing anywhere. */
const MOST_IN_TURN = 64

/** The folders that are named one after the other, each as a path from the ones before it. */
function inTurn(folders: readonly string[]): readonly string[] {
  let from = ''
  return folders.map((one) => {
    from = timed(from === '' || isWhole(one) ? one : `${from}/${one}`)
    return from
  })
}

/** The folders a tool writes in, by its own options. */
function byTool(tool: Tool, words: readonly string[]): readonly string[] {
  const [first = ''] = words
  const isBundle = tool.isBundled === true && /^[A-Za-z]+$/.test(first)
  const spelled = isBundle ? [`-${first}`, ...words] : words
  if (tool.verbs !== undefined && !words.some((word) => tool.verbs?.includes(word.toLowerCase()) === true)) return []
  if (tool.needs !== undefined && !spelled.some((word) => mayBe(tool.needs as readonly string[], word))) return []
  // `unzip` takes a letter back behind a second dash, and behind another option a word without a dash is a name in the archive.
  const asked = tool.reads?.test(first) === true ? 0 : behindKnown(tool, words, 0)
  if (tool.reads?.test(words[asked] ?? '') === true && (asked === 0 || words[asked]?.startsWith('-') === true) && !words.slice(asked + 1).some((word) => /^-.*-/.test(word))) return []
  const named = words.flatMap((_, at) => namedAt(tool, words, at))
  if (named.length > MOST_IN_TURN || spelled.some((word) => tool.anywhere?.test(word) === true)) return ['/']
  // The values of a group without a dash follow it one after the other: any of the next words may be the folder.
  const behindBundle = isBundle && namedAt(tool, [`-${first}`], 0).length > 0 ? words.slice(1) : []
  const last = tool.isLast === true ? words.filter((word) => !word.startsWith('-')).slice(-1) : []
  return [...named, ...inTurn(named), ...behindBundle, ...last, ...(isElsewhere(tool, words, named) ? [] : ['.'])]
}

/** The commands of git that put files in the worktree, from what git keeps or from a patch. */
export const GIT_WRITES: ReadonlySet<string> = new Set(['apply', 'am', 'checkout', 'checkout-index', 'cherry-pick', 'clean', 'merge', 'pull', 'read-tree', 'rebase', 'reset', 'restore', 'revert', 'stash', 'switch'])
/** The options with which `apply`, `clean` and `restore` write nothing there, where they have no other. */
const GIT_READS: ReadonlyMap<string, ReadonlySet<string>> = new Map([['apply', new Set(['--check', '--stat', '--numstat', '--summary', '--cached'])], ['clean', new Set(['-n', '--dry-run'])], ['restore', new Set(['--staged'])]])
const STASH_READS = new Set(['list', 'show', 'drop', 'clear', 'create', 'store'])

/** The folders in which a line of git writes: the ones its options name, or else the one the line is in. */
function byGit(words: readonly string[]): readonly Unpacked[] {
  const sub = gitSubcommand(words)
  if (sub === null || !GIT_WRITES.has(sub.name) || (sub.name === 'stash' && STASH_READS.has(sub.after[0] ?? ''))) return []
  const reads = GIT_READS.get(sub.name)
  const options = sub.after.filter((word) => word.startsWith('-'))
  if (reads !== undefined && options.length > 0 && options.every((word) => reads.has(word))) return []
  const front = words.slice(0, words.length - sub.after.length - 1)
  const valuesOf = (among: readonly string[], option: string): readonly string[] => among.flatMap((word, index) => (!mayBe([option], word) ? [] : [word.includes('=') ? word.slice(word.indexOf('=') + 1) : among[index + 1] ?? '.']))
  const led = front.flatMap((word, index) => (word === '-C' ? [front[index + 1] ?? '.'] : []))
  if (sub.after.some((word) => word.startsWith('--unsafe'))) return [{ place: '/', isBelowToo: true }]
  const from = inTurn(['.', ...led]).at(-1) as string
  const others = [...valuesOf(front, 'work-tree'), ...valuesOf(sub.after, 'directory'), ...valuesOf(sub.after, 'prefix')]
  return [from, ...others.map((place) => (isWhole(place) ? place : `${from}/${place}`))].map((place) => ({ place, isBelowToo: sub.name === 'apply' || sub.name === 'am' }))
}

/** The variables of the environment that hold options of such a tool. */
const HOLDS_OPTIONS: ReadonlyMap<string, Tool> = new Map([['TAR_OPTIONS', TAR], ['UNZIP', UNZIP], ['UNZIPOPT', UNZIP]])

/** The folders that a word of the line sets for a later tool: the worktree of git, or the options that a variable holds. */
function bySetting(word: string, next: string | undefined): readonly Unpacked[] {
  const [name = '', ...value] = word.split('=')
  const held = value.join('=')
  if (name === 'GIT_WORK_TREE' || name.toLowerCase() === 'core.worktree') return [{ place: value.length > 0 ? held : next ?? '.', isBelowToo: false }]
  const tool = HOLDS_OPTIONS.get(name)
  const words = held.split(/\s+/)
  return tool === undefined ? [] : words.flatMap((_, at) => namedAt(tool, words, at)).map((place) => ({ place, isBelowToo: true }))
}

/** The tools whose last word is always the folder, with the option by which they unpack. */
const NAMES_ITS_FOLDER: ReadonlyMap<string, RegExp> = new Map([['ditto', /^-[A-Za-z]*x/], ['pkgutil', /^--expand/]])

/** The names of every tool that is read here, with the other names it is installed by: `bin/scrum` asks node about them. */
export const UNPACKERS: readonly string[] = [...TOOLS.keys(), ...NAMES_ITS_FOLDER.keys()].flatMap((name) => [name, ...(OTHER_NAMES[name] ?? [])])

/** The names that `pax -s` puts in place of the ones in the archive: what stands between the signs of the pattern is a path of its own. */
const renamedByPax = (rest: readonly string[]): readonly string[] => rest.flatMap((word, at) => {
  const pattern = /^-[a-z]*s(.*)$/s.exec(word)?.[1]
  const written = pattern === '' ? rest[at + 1] ?? '' : pattern ?? ''
  return written.split(written[0] ?? '').slice(2, 3)
})

/** The folders that a command writes in without a name for the files, by the tool it runs (`words`) and by what it sets (`all` its words). */
export function foldersUnpacked(words: readonly string[], all: readonly string[]): readonly Unpacked[] {
  const name = toolOf(words[0] ?? '')
  const rest = words.slice(1)
  const tool = TOOLS.get(name)
  const unpacks = NAMES_ITS_FOLDER.get(name)
  const isMoreGiven = all.slice(0, all.length - words.length).some((word) => nameOf(word).endsWith('xargs'))
  const places = tool !== undefined ? byTool(tool, rest) : unpacks !== undefined && rest.some((word) => unpacks.test(word)) ? rest.slice(-1) : unpackedByPython(words).map(({ place }) => place)
  return [...[...places, ...(name === 'pax' ? renamedByPax(rest) : [])].map((place) => ({ place, isBelowToo: true })), ...(name === 'git' ? byGit(rest) : []), ...(name === 'gh' ? foldersOfDownload(rest) : []), ...(name === 'wget' ? foldersOfWget(rest, isMoreGiven) : []), ...foldersOfTool(name, rest, isMoreGiven), ...all.flatMap((word, at) => bySetting(word, all[at + 1]))]
}
