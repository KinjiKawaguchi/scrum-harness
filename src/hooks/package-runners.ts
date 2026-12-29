import { quoted } from './handed-paths.ts'
import { OutOfTime } from './judging-time.ts'
import { type ReadByNpm, readByNpm, readByNpx } from './npm-options.ts'
import { optionValues } from './option-programs.ts'
import { toolOf } from './tool-names.ts'

/**
 * The command lines that a package manager hands to a shell: the text of an option (`npm exec -c`), the words behind a command of its own (`pnpm exec -c`, `yarn exec`, `npm explore`),
 * and the shell it opens where it is given neither. What is returned is text for the caller to read as a line of shell.
 */

type Words = readonly string[]

/** What npm is asked to do that runs something: the words of `exec`, of `explore` or of `init`. */
type Asked = { readonly command: 'exec' | 'explore' | 'init' } & ReadByNpm

/** What `npm` or `npx` is asked, as its own list of options tells it. */
function askedOf(name: string, words: Words, isUnknownValued = false): Asked | null {
  if (name === 'npx') return { command: 'exec', ...readByNpx(words, isUnknownValued) }
  const read = readByNpm(words, isUnknownValued)
  const [command = '', ...args] = read.args
  const asked = /^(?:exec?|x)$/.test(command) ? 'exec' : /^explor?e?$/.test(command) ? 'explore' : /^(?:init?|inni?t?|cr(?:e(?:a(?:te?)?)?)?)$/.test(command) ? 'init' : null
  return asked === null ? null : { ...read, command: asked, args }
}
/** The same, and as it would be if each option that is not in the list took a value. */
const askedInEach = (name: string, words: Words): readonly Asked[] => [false, true].flatMap((isUnknownValued) => askedOf(name, words, isUnknownValued) ?? [])

/** The line in the option of npm runs where no program is named beside it. `npm init` runs it in the place of the program that its first word names, and `npm explore` runs all the words behind the name of the package, as one text. */
const linesOfNpm = (name: string, words: Words): Words =>
  askedInEach(name, words).flatMap(({ command, args, calls }) => (command === 'explore' ? [args.slice(1).join(' ')] : (args.length === 0) === (command === 'exec') ? calls : []))

/** The options of the other package managers that take no value. Behind any other one the next word may be its value. */
const SWITCHES = /^-(?:[yqsdnrgv]+|[A-Za-z]*c|-(?:no-.+|yes|quiet|silent|verbose|offline|prefer-offline|global|json|recursive|parallel|stream|shell-mode))$/
/** The most places where the words behind the options may start. */
const MOST_STARTS = 16

/** The words behind the options, from each place where they may start: a word that was passed over as the value of an option may be one of them after all. */
function startsOf(words: Words): readonly Words[] {
  const starts: number[] = []
  let at = 0
  while (at < words.length && (words[at] as string).startsWith('-') && words[at] !== '--') {
    const word = words[at] as string
    const mayTakeNext = !word.includes('=') && !SWITCHES.test(word) && at + 1 < words.length && !(words[at + 1] as string).startsWith('-')
    if (mayTakeNext) starts.push(at + 1)
    at += mayTakeNext ? 2 : 1
    if (starts.length > MOST_STARTS) throw new OutOfTime()
  }
  return [...new Set([...starts, words[at] === '--' ? at + 1 : at])].filter((start) => start < words.length).map((start) => words.slice(start))
}

/** With its shell mode on, `pnpm` runs the words behind its command as one text. */
function linesOfPnpm(words: Words, isAtOnce: boolean): Words {
  const behind = isAtOnce ? [words] : startsOf(words).flatMap(([command = '', ...rest]) => (/^(?:exec|dlx)$/.test(command) ? [rest] : []))
  return behind.flatMap((rest) => {
    const starts = startsOf(rest)
    const own = [...words.slice(0, words.length - rest.length), ...rest.slice(0, rest.length - (starts.at(-1)?.length ?? 0))]
    return own.some((word) => /^(?:-[A-Za-z]*c|--shell-mode(?:=true)?)$/.test(word)) ? starts.map((start) => start.join(' ')) : []
  })
}

/** `yarn exec` and `composer exec` take the first word for a line, and the ones behind it for its arguments. The name of a program alone is no line. */
const lineWithArguments = (words: Words): Words => startsOf(words).filter(([line = '']) => !/^[\w@.\/+-]+$/.test(line)).map(([line = '', ...rest]) => [line, ...rest.map(quoted)].join(' '))
/** `bundle exec` hands one word alone to a shell, and starts a program where there are more. */
const lineAlone = (words: Words): Words => startsOf(words).filter((rest) => rest.length === 1).map(([line]) => line as string)

/** What stands behind the word `exec`, wherever it is: `yarn` also takes it behind the name of a workspace. */
function behindExec(words: Words, read: (behind: Words) => Words): Words {
  const places = words.flatMap((word, at) => (word === 'exec' ? [at + 1] : []))
  if (places.length > MOST_STARTS) throw new OutOfTime()
  return places.flatMap((place) => read(words.slice(place)))
}

/** The package managers, each with the lines that its words hold. */
export const PACKAGE_RUNNERS: ReadonlyMap<string, (words: Words) => Words> = new Map([
  ['npm', (words) => linesOfNpm('npm', words)],
  ['npx', (words) => linesOfNpm('npx', words)],
  ['pnpm', (words) => linesOfPnpm(words, false)],
  ['pnpx', (words) => linesOfPnpm(words, true)],
  ['pnx', (words) => linesOfPnpm(words, true)],
  ['yarn', (words) => behindExec(words, lineWithArguments)],
  ['yarnpkg', (words) => behindExec(words, lineWithArguments)],
  ['composer', (words) => behindExec(words, lineWithArguments)],
  ['bundle', (words) => behindExec(words, lineAlone)],
  ['bundler', (words) => behindExec(words, lineAlone)],
  ['mise', (words) => (words.some((word) => /^(?:exec|x)$/.test(word)) ? optionValues(words, ['-c', '--command']) : [])],
  ['nix-shell', (words) => optionValues(words, ['--run', '--command'])],
])

/** The name of a runner that a word is, with its version taken off (`pnpm@9`). */
const runnerOf = (word: string): string => toolOf(word.replace(/(?<=.)@[^/]*$/, ''))
/** What runs a package manager that is named in its words, but for npm and npx, whose own reading tells the program. */
const RUNS_ANOTHER = new Set(['corepack', 'pnpm', 'pnpx', 'pnx', 'yarn', 'bunx'])

/** The words of each program that a package manager may start, with the program in front. */
function programsOf(name: string, words: Words): readonly Words[] {
  if (name === 'npm' || name === 'npx') return askedInEach(name, words).flatMap(({ command, args }) => (command === 'init' ? [] : [args]))
  if (!RUNS_ANOTHER.has(name)) return []
  return startsOf(words).flatMap((rest) => (/^(?:exec|dlx)$/.test(rest[0] as string) ? startsOf(rest.slice(1)) : [rest]))
}

/** The most package managers that are followed, one started by the other. A line with more is not read. */
const MOST_RUNNERS = 16

type Runner = { readonly name: string; readonly words: Words; /** The lines in its words. */ readonly lines: Words }
/** The runner that a command is, and the ones that it runs in turn. Behind one that is given a line that is told from the line. */
function runnersIn(name: string, words: Words): readonly Runner[] {
  const found: Runner[] = []
  const seen = new Set<string>()
  const add = (one: string, itsWords: Words): void => {
    const key = [one, ...itsWords].join('\u0000')
    if (seen.has(key)) return
    if (found.length >= MOST_RUNNERS) throw new OutOfTime()
    seen.add(key)
    found.push({ name: one, words: itsWords, lines: PACKAGE_RUNNERS.get(one)?.(itsWords) ?? [] })
  }
  add(name, words)
  for (const one of found) {
    if (one.lines.length > 0) continue
    for (const [program = '', ...rest] of programsOf(one.name, one.words)) if (PACKAGE_RUNNERS.has(runnerOf(program))) add(runnerOf(program), rest)
  }
  return found
}

/** The lines that a package manager is given to run in its words. */
export const packageLines = (name: string, words: Words): Words => [...new Set(runnersIn(name, words).flatMap(({ lines }) => lines))]

/** Whether what runs is not in the words: npm opens a shell, which takes its commands from the input, where it is given no program and no line, or only the package whose folder to explore. */
export function opensPackageShell(name: string, words: Words): boolean {
  return runnersIn(name, words).some((one) => {
    const asked = one.name === 'npm' || one.name === 'npx' ? askedOf(one.name, one.words) : null
    if (asked === null) return false
    const told = asked.options.filter((key) => /^(?:no-)?(?:version|v|help|h|H|usage)$/.test(key))
    if (told.length > 0 && !told.some((key) => key.startsWith('no-'))) return false
    if (asked.command === 'explore') return asked.args.length > 0 && asked.args.slice(1).join(' ').trim() === ''
    return asked.command === 'exec' && asked.args.length === 0 && (asked.calls.at(-1) ?? '').trim() === ''
  })
}
