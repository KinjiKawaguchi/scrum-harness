import { basename } from 'node:path'
import { effective, SHELLS } from './command-reach.ts'
import { homeWritten } from './folder-shorthands.ts'
import { heldBefore, setsAWay, withHomeNamed, withWaysNamed } from './home-values.ts'
import { checkTime, OutOfTime } from './judging-time.ts'
import { withoutEnd, withoutStart, withReplaced } from './shell-patterns.ts'
import { keptAsRead, ownHereStrings } from './own-here-string.ts'
import { textsPrinted } from './shell-escapes.ts'
import type { SimpleCommand } from './shell-words.ts'
import { toolOf } from './tool-names.ts'

/**
 * What the line itself shows of its variables and of its substitutions: the text a variable is set to (an assignment, a list, a loop, `set --`, `read`, `printf -v`, a default in
 * `${x:-…}`) and the text that `$(echo …)` prints. Each is written in the place where it is used, so that the path it makes is judged as one that is written out. A variable may be
 * set to several texts: the command is then read once with each. What the line does not show (a file, the environment, another program's output) stays as it is.
 */

type Values = ReadonlyMap<string, readonly string[]>

/** The most readings of one word or one command, and the most characters of one: a line past them is refused, since it cannot be judged in the time a hook has. */
const MOST_READINGS = 2000
const MOST_CHARACTERS = 20_000
/** The most variables that are put in one word, one after the other: past it the rest stays as it is written. */
const MOST_STEPS = 256
/** The most earlier texts of a variable that a new one is made of: the newest ones. */
const MOST_EARLIER = 64

const MARK = '$()'
/** A variable, plain or in braces, with an element of a list or a default behind its name (in zsh the name may be left out, or be another expansion); and in zsh the name of one behind a tilde. */
const VARIABLE = /\$(?:([A-Za-z_]\w*|[0-9@*])|\{(?:\(([^)]{0,64})\)|(!))?(\$\{[^{}]*\}|\$[A-Za-z_]\w*|\$\(\)|[A-Za-z_]\w*|\d+|[@*]|)(?:\[[^\]]{0,64}\])?(?:(:?[-=+]|[%#/:^,])([^{}]*))?\})|^~([A-Za-z_]\w*)(?=\/|$)/g
const DEFAULT = /\$\{([A-Za-z_]\w*):{0,2}=([^{}]*)\}/g
const ASSIGNMENT = /^([A-Za-z_]\w*)(?:\[[^\]]*\])?(\+?)=(.*)$/s

const unique = (all: readonly string[]): readonly string[] => [...new Set(all)]
const within = <T>(all: readonly T[]): readonly T[] => {
  if (all.length > MOST_READINGS) throw new OutOfTime()
  return all
}

const mayStandForMore = (word: string): boolean => word.includes('$') || /^~\w/.test(word)

/** The readings of a word: `stepOf` gives the word with one of its parts replaced, in each way there is, or null when none is left. */
function readingsOf(word: string, stepOf: (word: string) => readonly string[] | null): readonly string[] {
  if (!mayStandForMore(word)) return [word]
  const done = new Set<string>()
  let open: readonly string[] = [word]
  for (let step = 0; step < MOST_STEPS && open.length > 0; step += 1) {
    checkTime()
    open = unique(open.flatMap((one) => {
      const next = one.length > MOST_CHARACTERS ? null : stepOf(one)
      if (next === null) done.add(one)
      return next ?? []
    }))
    within([...done, ...open])
  }
  return [...done, ...open]
}

/** A home folder that a value starts with is written out: in the middle of a word no shorthand would be read any more. */
const put = (word: string, at: number, length: number, options: readonly string[]): readonly string[] => options.map((option) => `${word.slice(0, at)}${at === 0 ? option : homeWritten(option)}${word.slice(at + length)}`)

const withoutEndOf = (text: string, isCut: (sign: string) => boolean): string => {
  let end = text.length
  while (end > 0 && isCut(text[end - 1] as string)) end -= 1
  return text.slice(0, end)
}
const withoutSlashes = (path: string): string => withoutEndOf(path, (sign) => sign === '/')
const folderOf = (path: string): string => (path.includes('/') ? withoutSlashes(withoutEndOf(withoutSlashes(path), (sign) => sign !== '/')) : path)

/** What `:2:5` leaves of a value (a part by its place), and in zsh `:h` and `:t` (the folder, the last name). */
function partOf(value: string, operation: string): string {
  if (/^(?::[ht])+$/.test(operation)) return operation.slice(1).split(':').reduce((path, letter) => (letter === 'h' ? folderOf(path) : basename(path)), value)
  const [, from, length] = /^:\s*(-?\d+)(?::\s*(-?\d+))?$/.exec(operation) ?? []
  if (from === undefined) return value
  const rest = value.slice(Number(from))
  return length === undefined ? rest : rest.slice(0, Number(length))
}

/**
 * What an operation in the braces leaves of a value: without an end (`%x`), without a start (`#x`), with a part put in the place of another (`/x/y`; `/#x/y` at the start alone, `/%x/y` at the
 * end), a part by its place (`:1`), or, for any other, the whole value. With `:1` a list keeps some of its texts whole, so the whole one is there too.
 */
function leftOf(value: string, operation: string): readonly string[] {
  if (operation.startsWith(':')) return [value, partOf(value, operation)]
  const [, signs = '', pattern = ''] = /^(%%?|##?)([\s\S]*)$/.exec(operation) ?? []
  if (signs !== '') return [(signs.startsWith('#') ? withoutStart : withoutEnd)(value, pattern, signs.length === 2)]
  const [, isEach, from = '', to = ''] = /^\/(\/?)((?:\\.|[^/])*)\/?([\s\S]*)$/.exec(operation) ?? []
  const searched = from.replace(/\\(.)/g, '$1')
  const place = isEach === '' ? /^[#%]/.exec(from)?.[0] : undefined
  if (searched === '') return [value]
  if (place === undefined) return [withReplaced(value, searched, to, isEach !== '')]
  const left = (place === '#' ? withoutStart : withoutEnd)(value, searched.slice(1), true)
  return [left === value && searched.length > 1 ? value : place === '#' ? `${to}${left}` : `${left}${to}`]
}

const holds = (value: string, name: string): boolean => [...value.matchAll(/\$\{?([A-Za-z_]\w*|[0-9@*])/g)].some(([, held]) => held === name)

/** What one variable stands for as far as the line shows it, or null. A text that holds the variable itself (`PATH=a:$PATH`) says nothing new. */
function optionsOf(match: RegExpExecArray, values: Values): readonly string[] | null {
  const [, bare, flags, points, braced, operation, behind, tilde] = match
  const name = (bare ?? braced ?? tilde) as string
  // `${!x}`, and in zsh `${(P)x}`, stands for the variable whose name is in `x`.
  const held = points === undefined && flags?.includes('P') !== true ? [name] : (values.get(name) ?? [])
  // An expansion in the place of the name is opened by one step (or stays as it is), and not the text of a value: a value can hold itself.
  const known = held.flatMap((one) => one === name && one.startsWith('$') ? (withOneVariable(one, values) ?? [one]) : (values.get(one) ?? [])).filter((value) => !holds(value, name) && (tilde === undefined || value.startsWith('/') || value.startsWith('~')))
  const isDefault = operation !== undefined && /[-=+]$/.test(operation)
  const all = operation === undefined ? known : !isDefault ? known.flatMap((value) => leftOf(value, `${operation}${behind}`)) : operation.endsWith('+') ? [behind as string] : [...known, behind as string]
  // What is put in the place of a part of a value stands in the line, also where the value does not.
  if (all.length === 0 && operation === '/') return [REPLACEMENT.exec(behind as string)?.[1] ?? '']
  return all.length === 0 ? null : all
}

/** What stands behind the pattern of `${x/pattern/text}`, from behind the first slash on. */
const REPLACEMENT = /^\/?(?:\\.|[^/])*\/([\s\S]*)$/
/** What the line does not show of a word, with more of a path behind it. A name is taken whole, since the end of one is no path. Of more digits than one, bash takes the first for the name and zsh takes all: both are asked for. */
const NOT_SHOWN = [/\$(?:\(\)|\{(?:\([^)]*\))?(\w*)[^{}]*\}|([A-Za-z_]\w*(?!\w)|[0-9@*!]))(?=.*\w)/gs, /\$(?:\(\)|\{(?:\([^)]*\))?(\w*)[^{}]*\}|([A-Za-z_]\w*(?!\w)|[0-9]+|[@*!]))(?=.*\w)/gs]
/** The variables that the guard knows the value of. */
const KNOWN = new Set(['HOME', 'TMPDIR', 'PWD', 'OLDPWD', 'DIRSTACK', 'dirstack', 'SCRUM_STATE_DIR'])

const staysWritten = ([, bare, , , braced, operation]: RegExpExecArray, values: Values): boolean => KNOWN.has(bare ?? braced ?? '') || (operation === '/' && !values.has(braced ?? ''))

/** The readings of a word with the values of the line in it: also with the places as they are written that the rules on paths know more of than the line shows. */
function shownIn(word: string, values: Values): readonly string[] {
  const all = readingsOf(word, (one) => withOneVariable(one, values))
  const kept = [...word.matchAll(VARIABLE)].some((match) => staysWritten(match, values)) ? unique([...all, ...readingsOf(word, (one) => withOneVariable(one, values, true))]) : all
  // A tilde, also one in the text of a variable, stays as it is written too: it is the home folder from before the line, or of a command that the line does not set the variable for.
  return unique(kept.flatMap((one) => [one, ...readingsOf(withHomeNamed(one, values) ?? one, (part) => withOneVariable(part, values))]))
}

/** The reading of a word as it is, and with nothing in the place of what the line does not show: a variable that is not set leaves the path behind it whole. */
function withNothing(word: string): readonly string[] {
  return unique([word, ...NOT_SHOWN.map((places) => word.replace(places, (written, braced: string | undefined, plain: string | undefined) => (KNOWN.has(braced ?? plain ?? '') ? written : '')))])
}

/** `isKept`: what the guard knows of itself (`$HOME`, `$PWD`) and what is put in a value that the line does not show stay as they are written. */
function withOneVariable(word: string, values: Values, isKept = false): readonly string[] | null {
  for (const match of word.matchAll(VARIABLE)) {
    if (isKept && staysWritten(match, values)) continue
    const options = optionsOf(match, values)
    if (options === null) continue
    // One variable holds one text at a time: every place of the word that is written the same way gets the same one.
    const [written] = match
    const isWhole = written.startsWith('${') || /^\$[0-9@*]$/.test(written)
    return options.flatMap((option) => put(word, match.index, written.length, [option]).map((one) => (isWhole ? one.replaceAll(written, () => homeWritten(option)) : one.replace(new RegExp(`${written.replace(/^[$~]/, '\\$&')}(?!\\w)`, 'g'), () => homeWritten(option)))))
  }
  return null
}

/** The command with each place read in every way it has: as many commands as the place with the most, each place taking its own in turn. A reading that the shell splits is several words. */
function commandsOf(command: SimpleCommand, read: (word: string) => readonly string[], isSplit: boolean): readonly SimpleCommand[] {
  const isExpanding = (at: number): boolean => command.expanding?.includes(at) === true
  const splitOf = (word: string, at: number): readonly (readonly string[])[] => {
    const readings = read(word)
    if (!isSplit || !isExpanding(at) || (readings.length === 1 && readings[0] === word)) return readings.map((one) => [one])
    return readings.flatMap((one) => (/\s/.test(one) ? [one.trim().split(/\s+/), [one]] : [[one]]))
  }
  const words = command.words.map(splitOf)
  const redirects = command.redirects.map(read)
  const inputs = (command.inputs ?? []).map(read)
  const count = within(Array.from({ length: Math.max(1, ...[...words, ...redirects, ...inputs].map((all) => all.length)) })).length
  if (count === 1 && [...words.map((all) => all[0]?.length === 1 ? all[0][0] : null), ...redirects.map((all) => all[0]), ...inputs.map((all) => all[0])].every((one, at) => one === [...command.words, ...command.redirects, ...(command.inputs ?? [])][at])) return [command]
  return Array.from({ length: count }, (_, turn) => {
    const chosen = words.map((all) => all[turn % all.length] as readonly string[])
    const places = chosen.flatMap((some, at) => some.map(() => at))
    return {
      ...command,
      words: chosen.flat(),
      redirects: redirects.map((all) => all[turn % all.length] as string),
      ...(command.inputs === undefined ? {} : { inputs: inputs.map((all) => all[turn % all.length] as string) }),
      ...(command.expanding === undefined ? {} : { expanding: places.flatMap((at, index) => (isExpanding(at) ? [index] : [])) }),
    }
  })
}

const PRINTS_ITS_WORDS = new Set(['echo', 'print'])
const PRINTS_A_PATH = new Set(['realpath', 'grealpath', 'readlink', 'greadlink', 'ls'])
const withoutOptions = (words: readonly string[]): readonly string[] => words.slice(Math.max(0, words.findIndex((word) => !/^-[A-Za-z-]/.test(word))))

/** A substitution leaves out the newlines at the end, written as `\n` in a format or not. */
function withoutNewlines(text: string): string {
  let left = text.trimEnd()
  while (left.endsWith('\\n')) left = left.slice(0, -2).trimEnd()
  return left
}

/** What a command prints, as far as its words show it. */
export function printedBy({ words: written, inputs, heredocs }: SimpleCommand): readonly string[] {
  const words = effective(written)
  const name = basename(words[0] ?? '')
  const rest = words[1] === '-v' ? words.slice(3) : withoutOptions(words.slice(1))
  if (PRINTS_ITS_WORDS.has(name)) return textsPrinted(rest.join(' '))
  if (PRINTS_A_PATH.has(name)) return rest
  if (name === 'dirname') return rest.map(folderOf)
  if (name === 'basename') return rest.map((path) => basename(path))
  if (name === 'cat') return [...(inputs ?? []), ...(heredocs ?? []).map((text) => text.trim())]
  if (name !== 'printf') return []
  const [format = '', ...texts] = rest
  const holes = Math.max(1, format.split(/%[sbq]/).length - 1)
  return unique(Array.from({ length: Math.min(MOST_READINGS, Math.max(1, Math.ceil(texts.length / holes))) }, (_, turn) => {
    let at = turn * holes
    checkTime()
    return textsPrinted(withoutNewlines(format.replace(/%[sbq]/g, () => texts[at++] ?? ''))).map(withoutNewlines)
  }).flat())
}

const scopeOf = (command: SimpleCommand | undefined): readonly string[] => command?.scope ?? []
const isBelow = (inner: readonly string[], outer: readonly string[]): boolean => inner.length > outer.length && outer.every((one, at) => inner[at] === one)

/** The option of `xargs` that names the text it puts its input in the place of. */
const PLACE_OF_INPUT = /^-[IJ]/

/** `xargs -I name` with what the command in front of it prints in the place of the name. */
function withInputPut(command: SimpleCommand, before: readonly SimpleCommand[]): readonly SimpleCommand[] {
  const at = command.words.findIndex((word) => PLACE_OF_INPUT.test(word))
  if (at === -1 || !command.words.slice(0, at).some((word) => toolOf(word) === 'xargs')) return [command]
  const written = command.words[at] as string
  const name = written.length > 2 ? written.slice(2) : (command.words[at + 1] ?? '')
  const printed = name === '' ? [] : before.flatMap(printedBy).flatMap((text) => text.split('\n'))
  return printed.length === 0 ? [command] : printed.map((text) => ({ ...command, words: command.words.map((word, index) => (index > at + 1 ? word.replaceAll(name, () => text) : word)) }))
}

/** The commands with what the substitutions in their words print in place of the mark: the commands of a substitution stand in front of the one it is in. */
function withPrintedText(commands: readonly SimpleCommand[]): readonly (readonly SimpleCommand[])[] {
  const shown: (readonly SimpleCommand[])[] = []
  for (const [at, command] of commands.entries()) {
    const printed: string[] = []
    if ([...command.words, ...command.redirects, ...(command.inputs ?? [])].some((word) => word.includes(MARK))) {
      const inside: SimpleCommand[] = []
      const scope = scopeOf(command)
      // All words of a list stand behind the commands that it was cut into, each with its substitutions in front.
      const isOfList = (one: readonly string[]): boolean => command.fills !== undefined && one.at(-1) === scope.at(-1)
      for (let before = at - 1; before >= 0; before -= 1) {
        const of = scopeOf(commands[before])
        if (isBelow(of, scope)) inside.push(...(shown[before] as readonly SimpleCommand[]))
        else if (!isOfList(of)) break
      }
      printed.push(...inside.flatMap(printedBy))
      // `$(cd dir && pwd)` prints the folder it goes to.
      if (inside.some(({ words }) => words.includes('pwd'))) printed.push(...inside.filter(({ words }) => words.includes('cd')).flatMap(({ words }) => withoutOptions(words.slice(words.indexOf('cd') + 1))))
    }
    const options = within(unique(printed))
    const stepOf = (word: string): readonly string[] | null => (options.length === 0 || !word.includes(MARK) ? null : put(word, word.indexOf(MARK), MARK.length, options.map((one) => one.replaceAll(MARK, ''))))
    shown.push(commandsOf(command, (word) => readingsOf(word, stepOf), false).flatMap((one) => withInputPut(one, shown[at - 1] ?? [])).map(keptAsRead(command)))
  }
  return shown
}

/** The texts that an assignment gives a variable: with `+=`, or where the text holds the variable itself (`x=$x/b`), one with each text it had before. */
function textsSet(name: string, isAdded: boolean, text: string, values: Values): readonly string[] {
  const earlier = [...heldBefore(name), ...(values.get(name) ?? [])].filter((one) => !holds(one, name) && one.length * text.length <= MOST_CHARACTERS).slice(-MOST_EARLIER)
  if (isAdded) return [text, ...earlier.map((one) => `${one}${text}`)]
  if (earlier.length === 0 || !holds(text, name)) return [text]
  return earlier.flatMap((one) => readingsOf(text, (word) => withOneVariable(word, new Map([[name, [one]]]))))
}

const LOOPS = new Set(['for', 'foreach', 'select'])

/**
 * The variables of a loop, and where their values stand: `words` behind `in`, or `isGrouped` for a list in parentheses, which is a group of its own behind the command (the reader
 * leaves `()` for it in the words). zsh takes several variables. The first word behind the loop's is one of them, whatever it is (`for in in a`).
 */
function headOfLoop(words: readonly string[]): { readonly names: readonly string[]; readonly words: readonly string[]; readonly isGrouped: boolean } | null {
  const loop = words.findIndex((word) => LOOPS.has(word))
  if (loop === -1 || words[loop + 1] === undefined) return null
  const end = words.findIndex((word, at) => at > loop + 1 && (word === 'in' || word === '()'))
  const names = words.slice(loop + 1, end === -1 ? words.length : end)
  return { names, words: words[end] === 'in' ? words.slice(end + 1) : [], isGrouped: words[end] === '()' }
}

/** The commands of the group that stands behind the command at `at`, whose words are those of a list, or none: its lines are commands of the group, as are those of a group in it (a pattern of zsh), and not what a substitution in it runs. What the reader adds for all of the list says its words again. */
function groupBehind(commands: readonly (readonly SimpleCommand[])[], at: number): readonly SimpleCommand[] {
  const outer = scopeOf(commands[at]?.[0])
  const next = scopeOf(commands[at + 1]?.[0])
  const group = next.slice(0, outer.length + 1)
  if (!isBelow(next, outer) || group.at(-1)?.endsWith('g') !== true) return []
  const behind = commands.slice(at + 1)
  const end = behind.findIndex(([one]) => !group.every((part, place) => scopeOf(one)[place] === part))
  return (end === -1 ? behind : behind.slice(0, end)).filter(([one]) => one?.fills === undefined && scopeOf(one).slice(group.length).every((part) => part.endsWith('g'))).flat()
}

/** A word that stays one word, whatever the shell does with it. */
const isOneWord = (word: string): boolean => !/[$`*?[\](){}~^#]/.test(word)

/** Whether a substitution stands in the words of a loop at `at`, whose list stands behind that command (`isBehind`: a group, or `in` on its own line) or in it. What it prints may stand in the list as one word, which the shell cuts into several, or drops. */
function hasPrintedWords(commands: readonly (readonly SimpleCommand[])[], at: number, isBehind: boolean): boolean {
  const outer = scopeOf(commands[at]?.[0])
  // The reader puts the commands of a substitution in front of the command that they stand in.
  const near = isBehind ? commands.slice(at + 1) : commands.slice(0, at).reverse()
  const end = near.findIndex(([one]) => !isBelow(scopeOf(one), outer))
  return (end === -1 ? near : near.slice(0, end)).some(([one]) => scopeOf(one).slice(outer.length).some((part) => !part.endsWith('g')))
}

/** What each variable of a loop gets of the list: with several of them every word in turn, or any word where the list may become more words or fewer, or where the reader has other words than the shell (`isCut`). */
function sharesOf(names: readonly string[], list: readonly string[], isCut: boolean): readonly (readonly string[])[] {
  const isByPlace = !isCut && list.every(isOneWord) && names.every((name) => /^\w+$/.test(name))
  return names.map((_, place) => (isByPlace ? list.filter((_, at) => at % names.length === place) : list))
}
/** What `read` may take for the end of a field: spaces, and the signs that lines set `IFS` to. */
const BETWEEN_FIELDS = /[\s:,;|=]+/
const READS = new Set(['read', 'mapfile', 'readarray'])

/** The texts the line sets each variable to, in any order: a loop, a function or a trap may use one in front of where it is set. The words behind a call of one of `functions` are `$1` and so on. */
function valuesSet(read: readonly (readonly SimpleCommand[])[], functions: ReadonlySet<string> = new Set(), process?: string): Values {
  // What a tool runs in a process of its own is set for that process alone: it sees what the line sets too.
  const commands = read.map((readings) => readings.filter((one) => one.isApart === undefined || one.isApart === process))
  const values = new Map<string, readonly string[]>()
  const add = (name: string, texts: readonly string[]): void => void values.set(name, within(unique([...(values.get(name) ?? []), ...texts])))
  const setsNamed = (names: readonly string[], texts: readonly string[]): void => names.forEach((name) => add(name, texts.flatMap((text) => [...text.split('\n'), ...text.split(BETWEEN_FIELDS)]).filter((text) => text !== '')))
  // A loop is given its input behind its end (`done <<< …`), so what any command of the line is given is what a `read` may take.
  const isShifted = commands.flat().some(({ words }) => words.includes('shift'))
  // After a `shift` a word is found under a lower number.
  const setsPlaces = (texts: readonly string[], first: number): void => texts.forEach((word, index) => [...(isShifted ? Array.from({ length: Math.min(index, MOST_EARLIER) }, (_, lower) => `${lower + first}`) : []), `${index + first}`, '@', '*'].forEach((one) => add(one, [word])))
  // Without `-r`, `read` takes a backslash out and keeps what stands behind it.
  const texts = unique(commands.flat().flatMap(({ inputs, heredocs }) => [...(inputs ?? []), ...(heredocs ?? [])]).flatMap((text) => [text, text.replace(/\\([\s\S])/g, '$1')]))
  const ownOf = ownHereStrings(commands)
  for (const [at, readings] of commands.entries()) for (const command of readings) {
    checkTime()
    const { words } = command
    for (const word of [...words, ...command.redirects, ...(command.inputs ?? [])]) {
      const [, name, appends, text] = ASSIGNMENT.exec(word) ?? []
      if (name !== undefined) add(name, textsSet(name, appends === '+', text as string, values))
      for (const [, defaulted, text] of word.matchAll(DEFAULT)) add(defaulted as string, [text as string])
    }
    const head = headOfLoop(words)
    if (head !== null) {
      // `in` may stand on a line of its own, where the reader starts another command.
      const next = (commands.slice(at + 1).find(([one]) => !isBelow(scopeOf(one), scopeOf(command))) ?? []).filter((one) => one.words[0] === 'in').flatMap((one) => one.words.slice(1))
      const group = head.isGrouped ? groupBehind(commands, at) : []
      const list = head.isGrouped ? group.flatMap((one) => one.words) : head.words.length > 0 ? head.words : next
      // The reader cuts a word at a group in it (`(a|b)/c`).
      const isCut = group.some((one) => scopeOf(one).length > scopeOf(command).length + 1) || hasPrintedWords(commands, at, head.isGrouped || head.words.length === 0)
      const shares = sharesOf(head.names, list, isCut)
      head.names.forEach((one, place) => add(one, shares[place] as readonly string[]))
    }
    // The words of a list (`x=(…)`) are a group of their own behind the command.
    const assigned = /^([A-Za-z_]\w*)\+?=$/.exec(words.at(-1) ?? '')?.[1]
    if (assigned !== undefined) add(assigned, groupBehind(commands, at).flatMap((one) => one.words).map((word) => word.replace(/^\[[^\]]*\]=/, '')))
    const run = effective(words)
    const name = basename(run[0] ?? '')
    if (name === 'set') setsPlaces(withoutOptions(run.slice(1)), 1)
    if (functions.has(run[0] ?? '')) setsPlaces(run.slice(1), 1)
    // What stands behind the string of a shell is `$0`, `$1` and so on in it.
    const string = SHELLS.has(name) ? run.findIndex((word) => /^-[A-Za-z]*c[A-Za-z]*$/.test(word)) + 1 : 0
    if (string > 0) setsPlaces(run.slice(string + 1), 0)
    if ((name === 'printf' || name === 'print') && run[1] === '-v') add(run[2] ?? '', printedBy(command))
    if (READS.has(name) || words.includes('read')) {
      const named = words.slice(words.findIndex((word) => READS.has(basename(word))) + 1).filter((word) => /^[A-Za-z_]\w*$/.test(word))
      const own = ownOf(command, at)
      setsNamed(named.length === 0 ? ['REPLY'] : named, [...(own ?? texts), ...(commands[at - 1] ?? []).flatMap(printedBy)])
    }
  }
  return values
}

/** What a line shows of one variable, as the readings of `${name}` (which stays where the line does not set it), and the texts that it prints or puts on an input. */
export function shownByLine(commands: readonly SimpleCommand[], functions?: ReadonlySet<string>, process?: string): { readonly textsOf: (name: string) => readonly string[]; readonly onInputs: () => readonly string[] } {
  let values: Values | null = null
  let onInputs: readonly string[] | null = null
  return {
    textsOf: (name) => shownIn(`\${${name}}`, (values ??= valuesSet(withPrintedText(commands), functions, process))),
    onInputs: () => (onInputs ??= unique(commands.flatMap((command) => [...(command.heredocs ?? []), ...(command.inputs ?? []), ...printedBy(command)]))),
  }
}

/** A command of a line with the shown texts in it; and where it has more readings than one, which of them it is: the readings do not run one after the other. */
export type ShownCommand = SimpleCommand & { readonly reading?: number }

/** The commands with what the line shows of its variables and its substitutions written out, or null when it shows nothing of them. */
function withValuesShown(commands: readonly SimpleCommand[]): readonly ShownCommand[] | null {
  if (!setsAWay(commands) && !commands.some(({ words, redirects, inputs }) => [...words, ...redirects, ...(inputs ?? [])].some((word) => mayStandForMore(word) || PLACE_OF_INPUT.test(word)))) return null
  const printed = withPrintedText(commands)
  const read = new Map<string | undefined, Values>()
  const valuesOf = (process: string | undefined): Values => read.get(process) ?? (read.set(process, valuesSet(printed, undefined, process)).get(process) as Values)
  const shown = printed.map((readings, at) => readings.flatMap((command) => withWaysNamed(command, effective(command.words), valuesOf(command.isApart))).flatMap((command) => commandsOf(command, (word) => unique(shownIn(word, valuesOf(command.isApart)).flatMap(withNothing)), true)).map(keptAsRead(commands[at] as SimpleCommand)))
  if (shown.every((readings, at) => readings.length === 1 && readings[0] === commands[at])) return null
  return shown.flatMap((readings) => (readings.length === 1 ? readings : readings.map((command, reading): ShownCommand => ({ ...command, reading }))))
}

/** The first reason that a reading of the line gives: the line as it is written, and with what it shows of its variables and substitutions written out. Either of them can refuse it; the second is asked for the paths alone, since the rules on what a name runs know the variables of the line themselves. */
export function inShownReading(commands: readonly SimpleCommand[], reasonOf: (commands: readonly ShownCommand[], isShown: boolean) => string | null): string | null {
  const reason = reasonOf(commands, false)
  const shown = reason === null ? withValuesShown(commands) : null
  return shown === null ? reason : reasonOf(shown, true)
}
