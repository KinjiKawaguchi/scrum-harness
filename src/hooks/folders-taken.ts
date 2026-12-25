import { basename, sep } from 'node:path'
import { effective, isInterpreter, nonOptions, SHELLS, unwrap } from './command-reach.ts'
import { isInsideOnDisk, nameOf } from './disk-names.ts'
import { partsOfFind, reachesGuarded } from './find-tests.ts'
import { changesByFind, changesFound, type Writes, WRITES_NOTHING } from './found-changes.ts'
import { readingsOf } from './folder-paths.ts'
import { gitSubcommand } from './git-commands.ts'
import { checkTime } from './judging-time.ts'
import { hasPattern, patternReaches } from './pattern-reach.ts'
import { targetsOf } from './real-paths.ts'
import { asFind } from './search-operands.ts'
import type { SimpleCommand } from './shell-words.ts'
import { bracesExpanded } from './spelled-names.ts'
import { OTHER_NAMES, toolOf } from './tool-names.ts'
import { isHomeOrAbove, pathsWritten } from './written-part.ts'

/**
 * The folders that a command takes away with all that is in them: it removes or moves them, empties them, or changes who may use them. What it does to such a folder it does to every file
 * below it, so the folder counts as each of the files, and as each folder on the way to one, up to the root of the disk. A command that adds a file to a folder takes nothing away.
 */

const isOption = (word: string): boolean => /^-./.test(word)
const hasLetter = (words: readonly string[], letters: RegExp, long: RegExp): boolean => words.some((word) => (word.startsWith('--') ? long.test(word) : isOption(word) && letters.test(word)))
/** Whether a change goes down to what is in a folder. The small letter is a right to `chmod`: one that takes it from the owner counts anyway. */
const isRecursive = (words: readonly string[]): boolean => hasLetter(words, /[rR]/, /^--r(?:e(?:c\w*)?)?$/)

/** The words that `mv` moves: all but the last, or all of them where an option names the folder they go to, or where the two change places. */
function movedBy(rest: readonly string[]): readonly string[] {
  const isTarget = (word: string): boolean => /^(?:-[A-Za-z]*t|--target\S*[^=])$/.test(word) && !word.includes('=')
  const files = nonOptions(rest.filter((_, at) => !isTarget(rest[at - 1] ?? '')))
  // Without a folder to go into, a link that has the name is replaced.
  return hasLetter(rest, /[tTh]/, /^--(?:target|exchange|no-t)/) ? files : files.slice(0, -1)
}

/** The name that `ln` gives to a link where it does not go into a folder of that name: a link that has it is replaced, or the folder itself (`-F`). */
function replacedByLink(rest: readonly string[]): readonly string[] {
  const files = nonOptions(rest)
  return hasLetter(rest, /[nhTF]/, /^--no-/) ? [files.length === 1 ? basename(files[0] as string) : (files.at(-1) ?? '')] : []
}

/** One part of a mode that leaves the owner of a folder all that they may do in it: `u+rwx`, `go-w`, `u=rwx`. */
const KEEPS = /^(?:[ugoa]*\+[rwxXst]+|[go]+[-=][rwxXst]*|[ugoa]*=(?=\w*r)(?=\w*w)(?=\w*[xX])[rwxXst]+)$/
/** Whether a mode leaves the owner all that they may do: `755`, or parts that each do. */
const keepsItsOwner = (mode: string): boolean => /^[0-7]*7[0-7]{2}$/.test(mode) || mode.split(',').every((part) => KEEPS.test(part))
/** The folders whose rights are changed: all where the change goes down to the files in them, or else those whose owner may do less behind it. A mode such as `-x` is spelled like an option. */
function closedBy(rest: readonly string[]): readonly string[] {
  const mode = rest.find((word) => !/^-(?:[vfch]+|-.*)$/.test(word)) ?? ''
  return !isRecursive(rest) && keepsItsOwner(mode) ? [] : nonOptions(rest)
}

/** The folders that `install -d` gives other rights or another owner. */
function closedByInstall(rest: readonly string[]): readonly string[] {
  if (!hasLetter(rest, /d/, /^--dir/)) return []
  const modes = rest.flatMap((word, at) => { const found = /^(?:-[A-Za-z]*?m|--mode=?)(.*)$/.exec(word); return found === null ? [] : [found[1] === '' ? rest[at + 1] ?? '' : found[1] as string] })
  return modes.every(keepsItsOwner) && !hasLetter(rest, /o/, /^--owner/) ? [] : nonOptions(rest)
}

/** The folders that git is told to go to, one from the other. None where the text does not show one of them, or names a worktree beside them. */
function ledByGit(rest: readonly string[]): readonly string[] {
  const front = rest.slice(0, rest.length - (gitSubcommand(rest)?.after.length ?? 0) - 1)
  const led = front.flatMap((word, at) => (word === '-C' ? [front[at + 1] ?? '.'] : []))
  return led.some((folder) => /^$|[$`]/.test(folder)) || front.some((word) => /^--work-tree|^core\.worktree/i.test(word)) ? [] : led
}
/** Whether what a command takes away is told with the folder that its own options lead to in front: it is then read from where the command stands, and not from that folder once more. */
export const hasFolderInFront = (words: readonly string[]): boolean => toolOf(words[0] ?? '') === 'git' && ledByGit(words.slice(1)).length > 0

/** What a command of git removes from the disk, in the folder that it is told to go to. Where that is not shown, the names stay as they are. */
function clearedByGit(rest: readonly string[]): readonly string[] {
  const { name, after } = gitSubcommand(rest) ?? { name: '', after: [] }
  const behind = (from: string, place: string): string => (/^[/~]/.test(place) ? place : `${from}/${place}`)
  const led = ledByGit(rest)
  return clearedBySubcommand(name, after).map((place) => (led.length > 0 ? [...led, place].reduce(behind) : place))
}

/** The files that git does not keep, below the folder that it is in, or the worktree that it is told. With `--cached`, `rm` changes the index alone. Behind `--` each word is a name. */
function clearedBySubcommand(name: string, after: readonly string[]): readonly string[] {
  const end = [...after, '--'].indexOf('--')
  const files = nonOptions(after.filter((_, at) => at > end || !/^(?:-[A-Za-z]*e|--exclude)$/.test(after[at - 1] ?? '')))
  if (name === 'clean') return hasLetter(after, /n/, /^--dry/) ? [] : files.length === 0 ? ['.'] : files
  const options = after.slice(0, end)
  if (name === 'rm' && options.includes('--cached') && !options.some((word) => word.startsWith('--no-'))) return []
  return (name === 'worktree' && /^(?:remove|move)$/.test(files[0] ?? '')) || (name === 'rm' && isRecursive(after)) || name === 'mv' ? files : []
}

/** Whether a word is a folder as what is in it, and not as itself, to `rsync`: `a/`, `.`, `a/..`. */
const isItsContents = (word: string): boolean => /(?:^|\/)\.{0,2}$/.test(word) || word.includes('$')
/** The options of `rsync` whose value is the next word. */
const VALUED_BY_RSYNC = /^(?:-[A-Za-z0-9]*[efBTM@]|--(?:rsh|filter|(?:ex|in)clude(?:-from)?|files-from|(?:max|min)-(?:size|delete|alloc)|block-size|temp-dir|(?:compare|copy|link|backup|partial)-dest|(?:backup|partial)-dir|suffix|log-file(?:-format)?|out-format|password-file|(?:con)?timeout|port|bwlimit|modify-window|chmod|chown|usermap|groupmap|rsync-path|remote-option|info|debug|sockopts|address|protocol|iconv|checksum-(?:seed|choice)|compress-(?:choice|level)|skip-compress|stop-(?:at|after)|write-batch|read-batch|only-write-batch))$/
/** What `rsync` removes: the files in the place it writes to that it was not given, or the files that it has sent. A source that is given as itself clears the folder of its name in that place. */
function clearedByRsync(rest: readonly string[]): readonly string[] {
  const files = nonOptions(rest.filter((_, at) => !VALUED_BY_RSYNC.test(rest[at - 1] ?? '')))
  const sources = files.slice(0, -1)
  const place = files.at(-1) ?? ''
  const cleared = rest.some((word) => /^--del(?:ete\S*)?$/.test(word)) ? sources.map((source) => (isItsContents(source) ? place : `${place}/${basename(source.replace(/^[^/]*:/, ''))}`)) : []
  return [...new Set(cleared), ...(rest.some((word) => /^--remove-s/.test(word)) ? sources : [])]
}

/** The calls that remove, move or close what they are given, and a name written out in one: behind the call, or behind one that makes a path of a text, or in the path that the call belongs to. The `replace` of a path has one value, and that of a text has two. */
const CALLS = '(?:rmtree|remove_tree|remove_dir|remove_entry(?:_secure)?|rm_rf?|rm_r|rmSync|rmdirSync|rm|rmdir|removedirs|removeSync|mv|renames?|renameSync|move|os\\.replace|ch(?:mod|own)(?:_R|Sync)?)'
const PATH_OF = '(?:[\\w.]*(?:[pP]ath|expanduser|resolve|join)\\s*\\(\\s*)'
const IN_CODE = new RegExp(`\\b${CALLS}\\s*(?:\\(\\s*)?(?:(?!0?o?7[0-7]{2}\\b)0?o?[0-7]+\\s*,\\s*)?(?:\\w+\\s*=\\s*)?${PATH_OF}*(["'\`])(.*?)\\1(?!\\s*,\\s*0?o?7[0-7]{2}\\b)`, 'g')
const OF_A_PATH = new RegExp(`(?:[pP]ath|expanduser|resolve|join)\\s*\\(\\s*(["'\`])([^"'\`]*)\\1\\s*\\)[\\w.()]*\\.(?:${CALLS}\\s*\\(|replace\\s*\\((?:[^(),]|\\([^()]*\\))*\\))`, 'g')
const takenByCode: Taken = (rest) => rest.flatMap((word) => (/["'`]/.test(word) ? [...word.matchAll(IN_CODE), ...word.matchAll(OF_A_PATH)].map((found) => found[2] as string) : []))

/** What `rclone` removes: what is in the place it makes the same as another one, or what it moves or is told to remove. Its options may stand anywhere, with a value or without. */
function clearedByRclone(rest: readonly string[]): readonly string[] {
  const at = rest.findIndex((word) => /^(?:sync|bisync|purge|delete|move|moveto)$/.test(word))
  const files = at === -1 ? [] : nonOptions(rest.slice(at + 1))
  return rest[at] === 'sync' ? files.slice(1) : /^move/.test(rest[at] ?? '') ? files.slice(0, 1) : files
}

const REMOVERS = new Set(['rm', 'shred', 'trash', 'trash-put', 'rmtrash', 'unlink'])
/** What a tool takes away, by the words behind its name and by the name it is called by. */
type Taken = (rest: readonly string[], called: string) => readonly string[]
const TAKES: ReadonlyMap<string, Taken> = new Map<string, Taken>([
  ['rm', (rest) => (isRecursive(rest) ? nonOptions(rest) : [])],
  ...['trash', 'trash-put', 'rmtrash'].map((name): [string, Taken] => [name, nonOptions]),
  ['gio', (rest) => (rest[0] === 'trash' ? nonOptions(rest.slice(1)) : [])],
  ['mv', movedBy],
  ['ln', replacedByLink],
  ['chmod', closedBy],
  // The group of a folder is not its owner: the one who owns it may still do all in it.
  ['chown', (rest, called) => (isRecursive(rest) || !called.endsWith('chgrp') ? nonOptions(rest).slice(1) : [])],
  ['chflags', (rest) => nonOptions(rest).slice(1)],
  // An entry for the owner of the folder, or one for each file in it. One that lets another user in leaves the owner all.
  ['setfacl', (rest) => (isRecursive(rest) || rest.some((word) => /(?:^|[,=])u(?:ser)?::/.test(word)) ? nonOptions(rest) : [])],
  ['chattr', nonOptions],
  ['install', closedByInstall],
  ['git', clearedByGit],
  ['rsync', clearedByRsync],
  ['rclone', clearedByRclone],
  ...['rename', 'prename', 'perl-rename'].map((name): [string, Taken] => [name, nonOptions]),
  ['zip', (rest) => (hasLetter(rest, /m/, /^--move$/) ? nonOptions(rest) : [])],
  ...['7z', '7zz', '7za', '7zr'].map((name): [string, Taken] => [name, (rest) => (rest.some((word) => word.startsWith('-sdel')) ? nonOptions(rest) : [])]),
  ['tar', (rest) => (rest.some((word) => word.startsWith('--remove-f')) ? nonOptions(rest) : [])],
])

/** The names of the tools that take folders away, but for `find`, for the pattern by which bin/scrum asks node about a line. */
export const TAKERS: readonly string[] = [...TAKES.keys()].flatMap((name) => [name, ...(OTHER_NAMES[name] ?? [])])

/** A tool that takes files away by its name in the text of a shell, whose words are not told apart here. */
const IN_TEXT = new RegExp(`(?:^|[^\\w.-])(?:${[...TAKERS, ...REMOVERS].join('|')})(?![\\w-])`, 'i')
/** Whether a command removes each file that it is given, or runs a text or code that may. */
const runsTaker = (words: readonly string[]): boolean => {
  const name = words[0] ?? ''
  return REMOVERS.has(toolOf(name)) || (SHELLS.has(toolOf(name)) && words.some((word) => IN_TEXT.test(word))) || (isInterpreter(name) && words.some((word) => /\b(?:unlink|remove|rmtree|rename|move|replace|rm)/.test(word)))
}
/** Whether a `find` with these tests removes or closes a guarded file: itself, or by a command that it gives the file to (`{}`). */
const clearsByFind = (tests: readonly string[], guarded: readonly string[]): boolean =>
  reachesGuarded(tests, guarded, (command) => { const { rest } = unwrap(command); return runsTaker(rest) || foldersTaken(rest, guarded).some((place) => place.includes('{}')) })

/** The folders and the tests of a search, or null for another command. */
const searchOf = (words: readonly string[]): ReturnType<typeof asFind> => { const name = toolOf(words[0] ?? ''); return name === 'find' ? partsOfFind(words.slice(1)) : asFind(name, words.slice(1)) }

/**
 * The folders that a command takes away, as the words that name them, and those in which a search runs a program on a guarded file that `writes` to it. `guarded` are the paths of the guarded
 * files, by which a search that names other ones is told.
 */
export function foldersTaken(words: readonly string[], guarded: readonly string[], writes: Writes = WRITES_NOTHING): readonly string[] {
  const name = toolOf(words[0] ?? '')
  const rest = words.slice(1)
  if (isInterpreter(words[0] ?? '')) return takenByCode(rest, name)
  const search = searchOf(words)
  if (search === null) return TAKES.get(name)?.(rest, nameOf(words[0] ?? '')) ?? []
  return clearsByFind(search.tests, guarded) || changesByFind(search.tests, guarded, writes) ? search.roots : []
}

/**
 * The folders that a command takes away that `xargs` gives its words (`isGiven`). A `find` in front of it stands there with the folders it looks in: they count for the files that it finds in
 * them, so not where its tests leave the guarded ones out, and also for a command that removes one file at a time, or that `writes` to each. Another search counts as `find` does for such a
 * command alone.
 */
function takenFromInput(words: readonly string[], guarded: readonly string[], commands: readonly SimpleCommand[], writes: Writes): readonly string[] {
  const searches = commands.flatMap((one) => { const own = effective(one.words); const search = searchOf(own); return search === null ? [] : [{ ...search, isFind: toolOf(own[0] ?? '') === 'find', isFound: clearsByFind(['(', ...search.tests, ')', '-delete'], guarded) }] })
  const some = searches.filter(({ isFound }) => isFound).flatMap(({ roots }) => roots)
  const none = searches.filter(({ isFind, isFound }) => isFind && !isFound).flatMap(({ roots }) => roots)
  const taken = foldersTaken(words, guarded, writes).filter((folder) => some.includes(folder) || !none.includes(folder))
  // All of them are asked about at once first: a line may have many.
  const isAnyWritten = some.length > 0 && writesInPlaceOf(some, words, writes)
  return [...taken, ...some.filter((root) => (runsTaker(words) && words.includes(root)) || (isAnyWritten && writesInPlaceOf([root], words, writes)))]
}

/** Whether a command writes to the files that it is given, where one of these folders stands in its words for the files that were found in it: as a word, behind an option of it, or in the text of a shell. */
function writesInPlaceOf(roots: readonly string[], words: readonly string[], writes: Writes): boolean {
  checkTime()
  const all = new Set(roots)
  const inText = new RegExp(`(?<![\\w./~-])(?:${roots.map((root) => root.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')).join('|')})(?![\\w./~-])`, 'g')
  const given = words.map((word) => (all.has(word) ? '{}' : /[\s=]/.test(word) ? word.replace(inText, '{}') : word))
  return changesFound(given, writes)
}

export const TAKEN_REASON = "it removes, moves or closes a folder that holds the harness's own files or a key, or changes the files that a search finds in it: name the folders in it that are yours"

/**
 * Whether a command takes away a folder that is, or holds, one of the guarded paths. It is read from the folder that the command is in (null where that is not known), and `spelled` gives a word
 * as the path that it is. `given` are the commands of the line where the words come from the input of `xargs`, and `writes` tells what a command does to a file that a search hands it. A name with a pattern counts for each name that it may stand for.
 */
export function takesAway(words: readonly string[], guarded: readonly string[], from: string | null, spelled: (word: string) => string, given: readonly SimpleCommand[] | null, writes: Writes): boolean {
  const taken = given === null ? foldersTaken(words, guarded, writes) : takenFromInput(words, guarded, given, writes)
  const paths = taken.flatMap((word) => bracesExpanded(word)).map(spelled)
  // A value that the line does not show may be a folder that `..` leads out of again, or empty: then the word counts for the folder that it names without it, where that is below the home folder.
  const read = paths.flatMap((path) => [{ folder: path, isWrittenPart: false }, ...(path.includes('$') ? pathsWritten(path).map((folder) => ({ folder, isWrittenPart: true })) : [])])
  return read.some(({ folder, isWrittenPart }) => {
    checkTime()
    if (from === null && !folder.startsWith(sep)) return false
    const full = folder.startsWith(sep) ? folder : `${from}/${folder}`
    if (hasPattern(folder)) return readingsOf(sep, full).some((path) => patternReaches(path, guarded, []))
    return readingsOf(sep, full).flatMap(targetsOf).some((place) => !(isWrittenPart && isHomeOrAbove(place)) && (place === sep || guarded.some((one) => isInsideOnDisk(one, place))))
  })
}
