import { basename } from 'node:path'
import { filesOf, isFile, MAKES_ANOTHER_FILE, pipeStarts, textsFoundAndRun, type LineRead } from './found-files.ts'
import { gitSubcommand } from './git-commands.ts'
import { checkTime } from './judging-time.ts'
import { givenNames } from './renamed-programs.ts'
import type { SimpleCommand } from './shell-words.ts'
import { toolOf } from './tool-names.ts'

/**
 * Texts that a line stores and that come back in the same line where their place does not name them: in a file that a program finds by itself, in a record of git or GitHub, in a variable whose
 * value the shell works out, or in the words of a tool whose name the line gives another meaning. What this cannot tell apart counts as read back.
 */

/** A line whose parts may run in another order than they are written in: a loop, a command in the background, or a group with others in front of its pipe or behind it. */
const OUT_OF_ORDER = /(?:^|[\s;&|({])(?:for|foreach|while|until|repeat|coproc)\s|(?<![&<>|])&(?![&>\d-])|(?:[)}]|\b(?:fi|done|esac|end))\s*\|(?!\|)|(?<!\|)\|&?\s*(?:[({]|(?:if|case)\s)/

const GIT_STORES = new Set(['commit', 'tag', 'notes', 'stash', 'merge'])
/** The commands of git that print no message. Any other one may, also an alias that the line does not show. Those that make a commit or move to one (`commit`, `reset`, `checkout`) print its first line. */
const GIT_PRINTS_NO_MESSAGE = new Set(
  'add apply branch check-attr check-ignore clean clone config count-objects describe diff diff-files diff-index fetch grep hash-object help init ls-files ls-remote ls-tree merge-base mv name-rev push remote restore rev-parse rm symbolic-ref update-index update-ref var version write-tree'.split(' '),
)
/** Other programs that show the messages of git. */
const OTHER_READERS = /^(?:tig|hub|glab|jj|lazygit|gitui|git-.+)$/
/** The file in which git keeps the last message, and the folder it is in. */
const IN_THE_RECORD = /(?:^|\/)\.git(?:\/|$)|COMMIT_EDITMSG|TAG_EDITMSG|MERGE_MSG/
const isOfGit = (words: readonly string[], names: ReadonlySet<string>): boolean => toolOf(words[0] ?? '') === 'git' && names.has(gitSubcommand(words.slice(1))?.name ?? '')
const isReadBack = (words: readonly string[]): boolean => {
  const name = toolOf(words[0] ?? '')
  if (name !== 'git') return OTHER_READERS.test(name) || isOfGitHub(words, /^(?:view|list|api|search|status)$/)
  const isWith = (command: string, option: RegExp): boolean => isOfGit(words, new Set([command])) && words.some((word) => option.test(word))
  // In the middle of a rebase the long form of `status` shows the first line of each commit.
  if (isOfGit(words, new Set(['status']))) return !isWith('status', /^(?:-[a-z]*s[a-z]*|--short|--porcelain.*)$/)
  return !isOfGit(words, GIT_PRINTS_NO_MESSAGE) || isWith('diff', /^--submodule/) || isWith('branch', /^-[a-z]*v|^--format/)
}
const isOfGitHub = (words: readonly string[], verbs: RegExp): boolean => toolOf(words[0] ?? '') === 'gh' && words.slice(1, 3).some((word) => verbs.test(word))

/** For each command, whether what it prints may reach a program that runs it: through its pipe, its group, a substitution or a file. */
function printedForAProgram({ commands, runs, isInPart }: LineRead): readonly boolean[] {
  const last = runs.lastIndexOf(true)
  const lastPiped = commands.findLastIndex(({ isPiped }) => isPiped === true)
  // From the end: whether a program behind the pipe of the command runs a text.
  let isBehindPipe = false
  const intoPipe = commands.map((_command, index) => commands.length - 1 - index).map((at) => (isBehindPipe = commands[at]?.isPiped === true && (runs[at + 1] === true || isBehindPipe))).reverse()
  return commands.map(({ scope, redirects }, at) => {
    if ((scope ?? []).some((one) => /[sb]$/.test(one))) return last !== -1
    return intoPipe[at] === true || (last > at && (redirects.some(isFile) || (isInPart[at] === true && lastPiped >= at)))
  })
}

/** The place of the last command that stores a text in a record that a later one hands to a program, or -1. */
function storedUpTo(line: LineRead, isOutOfOrder: boolean): number {
  if (!line.runs.includes(true)) return -1
  const isPrinted = printedForAProgram(line)
  const reads = line.bare.flatMap((words, at) => ((isPrinted[at] === true && isReadBack(words)) || (toolOf(words[0] ?? '') !== 'git' && [...words, ...(line.commands[at]?.inputs ?? [])].some((word) => IN_THE_RECORD.test(word))) ? [at] : []))
  const lastRead = isOutOfOrder ? line.commands.length : (reads.at(-1) ?? -1)
  const starts = pipeStarts(line.commands)
  return reads.length === 0 ? -1 : line.bare.findLastIndex((words, at) => (starts[at] ?? at) < lastRead + 1 && at !== lastRead && (isOfGit(words, GIT_STORES) || isOfGitHub(words, /^(?:create|edit|comment|api|review|close|merge)$/)))
}

/** Where the shell works out a value as a number, so that a substitution in an index of it runs, and where it reads a value as a prompt or as words of a line. */
const WORKS_OUT_A_NUMBER = /\(\(|\$\[|\blet\s|\$\{[^}$]*[:[]|\$\w+\[|\$\{!|\w\[[^\][]+\]\+?=|\s-(?:eq|ne|lt|le|gt|ge)\s|\b(?:declare|typeset|local|export)\s+-\w*i|\binteger\s/
const WORKS_OUT_A_PROMPT = /\$\{[^}$]*@P|\$\{\([^)$]*[eP%]|\bprint\s+-\w*P|\bPS[0-4]\b|\bR?PROMPT\d?\b/
const RUNS_IN_AN_INDEX = /\[[^\][]*(?:\$\((?!\))|`|\$\{)/
const RUNS_IN_A_PROMPT = /\$\((?!\))|`|\$\{/
function isWorkedOut(source: string): (command: SimpleCommand) => boolean {
  const signs = [...(WORKS_OUT_A_NUMBER.test(source) ? [RUNS_IN_AN_INDEX] : []), ...(WORKS_OUT_A_PROMPT.test(source) ? [RUNS_IN_A_PROMPT] : [])]
  return ({ words, inputs, heredocs }) => signs.length > 0 && [...words, ...(inputs ?? []), ...(heredocs ?? [])].some((text) => signs.some((sign) => sign.test(text)))
}

/** The folders in which the tools of the system and of the usual installers stand. */
const USUAL_FOLDER = /^(?:\$\{?(?:PATH|path)\}?|(?:\/usr(?:\/local)?|\/opt\/(?:homebrew|local)(?:\/opt\/[^/.]+)?)?\/s?bin|(?:~|\$\{?HOME\}?|\/Users\/[^/.]+|\/home\/[^/.]+)\/\.(?:(?:cargo|local|bun|deno|volta)\/bin|(?:rbenv|pyenv)\/(?:bin|shims))|)$/
/** The commands that set a variable they are given the name of. */
const SETS_BY_NAME = new Set(['read', 'for', 'foreach', 'select', 'printf', 'print', 'mapfile', 'readarray', 'getopts', 'vared', 'sysread'])
/** Whether the line sets the search path to more than the usual folders. */
function setsSearchPath({ source, commands }: LineRead): boolean {
  if (/\bpath\+?=\(|\$\{(?:PATH|path):*=/.test(source)) return true
  return commands.some(({ words }) => {
    if (words.some((word) => /=(?:PATH|path)$/.test(word)) || (words.some((word) => SETS_BY_NAME.has(word)) && words.some((word) => /^(?:-v)?(?:PATH|path)(?:\[|$)/.test(word)))) return true
    return words.some((word) => /^(?:PATH|path)\+?=/.test(word) && word.slice(word.indexOf('=') + 1).split(':').some((folder) => !USUAL_FOLDER.test(folder)))
  })
}

/** A folder of programs, or a file in one. */
const IN_A_FOLDER_OF_PROGRAMS = /(?:^|\/)(?:s?bin|shims)(?:\/[^/]*)?$/
/** Whether the line puts a file with the name of a tool, or a folder that may hold one, among the programs. */
function putsAToolAmongPrograms({ commands, bare, isKnownTool }: LineRead): boolean {
  if (!commands.some(({ words, redirects }) => [...words.slice(1), ...redirects].some((word) => IN_A_FOLDER_OF_PROGRAMS.test(word)))) return false
  return commands.some((command, at) => {
    const words = bare[at] ?? []
    const isCopy = MAKES_ANOTHER_FILE.has(toolOf(words[0] ?? ''))
    const places = [...filesOf(command, words), ...(isCopy ? words.slice(1) : [])]
    return places.some((place) => isKnownTool(basename(place))) || (isCopy && words.slice(1).some((word) => /^-[A-Za-z]*[aRr]|(?:^|\/)\.{0,2}$|[*?[{$]/.test(word) && !IN_A_FOLDER_OF_PROGRAMS.test(word)))
  })
}

/** Whether the line gives the name of a tool another meaning: by the search path, by a file among the programs, by an alias, or by a function with that name. */
function givesAnotherMeaning(line: LineRead): boolean {
  const { source, commands, bare, isKnownTool } = line
  if (/\[[^\][]*\]=/.test(source) && /\b(?:commands|aliases|galiases|saliases|functions|BASH_ALIASES|BASH_CMDS)\b/.test(source)) return true
  if (/\b(?:BASH_ENV|ZDOTDIR)=|(?:^|[\s;&|])ENV=/.test(source) || setsSearchPath(line) || putsAToolAmongPrograms(line)) return true
  return bare.some(([first = '']) => ['alias', 'hash', 'enable'].includes(first)) || givenNames(source, commands).some(isKnownTool)
}

/** Whether a list of the running programs, which shows the words and the environment of each, is given to a program while another runs in the background. */
function isListOfProgramsGiven(line: LineRead): boolean {
  const lists = line.bare.map(([first = '']) => ['ps', 'pgrep'].includes(toolOf(first)))
  return lists.includes(true) && printedForAProgram(line).some((isPrinted, at) => isPrinted && lists[at] === true)
}

/** For each command of a line, whether a text of it may come back in the line to a program that runs it. */
export function textsReadBack(line: LineRead): readonly boolean[] {
  checkTime()
  const isOutOfOrder = OUT_OF_ORDER.test(line.source)
  const upTo = storedUpTo(line, isOutOfOrder)
  const isAll = givesAnotherMeaning(line) || (isOutOfOrder && isListOfProgramsGiven(line))
  const runsInAValue = isWorkedOut(line.source)
  const isFoundAndRun = textsFoundAndRun(line, isOutOfOrder)
  return line.commands.map((command, at) => {
    checkTime()
    return isAll || at <= upTo || runsInAValue(command) || isFoundAndRun[at] === true
  })
}
