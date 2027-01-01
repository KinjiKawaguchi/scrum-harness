import { basename, join, resolve, sep } from 'node:path'
import { AWK_MAY_OPEN_A_FILE, awkNamesByInput, readsAwkCodeFromInput } from './awk-targets.ts'
import { codeGiven } from './code-paths.ts'
import { commandOfCall } from '../command-tools.ts'
import type { Paths } from '../store.ts'
import type { KeyScope } from '../tickets/key-scope.ts'
import { keysFileReason, keysReason, type KeyTools } from './key-guard.ts'
import { foldersWritten, pathsWritten, writtenPart } from './written-part.ts'
import { hasPattern } from './pattern-reach.ts'
import { allCommands, canRenameTools, effective, isInterpreter, nonOptions, TEXT_TOOLS, unwrap } from './command-reach.ts'
import { includesOnDisk, isInsideOnDisk, nameOf, onDisk } from './disk-names.ts'
import { gitPathsFrom } from './git-commands.ts'
import { canonical, forgetRealPaths, targetsOf } from './real-paths.ts'
import { checkTime, inTime } from './judging-time.ts'
import { comesBack } from './loops-back.ts'
import { inEachReading, type PlacedCommand } from './folder-shorthands.ts'
import { foldersAbove, movesUnseen, withMovesShown } from './hidden-moves.ts'
import { keepLineWords } from './only-set.ts'
import { runsInTurn } from './in-turn.ts'
import { stepsRunOnce } from './steps-once.ts'
import { fromSureFolder } from './sure-folder.ts'
import { foldersOfOptions, hasGroupBeforeDots, hasPatternBeforeDots, isLaterPattern, wordsExpanded } from './folder-paths.ts'
import { groupedCallReason, withoutGroupMarks } from './group-calls.ts'
import { agencySubcommand, isTextTool, mayCallBehindAName, RENAMED_REASON, RUNTIME_REASON, runsRuntime, setIn, signingReason } from './guarded-calls.ts'
import { asUnknownProgram, givenNames, linkedProgramNamed, redefinesTrustedTool, renamesGuardedProgram } from './renamed-programs.ts'
import { hasUntoldShellInput, withInputGiven } from './given-by-input.ts'
import { inOwnPaths } from './own-paths.ts'
import { withPathspecsWritten } from './git-pathspecs.ts'
import { inShownReading, shownByLine, type ShownCommand } from './shown-values.ts'
import { linkScan, makesAndRunsUnclear, REASON_MAKES_AND_RUNS, unclearLinkReason } from './link-unclear.ts'
import { setsCodeLoading } from './loading-variables.ts'
import { inEitherReading } from './shell-escapes.ts'
import { type SimpleCommand } from './shell-words.ts'
import { wordsFilled } from './own-signs.ts'
import { exportsOtherwise, givesStoreToOtherProgram, isReadingLine, otherMeanings, UNKNOWN_READER_REASON } from './store-readers.ts'
import { CODE_REASON, reasonForCode } from './code-reasons.ts'
import { codeOnInput, isCodeOnInputBeyondReading } from './interpreter-code.ts'
import { composeReason } from './compose-files.ts'
import { diskSettingsReason } from './disk-settings.ts'
import { listedReason } from './listed-names.ts'
import { isPlainSettingsSource } from './compose-settings.ts'
import { foldersFromStarts } from './option-folders.ts'
import { EDITORS, toolOf } from './tool-names.ts'
import { foldersUnpacked } from './unpacks.ts'
import { hasUntoldTyping, TYPED_REASON } from './typed-lines.ts'
import { canRedefine, expressionAt } from './sed-expression.ts'
import { WRITES_NOTHING } from './found-changes.ts'
import { hasFolderInFront, TAKEN_REASON, takesAway } from './folders-taken.ts'
import { FILE_TOOLS, filesOf, isUnreadPatch, READ_TOOLS } from './tool-paths.ts'
import { runsNoText, textsHandedOn } from './text-only.ts'
import { valuesReadBack } from './values-read-back.ts'
import { STORE_NAMES, isProtected, guardedTargets, CONFIGURATION_FILES, expanded, UNTRACED, reassignedIn, storeFileIn, storeFolderIn, storeHandedBy, PROTECTED_NAMES, storeSpellings, storeFolders } from './kept-paths.ts'
import { unseenPlaceReason } from './unseen-places.ts'
import { movesFolderUntraceably, MOVERS, movedTo, ledTo } from './folder-moves.ts'
import { NAMES_OUTPUT } from './download-outputs.ts'
import { CODE_PATTERNS, hasCodeBeyondReading, writesStore, unpacksIntoStore, type ProjectFiles, projectTarget, writesProject, writesFound } from './kept-writes.ts'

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

/** How a line names the output of a download tool, for the reason. */
const wayOf = (program: string): string => (NAMES_OUTPUT.has(program) ? ` (${NAMES_OUTPUT.get(program)})` : '')
const PROJECT_REASON = "it writes a file of the worktree that runs code the next time a session starts there (the project's hooks, settings or MCP servers), which a ticket session leaves to a person"
const UNREAD_PATCH_REASON = 'it is a patch whose files the guard cannot read: give each file a line of its own (`*** Add File: `, `*** Update File: ` or `*** Delete File: `, and `*** Move to: ` for a move)'

/** A tool that can talk to a socket, or run code that can. */
const SOCKET_TOOLS = new Set(['nc', 'ncat', 'socat', 'curl', 'python', 'python3', 'node', 'ruby', 'perl', 'php'])
/** The most folders a line may move among, and the most judgements (a part in a folder) made of one line: a line past either is refused, since it cannot be judged in the time a hook has. */
const MOST_JUDGEMENTS = 10_000
const MOST_FOLDERS = 64
/** The most where the texts that variables stand for are written out: a loop over many folders is one `cd` in the line, and one for each folder there. */
const MOST_SHOWN_FOLDERS = 256
const REASON_PATTERN_BEFORE_DOTS = 'it has a pattern, braces or a group in front of `..`, and where the disk goes up from cannot be told: write the folder out'
export const TOO_LONG = 'it has more words, folders or links than can be judged in the time a hook has (the guard ran out of it): split the line, or write the path out'
/** The words of the shell whose parts run again, or where they are called, not in the order the text has them: a loop, a function. zsh takes one right behind a `{` too, and a parenthesis behind one is read as `()`. In a word with more in it they are a text: a message, or the code of another program. */
const RUNS_OUT_OF_ORDER = /^\W*(?:for|foreach|while|until|select|repeat|function)\W*$/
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

/** Whether an interpreter is given code in its words that does more than read. */
const namesFileInCode = (words: readonly string[]): boolean => isInterpreter(nameOf(words[0] ?? '')) && hasCodeBeyondReading(words)

/** What is said when a shell is given commands on its input that the line does not show, in a line that names a file of the guard. */
const SHELL_INPUT_REASON = "a shell is given its commands on its input, which the line does not show, in a line that names a file of the guard (the harness's own files or a key): write the commands in the line, or put them in a script file"

/** Whether a line names a file of the guard: the harness's configuration or store, or a key folder. */
const namesGuardedFile = (source: string, p: Paths, scope: GuardScope): boolean =>
  PROTECTED_NAMES.test(onDisk(source)) || storeSpellings(p).some((spelling) => includesOnDisk(source, spelling)) || (scope.keys?.dirs ?? []).some((dir) => [dir, canonical(dir)].some((one) => includesOnDisk(source, one)))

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
  /** Whether a line stands for the reading of files that a list names, whose own list is then not read once more */
  readonly isListRead?: boolean
  /** Whether a line stands for a command with the options of its files of settings, which are then not read once more */
  readonly isSettingsRead?: boolean
  /** The line that a line standing for what takes the names of a list comes from: its values are seen there */
  readonly from?: { readonly commands: readonly (PlacedCommand & ShownCommand)[]; readonly source: string }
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
    // A `cd` that runs once is taken from the folders reached before it: it does not also start from a folder that is not known.
    const isEachStepOnce = startCwd !== null && !isFolderUnknown && !isUnseen && stepsRunOnce(source, commands)
    let all: readonly string[] = startCwd === null ? [] : [startCwd]
    let steps = 0
    let before = all
    for (const command of commands) {
      if (!isOther(command)) before = all
      const words = effective(command.words)
      if (!MOVERS.has(nameOf(words[0] ?? ''))) continue
      steps += isOther(command) ? all.length : before.length
      if (steps > MOST_JUDGEMENTS) return TOO_LONG
      all = [...new Set([...all, ...before.flatMap((folder) => ledTo(command.words, words, p, folder, reassigned, guardedFolders)), ...ledOnFrom(all.filter((folder) => !before.includes(folder)), command, words), ...(isEachStepOnce ? [] : [movedTo(command.words, words, p, null, reassigned) ?? UNTRACED])])]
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
  const isRedefining = canRedefine(commands)
  const setInLine = isRenaming ? setIn(commands) : null
  const defined = new Set(givenNames(source, commands)), isOtherMeaning = otherMeanings(commands, defined), isSetEarlier = exportsOtherwise(commands)
  // Asked only where the line has an option that it matters for, which saves the time on every other line.
  const isOnlyReading = /-[SG]/.test(source) && isReadingLine(source, commands, isOtherMeaning)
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
  // What the values of the line are read from, the same for each of its commands: what is read from it is kept for the next one.
  const seenIn = { commands: scope.from === undefined ? commands : [...scope.from.commands, ...commands], source: scope.from === undefined ? source : `${scope.from.source}\n${source}` }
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
    const expression = expressionAt(command, words, source, isRedefining)
    if (readFrom.some((folder) => writesStore(withCode, words, p, folder, false, reassigned, undefined, expression, isOnlyReading))) return namesFileInCode(words) ? reasonForCode(words, storeSpellings(p), CODE_PATTERNS) : "it writes the harness's configuration or its message store"
    if (judgedIn.some((folder) => givesStoreToOtherProgram(withCode, words, { isStore: storeFileIn(p, folder, reassigned), isStoreFolder: storeFolderIn(p, folder, reassigned), isStoreHanded: storeHandedBy(p, folder, reassigned), isOther: isOtherMeaning, isSetEarlier, filled }))) return UNKNOWN_READER_REASON
    // A line may give a function of its own the name of an editor (`ed() { …; }`): what stands behind such a call is no file of an editor unless the guard can read it as one, so where the target is not written out only its redirections count.
    const written = EDITORS.has(toolOf(words[0] ?? '')) && defined.has(words[0] ?? '') ? ['shell-function', ...words.slice(1)] : words
    const unpacked = foldersUnpacked(words, command.words)
    // Where the line may have moved unseen, a folder that it names is looked for from each folder above a guarded one too.
    if ((isStartedByOption ? judgedIn : inTurn ?? [cwd, ...every]).some((folder) => unpacksIntoStore(unpacked, p, folder, reassigned)) || above.some((folder) => unpacksIntoStore(unpacked.filter(({ place }) => place !== '.'), p, folder, reassigned))) return `it writes in a folder of the harness by a tool that takes the names of the files from an archive, a patch, a commit or what it downloads: to write elsewhere, name that folder first with the tool's own option${wayOf(toolOf(words[0] ?? ''))}, or go there with \`cd\` and join every part of the line with \`&&\``
    if (scope.refusesUnknownTargets === true && command.isGiven !== true && judgedIn.some((folder) => writesStore(command, written, p, folder, true, reassigned, filled, expression, isOnlyReading))) return 'it writes to a path that a variable or a substitution decides, which can be any file: write the path out'
    const seeing = { ...seenIn, expand: (word: string): string => expanded(word, p, places.find((one) => one !== null) ?? null, reassigned) }
    const unseen = scope.refusesUnknownTargets === true && command.isGiven !== true ? unseenPlaceReason(command, words, { folders: places, kept: [...(keys?.dirs ?? []), ...storeFolders(p)] }, seeing) : null
    if (unseen !== null) return unseen
  }
  const judge = (line: string, folder = '/', isReading = false, from?: GuardScope['from']): string | null => judged({ tool_name: 'Bash', cwd: folder, tool_input: { command: line } }, p, { ...scope, ...(isReading ? { isListRead: true } : {}), ...(from === undefined ? {} : { from }) })
  const withSettings = (line: string, folder: string): string | null => judged({ tool_name: 'Bash', cwd: folder, tool_input: { command: line } }, p, { ...scope, isSettingsRead: true })
  return composeReason(commands, composeFolders, (text) => judge(text), undefined, source) ?? (scope.isSettingsRead === true ? null : diskSettingsReason(commands, composeFolders, withSettings)) ?? (scope.isListRead === true ? null : listedReason(commands, composeFolders, (line, folder, isReading) => judge(line, folder, isReading, { commands, source })))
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
    return keysFileReason(input, scope.keys)
  }
  if (READ_TOOLS.has(tool)) return keysFileReason(input, scope.keys)
  const command = commandOfCall(input)
  const hookCwd = typeof input.cwd === 'string' && input.cwd.startsWith('/') ? resolve(input.cwd) : null
  if (command === null) return null
  let isBack = false
  const reasonOf = (commands: readonly ShownCommand[], isShown: boolean): string | null => inOwnPaths(withPathspecsWritten(commands, { source: command, cwd: hookCwd, isRedefining: canRedefine(commands), p, keyDirs: scope.keys?.dirs ?? [] }), hookCwd, (read) => inEachReading(withMovesShown(isShown ? withInputGiven(read, true) : read), (placed) => fromSureFolder(command, placed, hookCwd, (moved, cwd) => bashReason(command, moved, p, isShown ? { ...scope, isPathsOnly: true, refusesUnknownTargets: false } : scope, cwd, isBack))))
  return inEitherReading(() => {
    const commands = allCommands(command)
    isBack = comesBack(command, commands, hookCwd)
    const given = withInputGiven(keepLineWords(commands, command))
    if ((scope.isStoreGuarded || scope.keys != null) && hasUntoldShellInput(given) && namesGuardedFile(command, p, scope)) return SHELL_INPUT_REASON
    if ((scope.isStoreGuarded || scope.keys != null) && hasUntoldTyping(given, effective) && namesGuardedFile(command, p, scope)) return TYPED_REASON
    return inShownReading(given, reasonOf)
  }, (reason) => reason !== null)
}
