/**
 * A word that only gives a variable a value runs nothing, and a `{` in front of it does not make it a command. That is told only for a word that the judged line itself has with no
 * quote and no backslash in it (a word with one is the name of a command), and only where giving the variable its value works nothing out.
 */
import { bodyPlaces } from './here-documents.ts'
import { LOADER_NAMES } from './loading-variables.ts'
import { markedPlaces } from './quoted-words.ts'
import type { SimpleCommand } from './shell-words.ts'

/**
 * By the list of words of each command of the judged line: the place of the first word that is neither a `{` nor such an assignment, written as it is. A list made from one later, or
 * read out of a text of the line, has none.
 */
const SET_UP_TO = new WeakMap<readonly string[], number>()

/**
 * A sum written as such; a parameter with anything but its name, which may work something out; a subscript, also in brackets behind a `(`; and a `{name}` in front of `<` or `>`,
 * which gives the name the number of a descriptor.
 */
const SUM_IN_LINE = /\(\(|\$\[|\$\{(?!(?:[A-Za-z_]\w*|\d+|[@*#?])\})|[\w@*#?}\]]\[|\(\[|\{[A-Za-z_]\w*\}[<>]/
/** The same in the text of a here-document, of which only what the shell puts a value in for is its own. */
const SUM_IN_BODY = /\$\(\(|\$\[|\$\{[^}]*[:[]|\$\{\(|\$[\w@*#?]+\[/
/** The commands of a shell that work out a number they are given, and the words behind which a command starts. */
const WORKS_OUT = new Set(['[[', '[', 'test', 'repeat', 'printf', 'print', 'shift', 'return', 'exit', 'logout', 'break', 'continue'])
const BEFORE_A_COMMAND = /^(?:\{|!|-|do|then|else|elif|if|while|until|time|command|builtin|noglob|nocorrect|eval|[A-Za-z_]\w*\+?=.*)$/s

/** Whether the command that starts at `at` works out a number: one of those, or a `read` with a time to wait. */
const isWorkingOut = (words: readonly string[], at: number): boolean => {
  const name = (words[at] as string).replace(/^[{(]+(?=.)/, '')
  return WORKS_OUT.has(name) || (name === 'read' && words.slice(at + 1).some((word) => /^-[A-Za-z]*t/.test(word)))
}

const runsASum = (words: readonly string[]): boolean => words.some((_, at) => isWorkingOut(words, at) && (at === 0 || BEFORE_A_COMMAND.test(words[at - 1] as string)))

/** The line without the bodies of the here-documents of its commands, each cut out where it stands. */
function outsideBodies(commands: readonly SimpleCommand[], line: string): string {
  const places = [...new Set(commands.flatMap(({ heredocs }) => (heredocs === undefined ? [] : [heredocs])))].flatMap((bodies) => bodyPlaces(bodies, line))
  let rest = ''
  let done = 0
  for (const [from, to] of [...places].sort(([one], [other]) => one - other)) {
    rest += line.slice(done, Math.max(done, from))
    done = Math.max(done, to)
  }
  return rest + line.slice(done)
}

/**
 * Whether the shell may work out a sum in the line, which in zsh gives a name a kind. It is looked for in the text of the line, with its continued lines joined, and in the words of
 * its commands.
 */
function hasArithmetic(commands: readonly SimpleCommand[], line: string): boolean {
  if (commands.some(({ words }) => runsASum(words))) return true
  if (SUM_IN_LINE.test(outsideBodies(commands, line).replace(/\\\r?\n/g, ''))) return true
  return commands.some(({ heredocs }) => heredocs?.some((body) => SUM_IN_BODY.test(body)) === true)
}

/** Keeps which of the commands are written in the line itself, for a line that works out no sum, and gives the commands back. */
export function keepLineWords<T extends SimpleCommand>(commands: readonly T[], line: string): readonly T[] {
  if (hasArithmetic(commands, line)) return commands
  for (const { words } of commands) {
    const marked = markedPlaces(words, line)
    if (marked === null) continue
    const other = words.findIndex((word, at) => marked.has(at) || !(word === '{' || isPlainAssignment(word)))
    SET_UP_TO.set(words, other === -1 ? words.length : other)
  }
  return commands
}

/** The names that a shell or a program reads by itself, and the ones that hold a number, where a value is worked out as an expression. */
const READ_BY_ITSELF = new RegExp(
  '^(?:(?:BASH|ZSH|GIT|LD|DYLD|HIST|LC|PROMPT|RPROMPT|SPROMPT|COMP)\\w*|PS\\d|IFS|ENV|ZDOTDIR|SHELL|SHELLOPTS|HOME|PWD|OLDPWD|PATH|path|CDPATH|cdpath|FPATH|fpath|MANPATH|manpath|MAILPATH|mailpath|MODULE_PATH|module_path|'
  + 'EDITOR|VISUAL|PAGER|MANPAGER|BROWSER|LESSOPEN|LESSCLOSE|SSH_ASKPASS|SUDO_ASKPASS|REPLY|reply|OPTARG|OPTIND|OPTERR|argv|status|options|functions|aliases|commands|parameters|dirstack|\\w+_functions|'
  + 'RANDOM|SRANDOM|SECONDS|SHLVL|SAVEHIST|LINENO|COLUMNS|LINES|EPOCHSECONDS|EPOCHREALTIME|UID|EUID|GID|EGID|PPID|KEYTIMEOUT|LISTMAX|LOGCHECK|MAILCHECK|MAIL|FUNCNEST|FUNCNAME|TMOUT|TMPPREFIX|ERRNO|TRY_BLOCK_\\w+|DIRSTACKSIZE|BAUD|TTYIDLE|'
  + 'REPORTTIME|REPORTMEMORY|NULLCMD|READNULLCMD|TIMEFMT|TIMEFORMAT|WORDCHARS|STTY|ARGV0|psvar|fignore|FIGNORE|watch|WATCH|zsh_eval_context|GLOBIGNORE|POSIXLY_CORRECT|CHILD_MAX|IGNOREEOF|INPUTRC|EXECIGNORE|FCEDIT|_)$',
)
/** The commands that give a name a kind, so that a value given to it later is worked out. A part of a path (`/private/tmp`) is none of them. */
const GIVES_A_KIND = /(?<![\w./-])(?:declare|typeset|local|integer|float|readonly|export|private|nameref|let)(?![\w./-])/

/** Whether a line can give some name a kind, by which a value that is set is worked out. */
export const maySetAKind = (commands: readonly SimpleCommand[]): boolean => commands.some(({ words }) => words.some((word) => GIVES_A_KIND.test(word)))

/** A value that is taken as it is: plain characters and variables put in by their name or number alone, with nothing behind a name that a shell could take for more of it. */
const TAKEN_AS_IT_IS = /^(?:[\w./:,@%+=-]|\$\d(?![\w[:])|\$[A-Za-z_]\w*(?![\w[:])|\$\{(?:\d+|[A-Za-z_]\w*)\})*$/

const isPlainAssignment = (word: string): boolean => {
  const [, name, value = ''] = /^([A-Za-z_]\w*)\+?=(.*)$/s.exec(word) ?? []
  return name !== undefined && !READ_BY_ITSELF.test(name) && !LOADER_NAMES.has(name) && TAKEN_AS_IT_IS.test(value)
}

/** Whether the word at `index` only gives a variable a value: it and what stands in front of it are braces and such assignments, written in the line as they are. */
export function isOnlySet(words: readonly string[], index: number): boolean {
  return index < (SET_UP_TO.get(words) ?? 0) && isPlainAssignment(words[index] as string)
}
