import { sep } from 'node:path'
import { onDisk } from './disk-names.ts'
import { itself, MANY_ANYWHERE, ANY_IN_NAME, matchesWhole, type Piece } from './glob-match.ts'
import { checkTime } from './judging-time.ts'

/**
 * What the tests of a `find` say of the guarded files: whether the ones that it removes or closes can be among them. A test may only ever be taken for wider than it is: where it is not known what
 * a word means, it leaves nothing out.
 */

/** The parts of a `find`: the folders it looks in, and the tests behind them. The options in front take no value, but for `-f`, whose value is a folder, and `-D`. */
export function partsOfFind(rest: readonly string[]): { readonly roots: readonly string[]; readonly tests: readonly string[] } {
  const roots: string[] = []
  let at = 0
  for (; at < rest.length; at += 1) {
    const word = rest[at] as string
    if (/^-[EHLPXdsx]*f$/.test(word)) roots.push(rest[(at += 1)] ?? '')
    else if (word === '-D') at += 1
    else if (roots.length === 0 && (/^-[EHLPXdsx]+$/.test(word) || /^-O/.test(word) || word === '--')) continue
    else if (word === '--') continue
    else if (word.startsWith('-') || word === '(' || word === '!') break
    else roots.push(word)
  }
  return { roots: roots.length === 0 ? ['.'] : roots, tests: rest.slice(at) }
}

/** The pattern of a test as one of stars, `?` and plain signs. All behind a class counts for anything, since where the class ends is not told here. A path takes a `/` for a `?` as well. */
const simplified = (pattern: string, isPath: boolean): string => {
  const wide = pattern.replace(/\\[\s\S]?/g, '?').replace(/\[[\s\S]*$/, '*')
  return onDisk(isPath ? wide.replaceAll('?', '*') : wide).toLowerCase().replace(/\*{2,}/g, '*')
}
function mayName(simple: string, names: readonly string[]): boolean {
  const pieces = [...simple].flatMap((one): readonly Piece[] => (one === '*' ? [MANY_ANYWHERE] : one === '?' ? [ANY_IN_NAME] : itself(one)))
  return names.some((name) => matchesWhole(pieces, onDisk(name).toLowerCase()))
}

/** The endings of the files below the guarded folders whose names are not known: a message and a mark are named by an identifier, and a key by a name of any kind. */
const OF_THE_STORE = ['', '.json', '.jsonl']
const OF_A_KEY = ['.key', '.pem']
const LIKE_AN_IDENTIFIER = /^(?:r[-*])?[0-9a-f?*-]*$/
/**
 * Whether a pattern of a name may be that of a file below a guarded folder. It is cut in two at each place that may be the start of an ending: a star stands on both sides of the cut, and no
 * more signs stand behind it than an ending has.
 */
function mayBeBelow(simple: string): boolean {
  const longest = Math.max(...[...OF_THE_STORE, ...OF_A_KEY].map((ending) => ending.length))
  let plain = 0
  for (let at = simple.length; at >= 0 && plain <= longest; at -= 1) {
    const isStar = simple[at] === '*'
    if (at < simple.length && !isStar) plain += 1
    const front = simple.slice(0, isStar ? at + 1 : at)
    const behind = simple.slice(at)
    const isIdentifier = LIKE_AN_IDENTIFIER.test(front) && (front.includes('*') || front.length >= 16)
    if (isIdentifier && OF_THE_STORE.some((ending) => mayName(behind, [ending]))) return true
    if (plain > 0 && OF_A_KEY.some((ending) => mayName(behind, [ending]))) return true
  }
  return simple === 'feed.jsonl'
}

/**
 * Whether the pattern of a path may be a guarded path, a folder on the way to one, or a file below one. A path begins with the folder as `find` was given it, whatever that is. A pattern whose
 * first part, up to a `/` or a star, may be a guarded folder counts for all that is below it.
 */
function mayBeOnTheWay(pattern: string, guarded: readonly string[]): boolean {
  const simple = `*${simplified(pattern.replace(/^(?:\.{1,2}\/)+/, '/'), true)}`.replace(/\*{2,}/g, '*')
  if (mayName(simple, guarded.flatMap((one) => one.split(sep).map((_, at, names) => names.slice(0, at + 1).join(sep))))) return true
  const longest = Math.max(0, ...guarded.map((one) => one.length))
  let plain = 0
  for (let at = 0; at < simple.length && plain <= longest; at += 1) {
    checkTime()
    const isEnd = simple[at] === '*' || simple[at] === sep
    if (isEnd && plain > 0 && mayName(simple.slice(0, simple[at] === '*' ? at + 1 : at), guarded)) return true
    if (!isEnd) plain += 1
  }
  const last = simple.lastIndexOf(sep)
  return /^[*/]*$/.test(simple.slice(0, last + 1)) && mayBeBelow(simple.slice(last + 1))
}

/** Whether a test holds for none of the guarded files: a name that none of them has, or a folder with nothing in it. */
function leavesOut(test: string, value: string, guarded: readonly string[]): boolean {
  if (/^-i?name$/.test(test)) {
    const simple = simplified(value, false)
    return !mayBeBelow(simple) && !mayName(simple, guarded.flatMap((one) => one.split(sep)))
  }
  if (/^-(?:i?path|i?wholename)$/.test(test)) return !mayBeOnTheWay(value, guarded)
  return test === '-empty'
}

/** The words that take no value, and those that take one or two. What stands behind any other word may be its value, and is not taken for a test. */
const ALONE = /^-(?:a|and|acl|d|daystart|delete|depth|empty|executable|false|follow|ignore_readdir_race|ls|mount|no(?:group|ignore_readdir_race|leaf|user|warn)|print0?|prune|quit|readable|true|warn|writable|x|xattr|xdev)$/
const VALUED = /^-(?:[aBcm](?:min|time)|(?:max|min)depth|newer\w*|[ac]newer|i?(?:name|path|regex|lname|wholename)|x?type|size|user|group|[ug]id|perm|samefile|inum|links|flags|fstype|context|used|regextype|xattrname|printf|fls|fprint0?|files0-from)$/
const RUNS = /^-(?:exec|ok)(?:dir)?$/

/** Where the command ends that `find` runs by the option at a place: at a `;`, or at a `+` that stands behind `{}`, which `-ok` does not have. */
function endOfCommand(words: readonly string[], at: number): number {
  let end = at + 1
  while (end < words.length && words[end] !== ';' && !(words[end] === '+' && words[end - 1] === '{}' && words[at]?.startsWith('-exec') === true)) end += 1
  return end
}

/** What the tests say in front of the place that is read: whether they leave out the guarded files in this group, and in the ones around it. */
type Group = { readonly around: boolean; readonly isOut: boolean; /** Whether each part between two `-o` that is over leaves them out */ readonly isOverOut: boolean; readonly isNot: boolean }

/** Whether a `find` with these tests may remove or close a guarded file, where `isTaking` tells whether a command that it runs does so to a file it is given. */
export function reachesGuarded(tests: readonly string[], guarded: readonly string[], isTaking: (command: readonly string[]) => boolean): boolean {
  const open = (around: boolean, isNot: boolean): Group => ({ around, isOut: false, isOverOut: true, isNot })
  let groups: readonly Group[] = [open(false, false)]
  let isNot = false
  /** Whether the word that is read may be the value of the one in front of it, which is not known. */
  let mayBeValue = false
  for (let at = 0; at < tests.length; at += 1) {
    checkTime()
    const word = tests[at] as string
    const group = groups.at(-1) as Group
    const outer = groups.slice(0, -1)
    const wasValue = mayBeValue
    mayBeValue = false
    if (word === '!' || word === '-not') { isNot = !isNot; continue }
    if (word === '(') groups = [...groups, open(group.around || group.isOut, isNot)]
    else if (word === ')' && outer.length > 0) {
      const before = outer.at(-1) as Group
      groups = [...outer.slice(0, -1), { ...before, isOut: before.isOut || (!wasValue && !group.isNot && group.isOverOut && group.isOut) }]
    } else if (word === '-o' || word === '-or' || word === ',') groups = [...outer, { ...group, isOut: false, isOverOut: group.isOverOut && group.isOut }]
    else if (word === '-delete' || RUNS.test(word)) {
      const end = word === '-delete' ? at : endOfCommand(tests, at)
      if (!group.isOut && !group.around && (word === '-delete' || isTaking(tests.slice(at + 1, end)))) return true
      at = end
    } else {
      if (!isNot && !wasValue && !group.isOut && leavesOut(word, tests[at + 1] ?? '', guarded)) groups = [...outer, { ...group, isOut: true }]
      if (VALUED.test(word)) at += 1
      else if (word === '-fprintf') at += 2
      else mayBeValue = word.startsWith('-') && !ALONE.test(word)
    }
    isNot = false
  }
  return false
}
