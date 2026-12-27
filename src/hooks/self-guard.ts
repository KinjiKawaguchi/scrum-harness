import { homedir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { AWK_MAY_OPEN_A_FILE, AWK_OPENS_A_FILE, awkNamesByInput, readsAwkCodeFromInput } from './awk-targets.ts'
import { codeGiven, writesInCode } from './code-paths.ts'
import { commandOfCall } from '../command-tools.ts'
import { configPath } from '../config.ts'
import type { Paths } from '../store.ts'
import type { KeyScope } from '../tickets/key-scope.ts'
import { KEY_REASON, keysReason, type KeyTools } from './key-guard.ts'
import { foldersWritten, pathsWritten, writtenPart } from './written-part.ts'
import { hasPattern, patternReaches } from './pattern-reach.ts'
import { bracesExpanded, MOST_WORDS } from './spelled-names.ts'
import { allCommands, canRenameTools, effective, executedByFind, isInterpreter, nonOptions, SHELLS, TEXT_TOOLS, unwrap, WRITES_ANY, WRITES_LAST } from './command-reach.ts'
import { includesOnDisk, isInsideOnDisk, isSameOnDisk, nameOf, onDisk } from './disk-names.ts'
import { gitPathsFrom, gitSubcommand } from './git-commands.ts'
import { mayLeadTo } from './name-chain.ts'
import { foldersMatching } from './pattern-folders.ts'
import { canonical, forgetRealPaths, targetsOf } from './real-paths.ts'
import { checkTime, inTime } from './judging-time.ts'
import { comesBack } from './loops-back.ts'
import { inEachReading, type PlacedCommand } from './folder-shorthands.ts'
import { temporaryFolder } from './home-values.ts'
import { foldersAbove, movesUnseen, withMovesShown } from './hidden-moves.ts'
import { runsInTurn } from './in-turn.ts'
import { fromSureFolder } from './sure-folder.ts'
import { foldersOfOptions, hasGroupBeforeDots, hasPatternBeforeDots, isLaterPattern, readingsOf, resolved, wordsExpanded } from './folder-paths.ts'
import { groupedCallReason, withoutGroupMarks } from './group-calls.ts'
import { agencySubcommand, isTextTool, mayCallBehindAName, RENAMED_REASON, RUNTIME_REASON, runsRuntime, setIn, signingReason } from './guarded-calls.ts'
import { asUnknownProgram, givenNames, linkedProgramNamed, redefinesTrustedTool, renamesGuardedProgram } from './renamed-programs.ts'
import { hasUntoldShellInput, withInputGiven } from './given-by-input.ts'
import { inOwnPaths } from './own-paths.ts'
import { inShownReading, shownByLine, type ShownCommand } from './shown-values.ts'
import { linkScan, makesAndRunsUnclear, REASON_MAKES_AND_RUNS, unclearLinkReason } from './link-unclear.ts'
import { setsCodeLoading } from './loading-variables.ts'
import { inEitherReading } from './shell-escapes.ts'
import { isSubstituted, type SimpleCommand } from './shell-words.ts'
import { withoutOwnSigns, wordsFilled } from './own-signs.ts'
import { isMerelyRead } from './code-reads.ts'
import { givesStoreToOtherProgram, isStoreWord, otherMeanings, UNKNOWN_READER_REASON, type IsStoreFile } from './store-readers.ts'
import { CODE_REASON, reasonForCode } from './code-reasons.ts'
import { codeOnInput, isCodeOnInputBeyondReading, isCodeWord, MOST_INTERPRETER_CODE } from './interpreter-code.ts'
import { writesByItsArguments } from './opens-otherwise.ts'
import { namedByOption } from './option-targets.ts'
import { namedForOutput } from './output-options.ts'
import { composeReason } from './compose-files.ts'
import { isPlainSettingsSource } from './compose-settings.ts'
import { foldersFromStarts } from './option-folders.ts'
import { EDITORS, toolOf } from './tool-names.ts'
import { writtenInFront } from './front-files.ts'
import { scriptWords } from './script-words.ts'
import { foldersUnpacked, type Unpacked } from './unpacks.ts'
import { hasUntoldTyping, TYPED_REASON } from './typed-lines.ts'
import { changesByFind, partsOfFind, WRITES_NOTHING, type Writes } from './found-changes.ts'
import { hasFolderInFront, TAKEN_REASON, takesAway } from './folders-taken.ts'
import { FILE_TOOLS, filesOf, foldersPrintedFrom, isUnreadPatch, READ_TOOLS } from './tool-paths.ts'
import { runsNoText, textsHandedOn } from './text-only.ts'
import { valuesReadBack } from './values-read-back.ts'

/**
 * What the `PreToolUse` guard refuses an agent of the team while the owner's messages are on: the commands and file writes that would make the owner's
 * words appear in another session. An agent that can call the runtime command (or its socket), sign with a key kept in a file, or write the harness's
 * configuration or its message store, can put text in front of another agent as the owner's. The guard is a deterrent and not a boundary: it reads a
 * command as a person would (what it starts with, and what it writes to), and a session that is set on it can reach the same files another way (a path
 * built in a variable, a glob). The boundary is that the harness checks the owner's device signature itself (src/talk/verify.ts) against a root key pinned in
 * the configuration, and checks it again at delivery, and, last, that agents run under another OS user than the node.
 *
 * A command is judged where it starts, never by the words in its text: a commit message or a comment that says "the agency can message agents" is ordinary
 * work. The path test is literal: the path as written, as `~/`, `$HOME/` or `$SCRUM_STATE_DIR/`, the store's own names after a `cd`, and, for a file tool or a
 * path that exists, the file it really is after symlinks.
 */

const PROJECT_REASON = "it writes a file of the worktree that runs code the next time a session starts there (the project's hooks, settings or MCP servers), which a ticket session leaves to a person"
const UNREAD_PATCH_REASON = 'it is a patch whose files the guard cannot read: give each file a line of its own (`*** Add File: `, `*** Update File: ` or `*** Delete File: `, and `*** Move to: ` for a move)'

/** A tool that can talk to a socket, or run code that can. */
const SOCKET_TOOLS = new Set(['nc', 'ncat', 'socat', 'curl', 'python', 'python3', 'node', 'ruby', 'perl', 'php'])
/** Tools whose output flag names the file they write, with the flags: `sort -o f`, `--output=f`, `-of`. */
const OUTPUT_FLAGS: ReadonlyMap<string, readonly string[]> = new Map([
  ['sort', ['-o', '--output']],
  ['git', ['-o', '--output']],
  ['git config', ['-f', '--file']],
  ['gpg', ['-o', '--output']],
  ['openssl', ['-out']],
  ['zip', []],
])
/** What an interpreter's code does to a file it writes. */
const WRITE_CALLS = /(?:writeFile|writeSync|appendFile|copyFile|rename|symlink|unlink|rmSync|\.write\(|write_text|write_bytes|shutil|\bopen\([\s\S]*?['"](?:[bt+]*[wax][bt+]*|[bt]*r[bt]*\+[bt]*|[bt]*\+[bt]*r[bt]*|>>?)(?::[^'"]*)?['"]|(?<![=\-])>>?\s*['"]?\$?[~/\w]|>>?\s*['"]?[~/])/

/** The names under the state directory that only the message store has, which are written relative to it after a `cd`. */
const STORE_NAMES = ['cache/shell-patterns', 'talk/messages', 'talk/inbox', 'talk/agent-messages', 'talk/agent-inbox', 'talk/definitions', 'talk/awaiting', 'talk/feed', 'talk/queued', 'talk/definition-version', 'cache/ticket-sessions.json', 'cache/node-proof', 'cache/kpi-figures']

/**
 * Whether a path is the configuration file, inside the message store or the mailboxes of the notices, or the ticket session records (whose members the org chart
 * is told), as a lexical path and as the file it really is.
 */
function isProtected(path: string, p: Paths): boolean {
  const stores = storeFolders(p)
  const inStore = isInsideOnDisk
  const isExact = (target: string): boolean => guardInputs(p).some((one) => isSameOnDisk(target, one) || isSameOnDisk(target, canonical(one)))
  return targetsOf(path).some((target) => isSameOnDisk(target, resolve(configPath(p.dir))) || isSameOnDisk(target, canonical(configPath(p.dir))) || isExact(target) || stores.some((store) => inStore(target, store) || inStore(target, canonical(store))))
}

/** The folders of the message store and the files kept beside it, in which what is there is guarded. */
const storeFolders = (p: Paths): readonly string[] => [join(p.dir, 'talk'), p.notices, p.ticketSessions]

/** The paths that a pattern in a written name must not be able to name: the configuration, the stores, and what the hook decides by, each as it is written and as the file it really is. */
function guardedTargets(p: Paths): readonly string[] {
  const targets = [configPath(p.dir), ...storeFolders(p), ...guardInputs(p)]
  return [...new Set([...targets, ...targets.map(canonical)])]
}

/**
 * What the hook decides by, which a session must not move, remove or link away: the file of patterns and the folder it is in, the state directory, and the folders above
 * it down from the home. Each is protected as itself (what is in a folder is not the folder), so that the node's own cache is still written.
 */
function guardInputs(p: Paths): readonly string[] {
  const home = homedir()
  const above: string[] = []
  for (let folder = dirname(p.dir); onDisk(folder).startsWith(`${onDisk(home)}${sep}`); folder = dirname(folder)) above.push(folder)
  return [p.shellPatterns, dirname(p.shellPatterns), p.dir, ...above]
}

/** The names that only the guard's own files have, whatever folder a variable stands for in front of them: the configuration, the settings the org's definition gave it (`talk/applied-settings.json`), what was found of who holds a delegation (`talk/held-delegations.json`), and the file of patterns. */
const PROTECTED_FILES = ['config.json', 'applied-settings.json', 'held-delegations.json', 'shell-patterns']

/** The files that make up the configuration a team runs with: the file, the settings the org's definition gave, and what was found of who holds a delegation in it. */
const CONFIGURATION_FILES = ['config.json', 'applied-settings.json', 'held-delegations.json']

/** Whether the parts of a path that are written out (what is not a variable or a substitution) name a protected file: `$dir/config.json`, `${base}/talk/inbox/x`. */
function namesProtected(path: string): boolean {
  const literals = path.split(/\$\{[^}]*\}|\$\([^)]*\)?|\$[A-Za-z_][A-Za-z0-9_]*|\$/)
  return literals.some((part) => STORE_NAMES.some((name) => includesOnDisk(part, name)) || part.split('/').some((segment) => isOneOnDisk(segment, PROTECTED_FILES)))
}

/** A word of a command as a path: `~`, `$HOME` and `$SCRUM_STATE_DIR` are what they stand for. A word with another variable in it is not read. */
function expanded(word: string, p: Paths, cwd: string | null = null, reassigned: ReadonlySet<string> = NONE): string {
  checkTime()
  const known = (name: string, value: string | null): ((text: string) => string) => (text) => (value === null || reassigned.has(name) ? text : text.replace(new RegExp(`\\$\\{?${name}\\}?`, 'g'), () => value))
  const home = reassigned.has('HOME') ? null : homedir()
  const steps = [
    (text: string): string => (home === null ? text : text.replace(/^~(?=\/|$)/, home)),
    known('HOME', home),
    known('SCRUM_STATE_DIR', p.dir),
    known('TMPDIR', temporaryFolder()),
    // Where a `cd` that the line does not show went is not known, so `$PWD` stands for nothing then.
    known('PWD', cwd === UNTRACED ? null : (cwd ?? process.cwd())),
  ]
  return steps.reduce((text, step) => step(text), word)
}

const NONE: ReadonlySet<string> = new Set()
/** What the working folder is after a `cd` whose target the line does not show: relative words and `$PWD` stand for nothing that can be told. */
const UNTRACED = '\u0000untraced'
/** The most folders a line may move among, and the most judgements (a part in a folder) made of one line: a line past either is refused, since it cannot be judged in the time a hook has. */
const MOST_JUDGEMENTS = 10_000
const MOST_FOLDERS = 64
/** The most where the texts that variables stand for are written out: a loop over many folders is one `cd` in the line, and one for each folder there. */
const MOST_SHOWN_FOLDERS = 256
const REASON_PATTERN_BEFORE_DOTS = 'it has a pattern, braces or a group in front of `..`, and where the disk goes up from cannot be told: write the folder out'
export const TOO_LONG = 'it has more words, folders or links than can be judged in the time a hook has (the guard ran out of it): split the line, or write the path out'
/** The words of the shell whose parts run again, or where they are called, not in the order the text has them: a loop, a function. zsh takes one right behind a `{` too, and a parenthesis behind one is read as `()`. In a word with more in it they are a text: a message, or the code of another program. */
const RUNS_OUT_OF_ORDER = /^\W*(?:for|foreach|while|until|select|repeat|function)\W*$/
/** The variables the hook can tell the value of, that a line may set again before the command that uses them. */
const KNOWN_VARIABLES = ['HOME', 'TMPDIR', 'PWD', 'SCRUM_STATE_DIR', 'CDPATH']

/** The known variables that the line sets again anywhere (`HOME=x cmd`, `export HOME=x`, `env HOME=x cmd`, `unset HOME`): what they stand for at a later command is not what the hook sees. */
function reassignedIn(commands: readonly SimpleCommand[]): ReadonlySet<string> {
  const found = new Set<string>()
  for (const command of commands) {
    command.words.forEach((word, index) => {
      const name = KNOWN_VARIABLES.find((one) => word.startsWith(`${one}=`) || word.startsWith(`${one}+=`) || (nameOf(command.words[0] ?? '') === 'unset' && index > 0 && word === one))
      if (name !== undefined) found.add(name)
    })
  }
  return found
}

/** Whether a word names the configuration or something in the message store. After a `cd` into somewhere, a relative word is that place's. A variable that the line sets may still hold what it did before (`HOME=x a; b ~/c`), so it is read with that too. */
function isProtectedWord(word: string, p: Paths, cwd: string | null = null, refusesUnknownTargets = false, reassigned: ReadonlySet<string> = NONE): boolean {
  if (reassigned.size > 0 && isProtectedWord(word, p, cwd)) return true
  const path = expanded(word.replace(/^of=/, ''), p, cwd, reassigned)
  if (path.includes('$')) return namesProtected(path) || refusesUnknownTargets || pathsWritten(path).some((one) => isProtectedPath(one, p, cwd))
  return isProtectedPath(path, p, cwd)
}

/** The same for a path that is written out. A `$` in it stands for itself. */
function isProtectedPath(path: string, p: Paths, cwd: string | null): boolean {
  if (hasPattern(path) && patternIsGuarded(path, p, cwd)) return true
  // What stands in front of a group is judged as a path of its own too, where the working folder is not known as well.
  const group = path.indexOf('()')
  if (group >= 0 && isProtectedPath(path.slice(0, group), p, cwd)) return true
  if (path.startsWith('/')) return isProtected(path, p) || namesStoreFile(path)
  if (cwd === UNTRACED) return !path.startsWith('-') && (namesStoreFile(path) || path.split('/').some((segment) => isOneOnDisk(segment, CONFIGURATION_FILES)) || mayLeadTo(path, [...storeFolders(p), ...STORE_NAMES.map((name) => join(p.dir, name)), configPath(p.dir)], 'reach'))
  if (cwd !== null && !path.startsWith('-') && readingsOf(cwd, path).some((reading) => isProtected(reading, p))) return true
  return namesStoreFile(path)
}

const storeFileIn = (p: Paths, cwd: string | null, reassigned: ReadonlySet<string>): IsStoreFile => (word) =>
  [reassigned, NONE].some((set) => isStoreWord(expanded(word, p, cwd, set), cwd === UNTRACED ? null : cwd, { files: [resolve(configPath(p.dir)), p.shellPatterns], folders: storeFolders(p), isNamed: (path) => namesStoreFile(path) || (cwd === UNTRACED && path.split('/').some((segment) => isOneOnDisk(segment, CONFIGURATION_FILES))), isNamedInParts: namesProtected }))

/**
 * The words that a word stands for when it has a brace that is not closed in it (the reader cuts a word at a group in parentheses, so that what the braces held after it is not in the word):
 * what stands in front of the brace, with each of the parts that the brace holds, split at its commas, in place of it.
 */
function openBraceWords(word: string): readonly string[] {
  let depth = 0
  let opening = -1
  for (let index = 0; index < word.length; index += 1) {
    if (word[index] === '{') {
      if (depth === 0) opening = index
      depth += 1
    } else if (word[index] === '}' && depth > 0) depth -= 1
  }
  if (depth === 0) return [word]
  return word.slice(opening + 1).split(',').map((part) => `${word.slice(0, opening)}${part}`)
}

/** Whether a name with a pattern in it (a wildcard, a class, braces, a group in parentheses that the reader writes as `()`) may be a guarded file: it is judged where the working folder is known, as the path it makes. */
function patternIsGuarded(path: string, p: Paths, cwd: string | null): boolean {
  if (path.startsWith('-')) return false
  const folder = cwd === UNTRACED ? null : cwd
  // The braces come first, as in the shell: each word they make is a path of its own, absolute or not. The folders written out in front of the first pattern are the ones they really are.
  const absolute = (word: string): readonly string[] => {
    if (!word.startsWith('/') && folder === null) return []
    return readingsOf(folder ?? '/', word).flatMap((reading) => {
      const parts = reading.split('/')
      const first = parts.findIndex((part) => hasPattern(part))
      if (first === -1) return [reading, canonical(reading)]
      return [reading, join(canonical(parts.slice(0, first).join('/') || '/'), ...parts.slice(first))]
    })
  }
  const words = bracesExpanded(path).flatMap(openBraceWords)
  return words.length >= MOST_WORDS || words.flatMap(absolute).some((one) => patternReaches(one, guardedTargets(p), storeFolders(p).flatMap((store) => [store, canonical(store)])))
}

/** Whether a path names the guard's own files by the names they have in any folder: the store's names and the file of patterns. */
const namesStoreFile = (path: string): boolean => STORE_NAMES.some((name) => includesOnDisk(path, name)) || path.split('/').some((segment) => isSameOnDisk(segment, 'shell-patterns'))

/** Whether a name is one of the names, as the disk compares them. */
const isOneOnDisk = (name: string, names: readonly string[]): boolean => names.some((one) => isSameOnDisk(name, one))

/** Where a `cd` (or `pushd`) goes, when it is a place a path can be told from: an absolute path, or one under the directory an earlier `cd` went to. */
/** The words that run a file, a function or a string in this shell, which can move the working folder where the line does not say: `source`, `.`, `eval`, `builtin`, `command`, `trap`, `exec` and `function`. */
const FOLDER_MOVERS = new Set(['source', '.', 'eval', 'builtin', 'command', 'trap', 'exec', 'function', 'coproc'])
const movesFolderUntraceably = (command: SimpleCommand): boolean => FOLDER_MOVERS.has(nameOf(effective(command.words)[0] ?? ''))

/**
 * The variables that make a shell run a file or a command line of its own accord, or that name the command another program runs (its pager, its editor, its
 * ssh program, its diff program, a program a pager reads through), which a line that sets one is refused for: they are not used in ordinary work.
 */
const PLANTED_VARIABLES = ['BASH_ENV', 'ENV', 'PROMPT_COMMAND', 'PAGER', 'MANPAGER', 'GIT_PAGER', 'EDITOR', 'VISUAL', 'GIT_EDITOR', 'GIT_SSH_COMMAND', 'GIT_SSH', 'GIT_EXTERNAL_DIFF', 'GIT_PROXY_COMMAND', 'GIT_ASKPASS', 'SSH_ASKPASS', 'GIT_SEQUENCE_EDITOR', 'LESSOPEN', 'LESSCLOSE', 'SUDO_ASKPASS', 'BROWSER', 'GIT_BROWSER', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG', 'LD_PRELOAD', 'LD_AUDIT', 'LD_LIBRARY_PATH']

/** The variables that hand git a configuration file or a folder to run programs from; a line that sets one is refused unless it is set to the empty device, which is how a line leaves git's configuration out. */
const PLANTED_FILE_VARIABLES = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_EXEC_PATH', 'GIT_TEMPLATE_DIR']

/** The variables that carry the settings of `GIT_CONFIG_COUNT`, one pair for each number. */
const PLANTED_NUMBERED_VARIABLES = /^GIT_CONFIG_(KEY|VALUE)_\d+\+?=/

/** The variables of the dynamic loader of macOS, which name libraries to load into any program (`DYLD_INSERT_LIBRARIES`, `DYLD_LIBRARY_PATH`, and the others of the family). */
const LOADER_VARIABLES = /^DYLD_[A-Z_]+\+?=/

/** Whether a word sets `LESS` to options that make the pager run a command (`+!command`, `+|command`). */
const setsPagerCommand = (word: string): boolean => /^LESS\+?=.*[!|]/.test(word)

/** Whether a word sets one of the variables that plant a configuration file or a folder of programs. */
const plantsFile = (word: string): boolean => PLANTED_FILE_VARIABLES.some((variable) => word.startsWith(`${variable}+=`) || (word.startsWith(`${variable}=`) && word !== `${variable}=/dev/null`))

/** The programs whose subcommand is the runtime's or a signing call: handed an argument by `xargs` from its input, with none written, the subcommand cannot be told. */
const SUBCOMMAND_PROGRAMS = new Set(['scrum', 'scrum.sh', 'cli.ts', 'agency'])

/** Whether `xargs` runs a program with the subcommands that are refused and writes none, so that the words come from its input. */
function takesSubcommandFromInput(all: readonly string[]): boolean {
  const { rest, wrappers } = unwrap(all)
  return wrappers.has('xargs') && SUBCOMMAND_PROGRAMS.has(nameOf(rest[0] ?? '')) && nonOptions(rest.slice(1)).length === 0
}

/** Whether a command changes what a name runs or how a command line is read, which ordinary work does not do: `hash -p`, `enable -f`, `shopt -s expand_aliases`, or a variable that makes a shell run something. */
export function retargetsCommands(all: readonly string[]): boolean {
  const words = effective(all)
  const name = nameOf(words[0] ?? '')
  const rest = words.slice(1)
  if (name === 'hash') return rest.some((word) => /^-[A-Za-z]*p/.test(word))
  if (name === 'enable') return rest.some((word) => /^-[A-Za-z]*f/.test(word))
  if (name === 'shopt') return rest.includes('expand_aliases') && rest.some((word) => /^-[A-Za-z]*s/.test(word))
  return all.some((word) => PLANTED_VARIABLES.some((variable) => word.startsWith(`${variable}=`) || word.startsWith(`${variable}+=`)) || plantsFile(word) || PLANTED_NUMBERED_VARIABLES.test(word) || LOADER_VARIABLES.test(word) || setsCodeLoading(word) || setsPagerCommand(word))
}

/** Whether a `cd`, `pushd` or `popd` goes where the line does not say: back (`cd -`, `popd`), to a place of the stack (`pushd +1`), or by a search path the line sets. */
/** The names of the commands that change the working folder of the shell. */
const MOVERS = new Set(['cd', 'pushd', 'popd'])

function movesUntraceably(words: readonly string[], reassigned: ReadonlySet<string>): boolean {
  const name = nameOf(words[0] ?? '')
  const rest = words.slice(1)
  if (name === 'popd') return true
  // In zsh `cd old new` puts `new` in the place of `old` in the folder's path.
  if (name === 'cd') return rest.includes('-') || reassigned.has('CDPATH') || nonOptions(rest).length > 1
  if (name === 'pushd') return rest.length === 0 || rest.some((word) => /^[+-]\d+$/.test(word)) || nonOptions(rest).length > 1
  return false
}

/** The words of the shell itself that stand in front of a command and leave it in this shell: the others (a program, a wrapper) run it in a process of their own. */
const SHELL_OWN_WORDS = new Set(['command', 'builtin', 'time', '!', 'noglob', 'nocorrect', 'if', 'then', 'else', 'elif', 'do', 'while', 'until', '{'])

/**
 * Where the working folder is after a command: moved by `cd`, `pushd` and `popd` as the shell takes them (written by themselves, behind the shell's own words as written, with
 * the words of the line that was cut off in front of them given as `raw`). Any other spelling of them, a path to them, or one behind a program leaves the folder unknown, since
 * the shell stays where it is and the guard cannot tell which of the two it believes.
 */
function movedTo(raw: readonly string[], words: readonly string[], p: Paths, cwd: string | null, reassigned: ReadonlySet<string> = NONE): string | null {
  const name = basename(words[0] ?? '')
  if (!MOVERS.has(nameOf(words[0] ?? ''))) return cwd
  const inFront = raw.slice(0, raw.length - words.length)
  if (words[0] !== name || !MOVERS.has(name) || !inFront.every((word) => SHELL_OWN_WORDS.has(word) || /^[A-Za-z_]\w*\+?=/.test(word))) return UNTRACED
  if (movesUntraceably(words, reassigned)) return UNTRACED
  const target = nonOptions(words.slice(1))[0]
  if (target === undefined) return name === 'cd' ? homedir() : cwd
  const path = expanded(target, p, cwd)
  if (path.includes('$') || hasPattern(path)) return UNTRACED
  if (path.startsWith('/')) return resolve(path)
  return cwd === null || cwd === UNTRACED ? cwd : resolve(cwd, path)
}

/** The folders a pattern names, read from a folder as the disk is before the line runs: `null` where it cannot be told. Each is a folder the `cd` may lead to; the folder after a `cd` to a pattern is not known, since an earlier part of the line may change what the pattern matches. */
function patternFolders(path: string, cwd: string | null): readonly string[] | null {
  if (!path.startsWith('/') && (cwd === null || cwd === UNTRACED)) return null
  return foldersMatching(path.startsWith('/') ? '/' : (cwd as string), path)
}

/** Every folder a command may lead to from one, and for a word with a value that the line does not show the folder on the way to a guarded one that it names without it: given two words, the bash of macOS goes to the first of them, and zsh puts the second in the place of the first in the folder's path. */
function ledTo(raw: readonly string[], words: readonly string[], p: Paths, folder: string | null, reassigned: ReadonlySet<string>, guarded: readonly string[]): readonly string[] {
  const targets = MOVERS.has(nameOf(words[0] ?? '')) ? nonOptions(words.slice(1)) : []
  const [first, second] = targets
  const found = [movedTo(raw, words, p, folder, reassigned)]
  if (first !== undefined && second !== undefined) {
    const alone = [words[0] as string, first]
    found.push(movedTo([...raw.slice(0, raw.length - words.length), ...alone], alone, p, folder, reassigned))
    if (folder !== null && folder !== UNTRACED) found.push(resolve(folder.replace(first, () => second)))
  }
  // A pattern may stand for more than one folder: each is one the command may lead to.
  const pattern = first === undefined ? null : expanded(first, p, folder)
  if (pattern !== null && !pattern.includes('$') && hasPattern(pattern)) found.push(...(patternFolders(pattern, folder) ?? []))
  // With `-P`, `set -P` or zsh's chase_links, and in bash where the path as text is not there, the shell goes where the disk takes `..` to lead.
  const path = first === undefined ? null : expanded(first, p, folder)
  if (path !== null && !path.includes('$') && (path.startsWith('/') || (folder !== null && folder !== UNTRACED))) found.push(resolved(folder ?? '/', path))
  if (path?.includes('$') === true) found.push(...foldersWritten(path, folder, guarded, (one) => patternFolders(one, folder) ?? []))
  return found.filter((one): one is string => one !== null)
}

/**
 * The words of a command that can be names of programs: without the paths that follow the `--` of a git line that only shows what is in the repository, since those are
 * names of files, whatever they look like. The checks of files and of keys are made on all the words.
 */
function programWords(words: readonly string[], isGitItself: boolean): readonly string[] {
  if (!isGitItself || basename(words[0] ?? '') !== 'git') return words
  const from = gitPathsFrom(words.slice(1))
  return from === null ? words : words.slice(0, from + 1)
}

/**
 * Whether `git` is git in the whole line: each of its commands is git with a subcommand, a `cd` or a tool that only shows text. Anything else (a function, an alias, a
 * variable such as `PATH`, a program that runs what it reads) can make the name stand for another program, or run the paths that git prints. So can an expansion or a
 * parenthesis in any word (zsh sets a function in `${...=...}` and runs code in the qualifier of a pattern) and `printf`, which sets a variable.
 */
function runsGitItself(source: string, commands: readonly SimpleCommand[]): boolean {
  return !/[$`(]/.test(source) && commands.every(({ words }) => {
    const own = ['env', 'command'].includes(words[0] ?? '') ? words.slice(1) : words
    if (own.length === 0) return true
    if (own[0] === 'git' || own[0] === '/usr/bin/git') return own.length > 1
    return own.length > 1 ? own[0] === 'cd' || (own[0] !== 'printf' && TEXT_TOOLS.has(own[0] as string)) : ['cat', 'head', 'tail', 'wc', 'sort', 'ls', 'true', 'pwd'].includes(own[0] as string)
  })
}

/** What a write is judged against: whether a word of a command names it, and the spellings by which an interpreter's code would. */
type Target = { readonly isWord: (word: string) => boolean; readonly isRedirect?: (word: string) => boolean; readonly spellings: readonly string[]; readonly codePatterns?: readonly RegExp[]; readonly refusesUnlessRead?: boolean; readonly isOfUnknownFiles?: boolean }

/**
 * The names of the files only the harness has (`config.json` as a whole name, so not `tsconfig.json`; the settings the org's definition gave it; what was found of who holds a
 * delegation): code an interpreter is given that names one of them is refused unless all it does is read.
 */
const PROTECTED_NAMES = /(?<![\w.-])config\.json|applied-settings\.json|held-delegations\.json/
const CODE_PATTERNS: readonly RegExp[] = [PROTECTED_NAMES]


/** The options of an interpreter that carry code in the command's own words, and the file a script is run from. */
const CODE_OPTION = /^-[A-Za-z]*[ceEpr]$|^--(?:eval|command|print)$/
const SCRIPT_FILE = /\.(?:py|js|mjs|cjs|ts|rb|pl|php|sh)$/

/** Whether an interpreter is given its code on its input (a here-document, a here-string, a pipe, a file redirected into it, `-` or `/dev/stdin`), which the words of the command do not hold. */
const readsCodeFromInput = (words: readonly string[]): boolean => {
  if (!isInterpreter(nameOf(words[0] ?? ''))) return false
  const rest = words.slice(1)
  // The option that carries code is the last word: the code is what a program in front of it gives (`xargs python3 -c`).
  if (rest.includes('-') || rest.includes('/dev/stdin') || CODE_OPTION.test(rest.at(-1) ?? '')) return true
  return !rest.some((word) => CODE_OPTION.test(word) || SCRIPT_FILE.test(word) || word === '-m' || word.includes(' '))
}

/** Whether any of the code in an interpreter's words does more than read, or is too long to judge. */
const hasCodeBeyondReading = (words: readonly string[]): boolean => words.slice(1).filter(isCodeWord).some((word) => word.length > MOST_INTERPRETER_CODE || !isMerelyRead(word, words.slice(0, 1)))

/** Whether an interpreter is given code in its words that does more than read. */
const namesFileInCode = (words: readonly string[]): boolean => isInterpreter(nameOf(words[0] ?? '')) && hasCodeBeyondReading(words)

/** The spellings by which code names the harness's store: the names under the state directory, its configuration, its `talk` folder, and the variable that holds the folder. */
const storeSpellings = (p: Paths): readonly string[] => [...STORE_NAMES, configPath(p.dir), join(p.dir, 'talk'), '$SCRUM_STATE_DIR']

/** What is said when a shell is given commands on its input that the line does not show, in a line that names a file of the guard. */
const SHELL_INPUT_REASON = "a shell is given its commands on its input, which the line does not show, in a line that names a file of the guard (the harness's own files or a key): write the commands in the line, or put them in a script file"

/** Whether a line names a file of the guard: the harness's configuration or store, or a key folder. */
const namesGuardedFile = (source: string, p: Paths, scope: GuardScope): boolean =>
  PROTECTED_NAMES.test(onDisk(source)) || storeSpellings(p).some((spelling) => includesOnDisk(source, spelling)) || (scope.keys?.dirs ?? []).some((dir) => [dir, canonical(dir)].some((one) => includesOnDisk(source, one)))

/** Whether a command writes the configuration or the message store. */
const writesStore = (command: SimpleCommand, words: readonly string[], p: Paths, cwd: string | null, refusesUnknownTargets: boolean, reassigned: ReadonlySet<string>, filled: ReadonlySet<string> = NONE): boolean =>
  writesTo(command, words, { isWord: (word) => isProtectedWord(refusesUnknownTargets ? withoutOwnSigns(word, words[0] ?? '', filled) : word, p, cwd, refusesUnknownTargets, reassigned), ...(nameOf(words[0] ?? '') === 'sed' ? {} : { isRedirect: (word: string) => isProtectedWord(refusesUnknownTargets && toolOf(words[0] ?? '') !== 'sed' ? withoutOwnSigns(word, words[0] ?? '', filled) : word, p, cwd, refusesUnknownTargets, reassigned) }), spellings: storeSpellings(p), codePatterns: CODE_PATTERNS, refusesUnlessRead: true, isOfUnknownFiles: refusesUnknownTargets })

/** Whether a tool that takes the names of its files from an archive or a patch writes in a guarded folder: in the folder itself, or in one above it where the tool makes the folders below. */
function unpacksIntoStore(unpacked: readonly Unpacked[], p: Paths, cwd: string | null, reassigned: ReadonlySet<string>): boolean {
  if (unpacked.length === 0) return false
  if (reassigned.size > 0 && unpacksIntoStore(unpacked, p, cwd, NONE)) return true
  const guarded = guardedTargets(p)
  return unpacked.some(({ place, isBelowToo }) => {
    if (isProtectedWord(place, p, cwd, false, reassigned)) return true
    const path = expanded(place, p, cwd, reassigned)
    if (isBelowToo && foldersWritten(path, cwd, guarded).some((folder) => guarded.some((one) => isInsideOnDisk(one, folder)))) return true
    if (!isBelowToo || (!path.startsWith('/') && (cwd === null || cwd === UNTRACED))) return false
    return readingsOf(cwd === null || cwd === UNTRACED ? '/' : cwd, path).flatMap(targetsOf).some((folder) => guarded.some((one) => folder === sep || isInsideOnDisk(one, folder)))
  })
}

/** What a ticket session's worktree has that runs code at its next start (`projectHookFilesOf`), and the worktree: a relative word is the worktree's until a `cd`. */
export type ProjectFiles = { readonly root: string; readonly files: readonly string[] }

function projectTarget(project: ProjectFiles, p: Paths, cwd: string | null): Target {
  const isInside = (target: string): boolean => project.files.some((file) => [file, canonical(file)].some((one) => isInsideOnDisk(target, one)))
  const isWord = (word: string): boolean => {
    const path = expanded(word.replace(/^of=/, ''), p)
    if (path.includes('$') || path.startsWith('-')) return false
    return readingsOf(cwd ?? project.root, path).some((reading) => isInside(reading) || isInside(canonical(reading)))
  }
  return { isWord, spellings: project.files }
}

/** Whether a word is the option of `tar` that extracts: `-x…`, `--extract`, or the old form `xzf` with no dash. */
const extracts = (rest: readonly string[]): boolean => rest.some((word, index) => word === '--extract' || /^-[a-zA-Z]*x/.test(word) || (index === 0 && /^[a-zA-Z]*x[a-zA-Z]*$/.test(word)))

/** Where `tar -x` or `unzip` may put what it unpacks: the folder its `-C`, `--directory` or `-d` names, else where it runs. */
function unpackedInto(rest: readonly string[], cwd: string | null, root: string): readonly string[] {
  const at = rest.findIndex((word) => word === '-C' || word === '-d' || word.startsWith('--directory='))
  const word = at === -1 ? undefined : rest[at]?.startsWith('--directory=') ? rest[at]?.slice('--directory='.length) : rest[at + 1]
  return readingsOf(cwd ?? root, word ?? '.')
}

/**
 * Commands that put files in the worktree without naming where: `git checkout` and `git restore` of a protected path (a word names it), `git apply`, `git am`
 * and `git stash pop` or `apply` (what they write is in a patch or a stash that the line does not show), and `tar -x` or `unzip` into the worktree.
 */
function writesProjectByTool(words: readonly string[], project: ProjectFiles, target: Target, cwd: string | null): boolean {
  const name = toolOf(words[0] ?? '')
  const rest = words.slice(1)
  if (name === 'git') {
    const sub = gitSubcommand(rest)
    if (sub === null) return false
    if (['checkout', 'restore', 'switch'].includes(sub.name)) return sub.after.some(target.isWord)
    return sub.name === 'apply' || sub.name === 'am' || (sub.name === 'stash' && ['pop', 'apply'].includes(sub.after[0] ?? ''))
  }
  if (name !== 'unzip' && !(name === 'tar' && extracts(rest))) return false
  return unpackedInto(rest, cwd, project.root).some((into) => isInsideOnDisk(into, resolve(project.root)))
}

/** Whether a command writes the worktree's project files, directly or by a tool that unpacks or restores files. */
const writesProject = (command: SimpleCommand, words: readonly string[], project: ProjectFiles, p: Paths, cwd: string | null): boolean => {
  const target = projectTarget(project, p, cwd)
  return writesTo(command, words, target) || writesProjectByTool(words, project, target, cwd)
}

/** Whether a command writes what a command or file tool would: a redirect whose target is one, a command that changes a file it is given, an interpreter with a write call. */
function writesTo(command: SimpleCommand, words: readonly string[], target: Target): boolean {
  const protectedWord = target.isWord
  if (command.redirects.some(target.isRedirect ?? protectedWord)) return true
  // Where a variable can be any file, only an option that says that it writes is judged.
  if ([...namedForOutput(words, command.words), ...namedByOption(words)].some(({ place, isPlain }) => (isPlain || target.isOfUnknownFiles !== true) && protectedWord(place))) return true
  // A file that the code of an editor or another program names is one that it may write, as one among its words is. Where a variable can be any file, code is left to the paths that it writes out.
  if (target.isOfUnknownFiles !== true && writesInCode(words, command.heredocs ?? [], protectedWord, target.spellings)) return true
  // What a program in front writes by an option of its own (`time -o file`) is written as by a redirection.
  if (writtenInFront(command.words).some(protectedWord)) return true
  const name = toolOf(words[0] ?? '')
  const rest = words.slice(1)
  if (name === 'script') return scriptWords(rest).written.some(protectedWord)
  const files = nonOptions(rest)
  if (WRITES_ANY.has(name) || EDITORS.has(name)) return rest.some((word) => protectedWord(word))
  if (WRITES_LAST.has(name)) return protectedWord(files.at(-1) ?? '')
  if (name === 'find') {
    // `find <store> -delete`, and `find <store> -exec rm {} \\;`: what it is run on is the store, and `{}` is each file it finds.
    const { roots, tests } = partsOfFind(rest)
    if (!roots.some(protectedWord)) return false
    const run = executedByFind(words).map((one) => toolOf(one.words[0] ?? ''))
    if (rest.includes('-delete') || run.some((one) => WRITES_ANY.has(one) || WRITES_LAST.has(one) || EDITORS.has(one))) return true
    return changesByFind(tests, [...target.spellings, ...CONFIGURATION_FILES], writesFound)
  }
  if (name === 'dd') return rest.some((word) => word.startsWith('of=') && protectedWord(word))
  if (OUTPUT_FLAGS.has(name)) return writesByOutputFlag(name, rest, protectedWord)
  const isInPlace = rest.some((word) => /^-[a-zA-Z]*i/.test(word) || word === '--in-place') && rest.some((word) => protectedWord(word))
  if (name === 'sed') return isInPlace
  if (name === 'perl' && isInPlace) return true
  if (name === 'curl' || name === 'wget') return rest.some((word) => protectedWord(word)) && rest.some((word) => /^(-[a-zA-Z]*[oO]|--output)/.test(word))
  const isNamed = (word: string): boolean => protectedWord(word) || target.spellings.some((spelling) => word.includes(spelling)) || (target.codePatterns ?? []).some((pattern) => pattern.test(word))
  // The code of awk opens files by its own redirections and pipes, and gawk can change a file in place.
  // A word of its code is looked at for the names a file has, not for a variable of its own (`$1`), which is a field.
  // A file can also be handed to its code as a variable (`-v name=file`, `name=file` among the operands, or in front of the command).
  const isNamedByAwk = (word: string): boolean => (isCodeWord(word) ? target.spellings.some((spelling) => includesOnDisk(word, spelling)) || (target.codePatterns ?? []).some((pattern) => pattern.test(onDisk(word))) : protectedWord(word) || protectedWord(word.replace(/^(?:-v)?[A-Za-z_]\w*=/, '')))
  if (name === 'awk') return command.words.some(isNamedByAwk) && (rest.includes('inplace') || rest.filter(isCodeWord).some((word) => (target.isOfUnknownFiles === true ? AWK_OPENS_A_FILE : AWK_MAY_OPEN_A_FILE).test(word)))
  if (isInterpreter(name)) {
    const code = rest.filter(isCodeWord)
    if (code.some((word) => word.length > MOST_INTERPRETER_CODE)) return true
    const isNamed = (word: string): boolean => protectedWord(word) || target.spellings.some((spelling) => includesOnDisk(word, spelling)) || (target.codePatterns ?? []).some((pattern) => pattern.test(onDisk(word)))
    if (writesByItsArguments(words, isNamed)) return true
    // A guarded file may be named by a word of the command (an argument, a variable set in front of it) and not by the code: the code is then judged as well.
    if (target.refusesUnlessRead === true) return command.words.some(isNamed) && hasCodeBeyondReading(words)
    return code.some((word) => isNamed(word) && WRITE_CALLS.test(word))
  }
  return false
}

/** Whether a command writes to a file that a search hands it. */
const writesFound: Writes = (command, words, isFile) => writesTo(command, words, { isWord: isFile, spellings: ['{}'], refusesUnlessRead: true })

/** Whether a tool is given a protected file as what it writes: by its output flag (the next word, `--output=f`, or `-of`), or, for `zip`, as the archive. */
function writesByOutputFlag(name: string, rest: readonly string[], isProtectedWord: (word: string) => boolean): boolean {
  if (name === 'zip') return isProtectedWord(nonOptions(rest)[0] ?? '')
  const flags = [...(OUTPUT_FLAGS.get(name) ?? []), ...(name === 'git' && gitSubcommand(rest)?.name === 'config' ? (OUTPUT_FLAGS.get('git config') ?? []) : [])]
  return rest.some((word, index) =>
    flags.some((flag) => (word === flag && isProtectedWord(rest[index + 1] ?? '')) || (flag.startsWith('--') && word.startsWith(`${flag}=`) && isProtectedWord(word.slice(flag.length + 1))) || (!flag.startsWith('--') && flag.length === 2 && word.startsWith(flag) && word.length > 2 && isProtectedWord(word.slice(2)))),
  )
}

/** What a session is kept from: the harness's own store while the owner's messages are on (`isStoreGuarded`), and the Workers' keys (`keys`, for a ticket session). */
export type GuardScope = {
  readonly isStoreGuarded: boolean
  readonly keys: KeyScope | null
  /** Whether the runtime's command and socket are refused: with the store while the owner's messages are on, and whenever the runtime offers an op that changes the team's work. It is `isStoreGuarded` when not given. */
  readonly isRuntimeGuarded?: boolean
  /** Whether a write whose target a variable or a substitution decides is refused, since it can be any file: while the owner's messages are on */
  readonly refusesUnknownTargets?: boolean
  /** Whether only the paths a line reaches are judged, and not what its names run */
  readonly isPathsOnly?: boolean
  /** The files of a ticket session's worktree that it may not write */
  readonly project?: ProjectFiles
}


function bashReason(source: string, commands: readonly (PlacedCommand & ShownCommand)[], p: Paths, scope: GuardScope, startCwd: string | null, isBack: boolean): string | null {
  const judgesNames = scope.isPathsOnly !== true
  const isRuntimeGuarded = judgesNames && (scope.isRuntimeGuarded ?? scope.isStoreGuarded)
  const reassigned = reassignedIn(commands)
  const isGitItself = runsGitItself(source, commands)
  const filled = wordsFilled(commands)
  // A word that can move the working folder where the reading does not follow (a file run in this shell, a function, an `eval`) leaves it unknown for the whole line.
  // A function is one that the reader of the commands meets, also in a string that a shell is given to run: a call such as `print()` in a quoted argument, a here-document or a comment is text.
  const isUnseen = movesUnseen(commands)
  const isFolderUnknown = commands.some((command) => (movesFolderUntraceably(command) && !isPlainSettingsSource(commands, command, startCwd)) || command.definesFunction === true)
  const folders = new Map<string, string | null>([['', isFolderUnknown ? UNTRACED : startCwd]])
  const folderIn = (scope: readonly string[]): string | null => {
    for (let depth = scope.length; depth >= 0; depth -= 1) {
      const known = folders.get(scope.slice(0, depth).join('/'))
      if (known !== undefined) return known
    }
    return startCwd
  }
  // Every folder the shell may be in: a `cd` may not take place (it is behind `&&` or `||`, in a branch that is not taken, in the background or in a pipeline, or the folder is not
  // there), so a command is judged in the folders before it as well as in the one it moved to. A line that moves among more folders than the guard can follow, or that takes more
  // time to judge than a hook has, is refused.
  const possible = new Map<string, readonly string[]>([['', startCwd === null ? [] : [startCwd]]])
  // A loop may go from one of its folders to the next: of the many ways there are, the ones on the way to a guarded folder, or in it, are followed.
  const guardedFolders = [...(scope.keys?.dirs ?? []), p.dir]
  let everyGuarded: readonly string[] | null = null
  const allGuarded = (): readonly string[] => (everyGuarded ??= [...guardedTargets(p), ...[...(scope.keys?.dirs ?? []), ...(scope.project?.files ?? [])].flatMap((one) => [one, canonical(one)])])
  const isOnTheWay = (folder: string): boolean => guardedFolders.some((one) => isInsideOnDisk(one, folder) || isInsideOnDisk(folder, one))
  const isOther = (command: ShownCommand): boolean => (command.reading ?? 0) > 0
  const ledOnFrom = (folders: readonly string[], command: ShownCommand, words: readonly string[]): readonly string[] =>
    isOther(command) && MOVERS.has(nameOf(words[0] ?? '')) ? folders.flatMap((folder) => ledTo(command.words, words, p, folder, reassigned, guardedFolders)).filter(isOnTheWay) : []
  const possibleIn = (scope: readonly string[]): readonly string[] => {
    for (let depth = scope.length; depth >= 0; depth -= 1) {
      const known = possible.get(scope.slice(0, depth).join('/'))
      if (known !== undefined) return known
    }
    return startCwd === null ? [] : [startCwd]
  }
  // A loop, a function, a trap or an `eval` runs parts in another order or place than the text has: each part is then judged in every folder any part leads to.
  const isOutOfOrder = isFolderUnknown || commands.some(({ words }) => words.some((word) => RUNS_OUT_OF_ORDER.test(word)))
  // A part that runs again goes on from where it came to. A step up leads through the folders above the one it starts in before it comes to one above a guarded folder, so both are followed
  // until there are no more.
  const repeated = (all: readonly string[]): readonly string[] => {
    const movers = commands.filter((command) => MOVERS.has(nameOf(effective(command.words)[0] ?? '')))
    const onTheWay = new Set(['/', ...guardedFolders, ...foldersAbove([...guardedFolders, ...all])].map(onDisk))
    let known = all
    for (let fresh = all; fresh.length > 0;) {
      const next = movers.flatMap((command) => fresh.flatMap((folder) => {
        checkTime()
        return ledTo(command.words, effective(command.words), p, folder, reassigned, guardedFolders)
      }))
      fresh = [...new Set(next)].filter((folder) => !known.includes(folder) && onTheWay.has(onDisk(folder)))
      known = [...known, ...fresh]
    }
    return known
  }
  const mostFolders = judgesNames ? MOST_FOLDERS : MOST_SHOWN_FOLDERS
  if (isOutOfOrder) {
    let all: readonly string[] = startCwd === null ? [] : [startCwd]
    let steps = 0
    let before = all
    for (const command of commands) {
      if (!isOther(command)) before = all
      const words = effective(command.words)
      if (!MOVERS.has(nameOf(words[0] ?? ''))) continue
      steps += isOther(command) ? all.length : before.length
      if (steps > MOST_JUDGEMENTS) return TOO_LONG
      all = [...new Set([...all, ...before.flatMap((folder) => ledTo(command.words, words, p, folder, reassigned, guardedFolders)), ...ledOnFrom(all.filter((folder) => !before.includes(folder)), command, words), movedTo(command.words, words, p, null, reassigned) ?? UNTRACED])]
      if (all.length > mostFolders) return 'it moves among more folders than the guard can follow: split the line'
    }
    possible.set('', isBack ? all : repeated(all))
  }
  // What the line says when an interpreter is given its code on its input: judged once, however many interpreters the line has. The code is a here-document's body, a word that
  // feeds it (`echo "..." |`), or what it is redirected from; it is judged when the line names a file of the guard.
  let namesFileByInput: boolean | null = null
  let isNamed: boolean | null = null
  const lineNamesStore = (): boolean => (isNamed ??= PROTECTED_NAMES.test(onDisk(source)) || storeSpellings(p).some((spelling) => includesOnDisk(source, spelling)))
  // A list of the folder has the names of the files in it: the end of its path tells it, however the front is spelled.
  const namesStoreFolder = (): boolean => includesOnDisk(source, p.dir.split(sep).slice(-2).join(sep))
  const inputNamesFile = (): boolean =>
    (namesFileByInput ??= lineNamesStore() && isCodeOnInputBeyondReading(codeOnInput(commands)))
  const lineShows = shownByLine(commands)
  const toolsWith = (spell: (word: string) => string): KeyTools => ({ expand: (word) => { const path = spell(word); return path.includes('$') ? null : path }, written: (word) => writtenPart(spell(word)), canonical, subcommand: agencySubcommand, shown: lineShows })
  /** A word as a path, with what HOME and PWD are where the line does not set them; where it does, it may do so for another command only, so what they were is read. */
  const spelledOut = (word: string, folder: string | null): string => {
    const path = expanded(word, p, folder, reassigned)
    return path.includes('$') || path.startsWith('~') ? expanded(word, p, folder) : path
  }
  const isGuardedSession = judgesNames && (isRuntimeGuarded || scope.isStoreGuarded)
  const isRenaming = isGuardedSession && canRenameTools(source, commands)
  const setInLine = isRenaming ? setIn(commands) : null
  const defined = new Set(givenNames(source, commands)), isOtherMeaning = otherMeanings(commands, defined)
  if (isGuardedSession && redefinesTrustedTool(source, commands)) return 'it gives the name of a tool the guard trusts to a function, an alias or a path, so that the name runs something else, in a line that names a program the guard keeps from agents'
  if (isGuardedSession && makesAndRunsUnclear(commands, effective)) return REASON_MAKES_AND_RUNS
  const scan = linkScan(canonical, commands)
  const handedOn = scope.keys == null ? [] : textsHandedOn(commands, source)
  const valuesRead = scope.keys == null ? [] : valuesReadBack(commands, commands.map(({ words }, at) => handedOn[at] === true || !runsNoText(effective(words))))
  // Where the line can move the shell unseen, a relative path may be read from any folder above a guarded one.
  const above = isUnseen ? foldersAbove(guardedFolders) : []
  let judgements = 0
  const held = [...(scope.isStoreGuarded ? [...guardedTargets(p), ...STORE_NAMES.map((name) => join(p.dir, name)), ...CONFIGURATION_FILES.map((name) => join(p.dir, 'talk', name))] : []), ...(scope.keys?.dirs ?? []).flatMap((dir) => [dir, canonical(dir)])]
  // Where no part runs after a `cd` that failed, the one folder that a command starts in (as text and as the disk has it).
  let inTurn: readonly string[] | null = startCwd !== null && !isOutOfOrder && !isUnseen && commands.every(({ reading }) => reading === undefined) && runsInTurn(source, commands) ? [startCwd] : null
  // Another reading of a command starts where the first one did: it does not run after it.
  let start: { readonly earlier: readonly string[]; readonly folder: string | null } = { earlier: [], folder: null }
  // The reader keeps a group in parentheses as a word of its own, `()`, and what follows it as a command of its own: a group and a `..` in one line cannot be told apart from a way up.
  const isGroupedWay = (scope.isStoreGuarded || scope.keys != null) && hasGroupBeforeDots(commands)
  if (isGroupedWay) return REASON_PATTERN_BEFORE_DOTS
  const composeFolders = new Map<SimpleCommand, readonly (string | null)[]>()
  const expandedInLine = new Set(commands.flatMap((command) => [...wordsExpanded(command)]))
  const isExpanded = (word: string): boolean => expandedInLine.has(word)
  const grouped = groupedCallReason(commands, { isRuntimeGuarded, isStoreGuarded: judgesNames && scope.isStoreGuarded, isExpandedInLine: isExpanded, setInLine: setInLine !== null && canRenameTools(source, commands.map(withoutGroupMarks)) ? setInLine : null })
  if (grouped !== null) return grouped
  for (const [at, command] of commands.entries()) {
    // Each command after the first looks at the time, so that a line of many commands that each take a little is stopped, not only a word that takes long.
    if (at > 0) checkTime()
    // The shell reads a pattern only outside quotes, which the reader keeps for the words of a command (`expanding`).
    // Where the folders in front of a `..` are a pattern, braces or a group, the disk goes up from a place that cannot be told from the text.
    if ((scope.isStoreGuarded || scope.keys != null) && [...command.words.filter((_word, index) => command.expanding?.includes(index) === true), ...command.redirects, ...(command.inputs ?? [])].some(hasPatternBeforeDots)) return REASON_PATTERN_BEFORE_DOTS
    // A word in quotes may be handed to a shell later (`X='f*/../x'; cat $X`).
    const keyFolders = scope.keys?.dirs ?? []
    if (command.words.some((word) => isLaterPattern(word, keyFolders))) return REASON_PATTERN_BEFORE_DOTS
    const inside = command.scope ?? []
    if (!isOther(command)) start = { earlier: possibleIn(inside), folder: folderIn(inside) }
    const { earlier } = start
    const others = isOther(command) ? possibleIn(inside).filter((folder) => !earlier.includes(folder)) : []
    // A program given by a path is resolved in every folder the command may start in; where a folder is lost, nowhere.
    const startedIn = (earlier.length === 0 ? [null] : earlier).map((folder) => (folder === UNTRACED ? null : folder))
    const asWritten = effective(command.words)
    const words = startedIn.reduce((named, folder) => linkedProgramNamed(named, folder, canonical, 1), asWritten)
    // With the operands named too, one at a time: only for what the command runs or copies. A name put in place of a path or a pattern hides where it leads, so what the command writes to is judged by the
    // words as they are; and it hides a subcommand that a link has the name of (`runtime`), so the words around the one that is named stay as they are.
    const named = startedIn.reduce((all, folder) => linkedProgramNamed(all, folder, canonical), words)
    // Each folder the command may start in is read on its own: a link in one of them does not hide the program of another.
    const readingsIn = (folder: string | null): readonly (readonly string[])[] => {
      const own = linkedProgramNamed(asWritten, folder, canonical, 1)
      const all = linkedProgramNamed(own, folder, canonical)
      return [own, ...all.flatMap((name, at) => (name === own[at] ? [] : [own.map((word, index) => (index === at ? name : word))]))]
    }
    const readings = [...new Map([words, ...named.flatMap((name, at) => (name === words[at] ? [] : [words.map((word, index) => (index === at ? name : word))])), ...startedIn.flatMap(readingsIn)].map((reading) => [JSON.stringify(reading), reading])).values()]
    // Whether the shell expands a word of `words` into other words (the words in front of them were cut off).
    const isExpanding = (index: number): boolean => command.expanding?.includes(index + command.words.length - words.length) === true
    // What a subshell or a substitution does to the working folder stays in it.
    const cwd = isFolderUnknown || (command.mayBeElsewhere === true && MOVERS.has(nameOf(words[0] ?? ''))) ? UNTRACED : movedTo(command.words, words, p, start.folder, reassigned)
    folders.set(inside.join('/'), cwd)
    const led = earlier.flatMap((folder) => ledTo(command.words, words, p, folder, reassigned, guardedFolders))
    // Where the parts run in any order, every folder that one reading leads to is among the earlier ones by now.
    const reached = isOutOfOrder && command.reading !== undefined ? led.filter((folder) => earlier.includes(folder) || isOnTheWay(folder)) : led
    const every = [...new Set([...earlier, ...reached, ...(cwd === null ? [] : [cwd])])]
    const goesOnIn = inTurn?.flatMap((folder) => ledTo(command.words, words, p, folder, reassigned, guardedFolders)) ?? [UNTRACED]
    inTurn = goesOnIn.includes(UNTRACED) ? null : [...new Set(goesOnIn)]
    if (every.length > mostFolders) return 'it moves among more folders than the guard can follow: split the line'
    possible.set(inside.join('/'), isOther(command) ? [...new Set([...possibleIn(inside), ...every, ...ledOnFrom(others, command, asWritten)])] : every)
    // A folder that an option gives (`env -C`, `git -C`, `tar -C`) is a folder the relative paths of the command may be read from, too.
    const optionFolders = foldersOfOptions(command.words)
    const wordsAndFiles = [...command.words, ...command.redirects, ...(command.inputs ?? [])]
    // A login or a new root need not move the command (`sudo -D dir -i`, `chroot --skip-chdir /`): the options lead on from one another without it as well.
    const chains = optionFolders.length === 0 ? [] : [optionFolders, foldersOfOptions(command.words, false)]
    const starts = [...new Set([cwd, ...every])].flatMap((folder) => chains.map((chain) => ({ from: folder === UNTRACED ? null : folder, given: chain.map((one) => spelledOut(one, folder)).flatMap((one) => (one.includes('$') ? [...foldersWritten(one, folder, guardedFolders), ...pathsWritten(one).filter(hasPattern)] : [one])) })))
    // One folder more than can be judged says as much as all of them.
    const most = Math.max(1, Math.floor((MOST_JUDGEMENTS - judgements) / (command.words.length + command.redirects.length)))
    const { given, apart } = foldersFromStarts(starts, wordsAndFiles, allGuarded(), most)
    const mayStartIn = (given: readonly string[]): readonly (string | null)[] => [...new Set([cwd, ...every, ...given, ...(command.mayBeElsewhere === true ? [UNTRACED] : [])])]
    const judgedIn = mayStartIn(apart)
    // The key check, the worktree check and the copy check are made in every folder the store check is: where the folder is lost they are made with none, and in the last one known.
    judgements += judgedIn.length * (command.words.length + command.redirects.length)
    if (judgedIn.length > 1 && judgements > MOST_JUDGEMENTS) return TOO_LONG
    const readFrom = [...new Set([...judgedIn, ...above])]
    const places = judgedIn.map((folder) => (folder === UNTRACED ? null : folder))
    composeFolders.set(command, places)
    const unclear = isGuardedSession ? unclearLinkReason({ command, words: asWritten, places: mayStartIn(given).map((folder) => (folder === UNTRACED ? null : folder)), scan }) : null
    if (unclear !== null) return unclear
    const name = nameOf(words[0] ?? '')
    const { keys, project } = scope
    // `<(…)` is written as `()` too, and it is no pattern: its commands stand in front of the command, where those of a group stand behind it.
    const isGivenOutput = commands[at - 1]?.scope?.at(-1)?.endsWith('s') === true && commands[at + 1]?.scope?.at(-1)?.endsWith('g') !== true
    const keyReason = keys === null ? null : readFrom.map((folder) => keysReason(command, isGivenOutput ? words.filter((word) => word !== '()') : words, keys, folder === UNTRACED ? null : folder, toolsWith((word) => spelledOut(word, folder)), handedOn[at], valuesRead[at])).find((reason) => reason !== null) ?? null
    if (keyReason !== null) return keyReason
    // The folder that the tool's own option gives is read by the tool's rules: only one that a program in front of it gives (`env -C`) is where the tool starts.
    const isStartedByOption = foldersOfOptions(command.words.slice(0, command.words.length - words.length)).length > 0
    if ((isStartedByOption || command.mayBeElsewhere === true || (optionFolders.length > 0 && !hasFolderInFront(words)) ? judgedIn : inTurn ?? [cwd, ...every]).some((folder) => takesAway(words, held, folder === UNTRACED ? null : folder, (word) => spelledOut(word, folder), command.isGiven === true ? commands : null, command.isGivenBehind === true ? WRITES_NOTHING : writesFound))) return TAKEN_REASON
    // The code on the input of the command stands with it, wherever the line gives it.
    const code = codeGiven(commands, at, words)
    const withCode = code.length === 0 ? command : { ...command, heredocs: code }
    if (project !== undefined && places.some((folder) => writesProject(withCode, words, project, p, folder))) return PROJECT_REASON
    if (isGuardedSession && retargetsCommands(command.words)) return 'it changes what a name runs or how a command line is read, which ordinary work does not'
    if (isGuardedSession && places.some((folder) => readings.some((reading) => renamesGuardedProgram(reading, source, folder, commands)))) return 'it links, copies or moves a program the guard refuses, which would give it a name the guard does not know'
    if (isGuardedSession && takesSubcommandFromInput(command.words)) return "its subcommand comes from its input, so it may be the runtime's or a signing call, which are refused"
    const judged = readings.map((reading) => (isRenaming ? asUnknownProgram(reading) : reading))
    const runs = judged.map((reading) => programWords(reading, isGitItself))
    if (setInLine !== null && readings.some((reading) => mayCallBehindAName(reading, setInLine))) return RENAMED_REASON
    if (isRuntimeGuarded && runs.some((reading) => runsRuntime(reading, isExpanding, isExpanded))) return RUNTIME_REASON
    if (isRuntimeGuarded && !isTextTool(words) && words.some((word) => SOCKET_TOOLS.has(toolOf(word))) && words.some((word) => includesOnDisk(word, '.runtime.so'))) return "it talks to the harness's runtime socket, which the node alone uses"
    if (!scope.isStoreGuarded) continue
    const signing = !judgesNames ? null : runs.map((reading) => signingReason(reading, isExpanding, isExpanded)).find((reason) => reason !== null) ?? null
    if (signing !== null) return signing
    if (readsCodeFromInput(words) && inputNamesFile()) return CODE_REASON
    if (toolOf(words[0] ?? '') === 'awk' && (lineNamesStore() || namesStoreFolder()) && words.slice(1).some(awkNamesByInput)) return CODE_REASON
    if (readsAwkCodeFromInput(words) && lineNamesStore() && codeOnInput(commands).mustOnlyRead.some(({ code }) => AWK_MAY_OPEN_A_FILE.test(code))) return CODE_REASON
    if (readFrom.some((folder) => writesStore(withCode, words, p, folder, false, reassigned))) return namesFileInCode(words) ? reasonForCode(words, storeSpellings(p), CODE_PATTERNS) : "it writes the harness's configuration or its message store"
    if (judgedIn.some((folder) => givesStoreToOtherProgram(withCode, words, { isStore: storeFileIn(p, folder, reassigned), isOther: isOtherMeaning, filled }))) return UNKNOWN_READER_REASON
    // A line may give a function of its own the name of an editor (`ed() { …; }`): what stands behind such a call is no file of an editor unless the guard can read it as one, so where the target is not written out only its redirections count.
    const written = EDITORS.has(toolOf(words[0] ?? '')) && defined.has(words[0] ?? '') ? ['shell-function', ...words.slice(1)] : words
    const unpacked = foldersUnpacked(words, command.words)
    // Where the line may have moved unseen, a folder that it names is looked for from each folder above a guarded one too.
    if ((isStartedByOption ? judgedIn : inTurn ?? [cwd, ...every]).some((folder) => unpacksIntoStore(unpacked, p, folder, reassigned)) || above.some((folder) => unpacksIntoStore(unpacked.filter(({ place }) => place !== '.'), p, folder, reassigned))) return "it writes in a folder of the harness by a tool that takes the names of the files from an archive, a patch or a commit: to write elsewhere, name that folder first with the tool's own option, or go there with `cd` and join every part of the line with `&&`"
    if (scope.refusesUnknownTargets === true && command.isGiven !== true && judgedIn.some((folder) => writesStore(command, written, p, folder, true, reassigned, filled))) return 'it writes to a path that a variable or a substitution decides, which can be any file: write the path out'
  }
  return composeReason(commands, composeFolders, (line) => judged({ tool_name: 'Bash', cwd: '/', tool_input: { command: line } }, p, scope))
}

/** Why a file tool is refused on account of a key folder, or null: a path in one, as written and as the file it really is, or a search that prints what is in the files below a folder that holds one. */
function keysFileReason(input: Record<string, unknown>, scope: GuardScope): string | null {
  const dirs = (scope.keys?.dirs ?? []).flatMap((dir) => [dir, canonical(dir)])
  const isInKeys = (path: string): boolean => targetsOf(path).some((target) => dirs.some((dir) => isInsideOnDisk(target, dir)))
  const holdsKeys = (path: string): boolean => targetsOf(path).some((target) => dirs.some((dir) => target === '/' || isInsideOnDisk(dir, target)))
  return filesOf(input).some(isInKeys) || foldersPrintedFrom(input).some((path) => isInKeys(path) || holdsKeys(path)) ? KEY_REASON : null
}

/** The reason a tool call is refused, or null when it is not. */
export function selfGuardReason(input: Record<string, unknown>, p: Paths, scope: GuardScope = { isStoreGuarded: true, keys: null }): string | null {
  forgetRealPaths()
  return inTime(() => judged(input, p, scope), () => TOO_LONG)
}

function judged(input: Record<string, unknown>, p: Paths, scope: GuardScope): string | null {
  const tool = typeof input.tool_name === 'string' ? input.tool_name : ''
  if (FILE_TOOLS.has(tool)) {
    if (isUnreadPatch(input)) return UNREAD_PATCH_REASON
    const files = filesOf(input)
    if (scope.project !== undefined && files.some(projectTarget(scope.project, p, null).isWord)) return PROJECT_REASON
    if (scope.isStoreGuarded && files.some((path) => isProtected(path, p))) return "it writes the harness's configuration or its message store"
    return keysFileReason(input, scope)
  }
  if (READ_TOOLS.has(tool)) return keysFileReason(input, scope)
  const command = commandOfCall(input)
  const hookCwd = typeof input.cwd === 'string' && input.cwd.startsWith('/') ? resolve(input.cwd) : null
  if (command === null) return null
  let isBack = false
  const reasonOf = (commands: readonly ShownCommand[], isShown: boolean): string | null => inOwnPaths(commands, hookCwd, (read) => inEachReading(withMovesShown(isShown ? withInputGiven(read, true) : read), (placed) => fromSureFolder(command, placed, hookCwd, (moved, cwd) => bashReason(command, moved, p, isShown ? { ...scope, isPathsOnly: true, refusesUnknownTargets: false } : scope, cwd, isBack))))
  return inEitherReading(() => {
    const commands = allCommands(command)
    isBack = comesBack(command, commands, hookCwd)
    const given = withInputGiven(commands)
    if ((scope.isStoreGuarded || scope.keys != null) && hasUntoldShellInput(given) && namesGuardedFile(command, p, scope)) return SHELL_INPUT_REASON
    if ((scope.isStoreGuarded || scope.keys != null) && hasUntoldTyping(given, effective) && namesGuardedFile(command, p, scope)) return TYPED_REASON
    return inShownReading(given, reasonOf)
  }, (reason) => reason !== null)
}
