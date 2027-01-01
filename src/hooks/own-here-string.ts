/**
 * What a `read` takes where a here-string of its own is all that can stand on its input, for two forms only: a text that is written out, and the variable of a loop over written words.
 * A loop is often given its input behind its end, so a `read` is taken to have what any command of the line is given; a `read` with its own text has no such need.
 *
 * It is told on the commands as they were read. Where text is put into a command (what a substitution prints, what a variable holds), the command keeps itself as it was.
 */
import { effective } from './command-reach.ts'
import { canRedefine } from './sed-expression.ts'
import type { SimpleCommand } from './shell-words.ts'

type Rewritten = SimpleCommand & { readonly asRead?: SimpleCommand }

const asRead = (command: Rewritten): SimpleCommand => command.asRead ?? command

/** A command with text put in it keeps the command as it was read. */
export const keptAsRead = (command: SimpleCommand) => (one: SimpleCommand): Rewritten => (one === command ? one : { ...one, asRead: asRead(command) })

/** What may stand in front of the `read` or of the head of a loop, and what may stand behind the `read`. */
const IN_FRONT = /^(?:do|then|else|\{|[A-Za-z_]\w*=.*)$/s
const BEHIND = /^(?:-r|[A-Za-z_]\w*)$/
/** A text that is what it says: nothing in it is put in, opened or matched by a shell. */
const WRITTEN_OUT = /^(?!=)[\w./ :,;|=@%+-]+$/
const VARIABLE = /^\$(?:([a-z]\w*)|\{([a-z]\w*)\})$/
/** The names in small letters that zsh gives a value by itself. */
const SET_BY_SHELL = new Set(['aliases', 'argv', 'cdpath', 'commands', 'fignore', 'fpath', 'functions', 'histchars', 'mailpath', 'manpath', 'match', 'mbegin', 'mend', 'module_path', 'options', 'path', 'pipestatus', 'prompt', 'psvar', 'reply', 'signals', 'status', 'watch'])
/** The commands of a shell that run a text later or one that is made when they run; and the programs that run one in a process of their own. */
const RUNS_A_TEXT = new Set(['emulate', 'eval', 'sched', 'trap'])
const RUNS_ONE_APART = new Set(['bash', 'dash', 'ksh', 'sh', 'xargs', 'zsh'])
/** The commands that give a variable a value, but for `read` and `for`. */
const SETS = new Set(['compset', 'coproc', 'declare', 'export', 'float', 'getln', 'getopts', 'integer', 'let', 'local', 'mapfile', 'pcre_match', 'print', 'printf', 'private', 'readarray', 'readonly', 'select', 'set', 'stat', 'strftime', 'syserror', 'sysopen', 'sysread', 'typeset', 'unset', 'vared', 'zargs', 'zcurses', 'zformat', 'zgetattr', 'zparseopts', 'zregexparse', 'zsocket', 'zstat', 'zstyle', 'ztcp'])
/** Fields are told apart by these signs whatever the line sets. */
const USUAL_SEPARATORS = /^IFS=[\s:,;|=]*$/
/** A parameter with anything but its name: flags, a name taken from a value, a value given where it stands. */
const MORE_THAN_A_NAME = /\$\{(?!(?:[A-Za-z_]\w*|\d+|[@*#?])\})/

const bare = (word: string): string => word.replace(/^[{(]+(?=.)/, '')

/** Whether the command is a plain `read` with a here-string of its own as all that its input is. */
function hasOwnText(command: SimpleCommand): boolean {
  const { words, inputs = [], redirects } = command
  const at = words.indexOf('read')
  if (at === -1 || !words.slice(0, at).every((word) => IN_FRONT.test(word)) || !words.slice(at + 1).every((word) => BEHIND.test(word))) return false
  return command.isStdinText === true && command.isInputCopied !== true && command.heredocs === undefined && inputs.length === 1 && redirects.length === 0
}

/** Whether the command may do something to a variable that the line does not show, or may read into one from elsewhere. */
function mayDoUnseen(command: SimpleCommand): boolean {
  const { words, redirects, inputs = [], heredocs = [] } = command
  const program = effective(words)[0] ?? ''
  if ([...words, ...redirects, ...inputs, ...heredocs].some((text) => MORE_THAN_A_NAME.test(text))) return true
  // The program is named by a value, a pattern or braces.
  if (/[$`*?{}[\]]/.test(program) && !['[', '[[', '{', '}'].includes(program)) return true
  if (RUNS_ONE_APART.has(program.slice(program.lastIndexOf('/') + 1))) return true
  if (words.some((word, at) => SETS.has(bare(word)) || RUNS_A_TEXT.has(bare(word)) || (bare(word) === 'wait' && words[at + 1]?.startsWith('-') === true))) return true
  if (words.some((word) => /(?<![$\w{])IFS(?!\w)/.test(word) && !USUAL_SEPARATORS.test(word))) return true
  return words.some((word) => bare(word) === 'read') && !hasOwnText(command)
}

/** Tells whether a word names the variable other than to take its value. */
function namingOf(name: string): (word: string) => boolean {
  const mentioned = new RegExp(`(?<!\\w)${name}(?!\\w)`)
  const taken = new RegExp(`\\$(?:${name}(?!\\w)|\\{${name}\\})`, 'g')
  return (word) => word.includes(name) && mentioned.test(word.replace(taken, ''))
}

/** Whether nothing in the line but a `read` with a text of its own names the variable, as one it reads into, other than to take its value. */
function isReadAlone(commands: readonly SimpleCommand[], name: string): boolean {
  const isNamed = namingOf(name)
  return !commands.some((command) => {
    const { words, redirects, inputs = [] } = command
    const others = hasOwnText(command) ? words.slice(0, words.indexOf('read')) : words
    // An option of letters alone names no variable: a builtin that takes a name attached to one is not let through.
    return [...others.filter((word) => !/^-[A-Za-z]+$/.test(word)), ...redirects, ...inputs].some(isNamed)
  })
}

/** The list of a loop over `name`, where the command is its head and every word of the list is written out. */
function listOfLoop(words: readonly string[], name: string): readonly string[] | null {
  const at = words.indexOf('for')
  if (at === -1 || !words.slice(0, at).every((word) => IN_FRONT.test(word)) || words[at + 1] !== name || words[at + 2] !== 'in') return null
  const list = words.slice(at + 3)
  return list.length > 0 && list.every((word) => WRITTEN_OUT.test(word)) ? list : null
}

/** The words the variable goes through, or null where anything in the line but the head of a loop over written words names it other than to take its value. */
function valuesOfLoop(commands: readonly SimpleCommand[], name: string): readonly string[] | null {
  const isNamed = namingOf(name)
  const values: string[] = []
  for (const { words, redirects, inputs = [] } of commands) {
    const list = listOfLoop(words, name)
    if (list === null && [...words, ...redirects, ...inputs].some(isNamed)) return null
    values.push(...(list ?? []))
  }
  return values.length === 0 ? null : values
}

/**
 * Tells, for a command of the line and its place, the texts that its `read` takes where its own here-string is all it can read; else null. What holds for the whole line is worked out
 * once, when it is first asked.
 */
export function ownHereStrings(read: readonly (readonly SimpleCommand[])[]): (command: SimpleCommand, place: number) => readonly string[] | null {
  let line: { readonly commands: readonly SimpleCommand[]; readonly isUnseen: boolean; readonly firstPipe: number } | null = null
  const written = new Map<string, readonly string[] | null>()
  return (command, place) => {
    const asWritten = asRead(command)
    if (!hasOwnText(asWritten)) return null
    if (line === null) {
      const commands = read.flatMap((readings) => readings.map(asRead))
      const firstPipe = read.findIndex((readings) => readings.some((one) => one.isPiped === true))
      line = { commands, isUnseen: canRedefine(commands) || commands.some(mayDoUnseen), firstPipe: firstPipe === -1 ? read.length : firstPipe }
    }
    // zsh reads a pipe along with an input of the command's own.
    if (line.isUnseen || line.firstPipe < place) return null
    const { commands } = line
    // What else gives such a variable a value is not followed, so the `read` is then taken to have what any command is given.
    const names = asWritten.words.slice(asWritten.words.indexOf('read') + 1).filter((word) => word !== '-r')
    if (!names.every((name) => isReadAlone(commands, name))) return null
    const [text = ''] = asWritten.inputs ?? []
    if (WRITTEN_OUT.test(text)) return [text]
    const [, plain, braced] = VARIABLE.exec(text) ?? []
    const name = plain ?? braced
    if (name === undefined || SET_BY_SHELL.has(name)) return null
    if (!written.has(name)) written.set(name, valuesOfLoop(line.commands, name))
    const values = written.get(name) ?? null
    return values === null ? null : [text, ...values]
  }
}
