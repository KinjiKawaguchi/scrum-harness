import { effective } from './command-reach.ts'
import { nameOf } from './disk-names.ts'
import { gitSubcommand } from './git-commands.ts'
import { type ExpandedInLine, mayCallBehindAName, RENAMED_REASON, RUNTIME_REASON, runsRuntime, type SetInLine, signingReason } from './guarded-calls.ts'
import { checkTime } from './judging-time.ts'
import type { SimpleCommand } from './shell-words.ts'
import type { GroupedWord } from './word-groups.ts'

/** Calls whose program or subcommand is a pattern with a group in parentheses (`a(b)c`, `(a|b)`, `a(N)`): the command is judged with each name that its groups can make. */

type Words = readonly string[]

/** The most readings of a command, and of the words in all of them: past it a group is a star, which stands for every name it can make. */
const MOST_READINGS = 64
const MOST_WORDS_READ = 4096

/** The word as a pattern that matches it alone: a name that a group makes is judged as a pattern, since it stands for a file that may be there. */
const asPattern = (word: string): string => (/[?*[]/.test(word) ? word : word.replace(/\w(?=\W*$)/, '[$&]'))

/** The same pattern with `?` for the letter that it shows: of the words behind a name with another meaning, only the ones that do not show what they are count as a program. */
const asHidden = (word: string): string => word.replace(/\[\w\]/, '?')

/** The words that a group makes with the text in front of it: with nothing in its place, since it may only say which files are meant, and with each name in it. A star stands for a group that says more. */
function wordsMade(front: string, group: string, isStar: boolean): Words {
  if (/[?+!]$/.test(front)) return [`${front.slice(0, -1)}*`]
  const stem = front.replace(/@$/, '')
  return isStar || !/^[\w.\-/?*[\]|]*$/.test(group) ? [`${stem}*`] : [stem, ...group.split('|').map((one) => `${stem}${one}`)]
}

/** The words that one with groups can be, no more than `most`. */
function namesOf({ texts, groups }: GroupedWord, most: number): Words {
  const [first = '', ...rest] = texts
  const names = groups.reduce<Words>((fronts, group, index) => {
    const isStar = fronts.length * (group.split('|').length + 1) > most
    return [...new Set(fronts.flatMap((front) => wordsMade(front, group, isStar)).map((word) => `${word}${rest[index] as string}`))]
  }, [first])
  return groups.length === 0 ? names : names.map(asPattern)
}

/** What the words of a command are, for each name that its groups can make, with the words `front` before the ones that go on and `given` behind them. */
function readingsOf(front: Words, written: readonly GroupedWord[], given: Words, most: number): readonly Words[] {
  const found = written.reduce<readonly Words[]>((all, word) => {
    checkTime()
    const names = namesOf(word, Math.floor(most / all.length))
    return names.length === 1 ? all.map((one) => (one as string[]).concat(names)) : all.flatMap((one) => names.map((name) => [...one, name]))
  }, [front])
  return found.map((one) => [...one, ...given])
}

const isCut = (word: string): boolean => word.endsWith('()')
/** The command without the `()` that the reader puts in the place of a group: it reads like the parentheses of a function that is defined. */
export const withoutGroupMarks = (command: SimpleCommand): SimpleCommand =>
  command.endsInGroup === true ? { ...command, words: command.words.map((word) => (isCut(word) ? word.slice(0, -2) : word)) } : command
/** What the words of a command are, for each name that its groups can make. What `xargs` puts behind the words stands behind all of them. */
function readings({ words, goesOn }: SimpleCommand): readonly Words[] {
  if (goesOn === undefined) return []
  const { at, isInWord, read } = goesOn
  const most = Math.min(MOST_READINGS, Math.ceil(MOST_WORDS_READ / read.words.length))
  if (!isInWord) return readingsOf(words.slice(0, at), read.words, words.slice(at), most)
  // Braces in the word that is cut make more than one word with the group, and one that finds no file may leave none: each is judged without the others.
  const [cut, ...rest] = read.words
  const places = words.flatMap((word, index) => (index >= at && isCut(word) ? [index] : []))
  return places.flatMap((place) => {
    const written = { groups: cut?.groups ?? [], texts: [(words[place] as string).slice(0, -2), ...(cut?.texts.slice(1) ?? [])] }
    const front = words.slice(0, place).filter((word, index) => index < at || !isCut(word))
    return readingsOf(front, [written, ...rest], words.slice(place + 1).filter((word) => !isCut(word)), most / places.length)
  })
}

/** The command that `git bisect run` runs, and any other one as it is. */
function asRun(words: Words): Words {
  const git = nameOf(words[0] ?? '') === 'git' ? gitSubcommand(words.slice(1)) : null
  return git?.name === 'bisect' ? git.after.slice(git.after.indexOf('run') + 1) : words
}

/** Whether `print` keeps its words for later, in a variable, in the history or as the next line (`-v`, `-s`, `-z`), or has an option that the line does not show. */
const keepsItsWords = (words: Words): boolean => words.some((word) => /^-\w*[svz]|^[$`{]|^-.*[${?*[]/.test(word))
/** Whether the command is a `print` that writes its words out: a list of files among them (`print -l *(N) message`) is no program. */
const isWrittenOut = (words: Words): boolean => words[0] === 'print' && !keepsItsWords(words)

/** What the caller keeps from the session, and what it knows of the line. */
interface Judged {
  readonly isRuntimeGuarded: boolean
  readonly isStoreGuarded: boolean
  readonly isExpandedInLine: ExpandedInLine
  /** What the line sets, where it may give a name another meaning. */
  readonly setInLine: SetInLine | null
}

/** Why a command with a group in one of its words is refused as a call that is kept from the session, or null. */
export function groupedCallReason(commands: readonly SimpleCommand[], { isRuntimeGuarded, isStoreGuarded, isExpandedInLine, setInLine }: Judged): string | null {
  const never = (): boolean => false
  const isExpanded = (word: string): boolean => /[?*[]/.test(word) || isExpandedInLine(word)
  for (const command of commands) {
    for (const words of readings(command).map((one) => asRun(effective(one)))) {
      if (setInLine !== null && mayCallBehindAName(words.map(asHidden), setInLine)) return RENAMED_REASON
      if (isWrittenOut(words)) continue
      if (isRuntimeGuarded && runsRuntime(words, never, isExpanded)) return RUNTIME_REASON
      const signing = isStoreGuarded ? signingReason(words, never, isExpanded) : null
      if (signing !== null) return signing
    }
  }
  return null
}
