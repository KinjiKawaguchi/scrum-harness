import type { Language } from './opens-otherwise.ts'

/**
 * Whether code calls a name that it sets itself. A name of the list of what reads says nothing any more once the code puts something else in it: `read` may then be any function. Only a function
 * that the code writes out is fine there, since its body is judged with the rest.
 */

/** The languages in which a name that is called can be one that was set, and which set it by an equals sign: R has arrows for it, and the others mark their variables with a sign. */
const HAS_PLAIN_NAMES: ReadonlySet<Language> = new Set(['python', 'node', 'ruby'])

const TOKEN = /[\w$]+|=>|:=|[=!<>]==?|\.\.\.|\n|[^\s\w$]/g
const isName = (token: string | undefined): token is string => token !== undefined && /^[A-Za-z_$][\w$]*$/.test(token)
const OPENS = new Set(['(', '[', '{'])
const CLOSES = new Set([')', ']', '}'])
/** Behind these a parenthesis holds a condition, no names to set. */
const CONDITIONS = new Set(['if', 'while', 'switch', 'elif'])
const OPERATORS = new Set(['+', '-', '*', '/', '%', '|', '&', '^', '?', '<', '>', '@'])
/** Modules whose parts keep their names when they are taken out of them. */
const MODULES = new Set(['fs', 'path', 'os'])

/** The words that declare what is behind them. */
const DECLARES = new Set(['const', 'let', 'var'])
/** The words of python that start a line whose own command may stand behind a colon. */
const LEADS = new Set(['if', 'elif', 'else', 'for', 'while', 'with', 'try', 'except', 'finally', 'class', 'def'])

/** The code as tokens, with the place of the bracket that belongs to each bracket: one that has none belongs to the end of the code, or to its start. */
type Read = { readonly tokens: readonly string[]; readonly pairs: ReadonlyMap<number, number>; readonly isPython: boolean }

function pairsOf(tokens: readonly string[]): ReadonlyMap<number, number> {
  const pairs = new Map<number, number>()
  const open: number[] = []
  for (const [at, token] of tokens.entries()) {
    if (OPENS.has(token)) open.push(at)
    else if (CLOSES.has(token)) {
      const from = open.pop() ?? -1
      pairs.set(at, from)
      if (from >= 0) pairs.set(from, at)
    }
  }
  for (const at of open) pairs.set(at, tokens.length)
  return pairs
}
const otherEnd = ({ pairs }: Read, at: number): number => pairs.get(at) ?? at

/** The names that a list of targets or of parameters sets: not one that is called there or whose part is taken, nor what a parameter is given when nothing else is, nor the kind of one in python. */
function namesIn({ tokens, isPython }: Read, from: number, to: number): readonly string[] {
  return tokens.slice(from, to).filter((token, index) => {
    // What stands in front of the list is no part of it.
    const front = index === 0 ? undefined : tokens[from + index - 1]
    const behind = tokens[from + index + 1]
    return isName(token) && behind !== '(' && behind !== '.' && front !== '.' && front !== '=' && !(isPython && front === ':')
  })
}

/** The place where the targets of the assignment at `at` start. In python one that stands in brackets sets one name: the others there are arguments. */
function startOfTargets(read: Read, at: number): number {
  let place = at - 1
  let comma = -1
  let colon = -1
  while (place >= 0) {
    const token = read.tokens[place] as string
    if (CLOSES.has(token)) place = otherEnd(read, place) - 1
    else if (OPENS.has(token)) return (read.isPython && comma !== -1 ? comma : place) + 1
    else if (token === ';' || token === '\n' || token === '=' || token === '=>') break
    else {
      if (token === ',' && comma === -1) comma = place
      if (token === ':' && colon === -1) colon = place
      place -= 1
    }
  }
  return (read.isPython && colon !== -1 && LEADS.has(read.tokens[place + 1] ?? '') ? colon : place) + 1
}

/** Whether a function is written out from `at` on: an arrow or a lambda. */
function isFunctionAt(read: Read, at: number): boolean {
  const { tokens } = read
  const from = tokens[at] === 'async' ? at + 1 : at
  if (tokens[from] === 'lambda') return true
  return tokens[from] === '(' ? tokens[otherEnd(read, from) + 1] === '=>' : isName(tokens[from]) && tokens[from + 1] === '=>'
}

/** Whether what is taken apart from `at` on is a module, whole: its parts are what their names say. */
function isModuleAt(read: Read, at: number): boolean {
  const { tokens } = read
  const isEnd = (place: number): boolean => [undefined, ';', '\n', ','].includes(tokens[place])
  if (tokens[at] !== 'require') return MODULES.has(tokens[at] ?? '') && isEnd(at + 1)
  const behind = otherEnd(read, at + 1) + 1
  return isEnd(behind) || (tokens[behind] === '.' && tokens[behind + 1] === 'promises' && isEnd(behind + 2))
}

/** The names that the assignment at `at` sets to something else than a function of the code, or than a part of a module by its own name. */
function setAt(read: Read, at: number): readonly string[] {
  const { tokens, isPython } = read
  const from = startOfTargets(read, at)
  const targets = tokens.slice(from, at).filter((token) => !DECLARES.has(token))
  const isPlainList = targets[0] === '{' && targets.at(-1) === '}' && targets.slice(1, -1).every((token) => isName(token) || token === ',')
  if ((targets.length === 1 && isFunctionAt(read, at + 1)) || (isPlainList && isModuleAt(read, at + 1))) return []
  // What is behind a value in brackets says which part of it is set, and sets no name.
  const isPart = (place: number): boolean => tokens[place] === '[' && place > from && (CLOSES.has(tokens[place - 1] ?? '') || (isName(tokens[place - 1]) && !DECLARES.has(tokens[place - 1] ?? '')))
  const names: string[] = []
  for (let place = from, start = from; place <= at; place += 1) {
    if (place < at && !isPart(place)) continue
    names.push(...namesIn(read, start, place))
    place = place < at ? otherEnd(read, place) : place
    start = place
  }
  const operator = [1, 2, 3].findIndex((behind) => !OPERATORS.has(tokens[at - behind] ?? ''))
  // A part that is set of an object may be a name of the whole program.
  const parts = isPython ? [] : tokens.slice(from, at).filter((token, index) => tokens[from + index - 1] === '.' && isName(token) && from + index === at - 1 - operator)
  return [...names, ...parts]
}

/** The names that stand for what a function, a loop, an import or a failure gives. */
function givenAt(read: Read, at: number): readonly string[] {
  const { tokens } = read
  const token = tokens[at]
  const next = tokens[at + 1]
  const until = (isEnd: (one: string) => boolean): number => {
    const found = tokens.slice(at + 1, at + 200).findIndex(isEnd)
    return found === -1 ? at + 1 : at + 1 + found
  }
  const group = (open: number): readonly string[] => (tokens[open] === '(' ? namesIn(read, open + 1, otherEnd(read, open)) : [])
  if (token === 'function' || token === 'def' || token === 'catch') return group(tokens.indexOf('(', at))
  if (token === 'for') return namesIn(read, at + 1, until((one) => one === 'in' || one === 'of'))
  if (token === 'lambda') return namesIn(read, at + 1, until((one) => one === ':'))
  if (token === 'as') return next === '(' ? group(at + 1) : isName(next) ? [next] : []
  if (token === 'class') return isName(next) ? [next] : []
  if (token === '=>') return tokens[at - 1] === ')' ? group(otherEnd(read, at - 1)) : isName(tokens[at - 1]) ? [tokens[at - 1] as string] : []
  if (token === '|') return namesIn(read, at + 1, until((one) => one === '|' || one === '\n'))
  // The parameters of a function that is a part of an object: `{ get(read) { … } }`.
  if (token === ')' && next === '{') {
    const open = otherEnd(read, at)
    return CONDITIONS.has(tokens[open - 1] ?? '') ? [] : group(open)
  }
  return []
}

/** The names that R code sets, by its arrows or an equals sign, to anything but a function it writes out, and those that a loop or a function gives. */
const setInR = (bare: string): readonly string[] => [
  ...[...bare.matchAll(/(?<![\w.])([\w.]+)\s*(?:<<?-|=(?!=))(?!\s*(?:function\b|\\\())/g), ...bare.matchAll(/->>?\s*([\w.]+)/g), ...bare.matchAll(/\bfor\s*\(\s*([\w.]+)/g)].map(([, name = '']) => name),
  ...[...bare.matchAll(/(?:\bfunction|\\)\s*\(([^()]*)\)/g)].flatMap(([, given = '']) => given.match(/[\w.]+/g) ?? []),
]

/** Whether code calls, or makes an object by, a name of `words` that it sets to anything but a function it writes out. `bare`: the code without its texts and comments. */
export function callsWhatItSets(bare: string, languages: ReadonlySet<Language | undefined>, words: ReadonlySet<string>): boolean {
  const called = new Set([...bare.matchAll(/(?<![\w$.])([A-Za-z_]\w*)\s*\(|\bnew\s+([\w$]+)/g)].map(([, call, made]) => call ?? made ?? '').filter((name) => words.has(name)))
  if (called.size === 0) return false
  if (languages.has('R') && setInR(bare).some((name) => called.has(name))) return true
  if (![...languages].some((language) => language !== undefined && HAS_PLAIN_NAMES.has(language))) return false
  const tokens = bare.match(TOKEN) ?? []
  const read: Read = { tokens, pairs: pairsOf(tokens), isPython: languages.has('python') }
  return tokens.some((token, at) => (token === '=' || token === ':=' ? setAt(read, at) : givenAt(read, at)).some((name) => called.has(name)))
}
