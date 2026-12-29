/**
 * The options a program may have where it is given a file of the harness's store: a list of what is allowed, for each program that only reads under a condition. An
 * option that is not listed refuses the command, so that a short form of a long name, a value stuck to a letter or a new option is not passed for one that reads.
 */
import { isReadingScript } from './sed-script.ts'
import { isWithoutBackslashes } from './shell-escapes.ts'

/** The allowed options: letters that stand alone, letters that take a value, whole words that stand alone and whole words that take a value. */
export type Listed = {
  readonly flags?: string
  readonly valued?: string
  readonly long?: string
  readonly longValued?: string
  /** Letters and whole words whose value, where they have one, is stuck to them: they never take the next word. */
  readonly stuck?: string
  readonly longStuck?: string
  /** A program that reads one letter to a word, whatever stands behind it. */
  readonly isUnbundled?: true
  /** What a value stuck to its letter must look like, for a program that reads anything else there as more options. */
  readonly stuckValue?: RegExp
  /** The words with a `+` in front that only say where to start. Without it, such a word is a file. */
  readonly plus?: RegExp
}

export type OptionsRead = { readonly operands: readonly string[]; readonly values: ReadonlyMap<string, readonly string[]>; /** The words behind the first operand, where reading stops there. */ readonly behind: readonly string[] }

type Step = { readonly name: string; readonly value: string; readonly taken: number } | 'flag' | null

const listOf = (text: string | undefined): readonly string[] => (text === undefined ? [] : text.split(' '))

/** A bundle of letters: each a flag, up to one that takes the rest of the word, or the next word, as its value. */
function readLetters(letters: string, next: string | undefined, listed: Listed): Step {
  for (let at = 0; at < letters.length; at += 1) {
    const letter = letters[at] as string
    if ((listed.stuck ?? '').includes(letter)) return 'flag'
    if ((listed.valued ?? '').includes(letter)) {
      const stuck = letters.slice(at + 1)
      if (stuck !== '' && listed.stuckValue?.test(stuck) === false) return null
      return { name: letter, value: stuck === '' ? next ?? '' : stuck, taken: stuck === '' ? 1 : 0 }
    }
    if (!(listed.flags ?? '').includes(letter) || (listed.isUnbundled === true && letters.length > 1)) return null
  }
  return 'flag'
}

function readOption(word: string, next: string | undefined, listed: Listed): Step {
  if (listOf(listed.long).includes(word)) return 'flag'
  if (listOf(listed.longValued).includes(word)) return { name: word, value: next ?? '', taken: 1 }
  const equals = word.indexOf('=')
  if (listOf(listed.longStuck).includes(equals === -1 ? word : word.slice(0, equals))) return 'flag'
  if (word.startsWith('--')) return equals !== -1 && listOf(listed.longValued).includes(word.slice(0, equals)) ? { name: word.slice(0, equals), value: word.slice(equals + 1), taken: 0 } : null
  return readLetters(word.slice(1), next, listed)
}

/** The options and operands of a command, or null where a word is an option that is not listed. `isUpToOperand` stops at the first operand: what follows is its own. */
export function readOptions(rest: readonly string[], listed: Listed, isUpToOperand = false): OptionsRead | null {
  const operands: string[] = []
  const values = new Map<string, readonly string[]>()
  for (let at = 0; at < rest.length; at += 1) {
    const word = rest[at] as string
    if (word === '--') return { operands: [...operands, ...rest.slice(at + 1)], values, behind: [] }
    if (word === '-' || !word.startsWith('-')) {
      if (isUpToOperand) return { operands: [word], values, behind: rest.slice(at + 1) }
      if (word.startsWith('+') && listed.plus !== undefined && !listed.plus.test(word)) return null
      operands.push(word)
      continue
    }
    const step = readOption(word, rest[at + 1], listed)
    if (step === null) return null
    if (step === 'flag') continue
    // A program may take no value here and read the next word as an option of its own.
    if (step.taken === 1 && step.value.length > 1 && step.value.startsWith('-')) return null
    values.set(step.name, [...(values.get(step.name) ?? []), step.value])
    at += step.taken
  }
  return { operands, values, behind: [] }
}

/** A program that only reads under a condition: its allowed options, and what else must hold of what they were read as. */
export type Conditional = { readonly options: Listed; readonly isStillReading?: (read: OptionsRead, isStore: (word: string) => boolean, rest: readonly string[], filled: ReadonlySet<string>) => boolean }

const writesNoStoreBy = (...names: readonly string[]): Conditional['isStillReading'] => (read, isStore) => !names.some((name) => (read.values.get(name) ?? []).some(isStore))
const writesNoStoreSecond: Conditional['isStillReading'] = (read, isStore) => !isStore(read.operands[1] ?? '')

const SORT: Conditional = {
  options: { flags: 'bcdfghimnrsuzCMRV', valued: 'kotS', long: '--check --human-numeric-sort --ignore-case --numeric-sort --reverse --stable --unique --version-sort', longValued: '--field-separator --key --output' },
  isStillReading: writesNoStoreBy('o', '--output'),
}

/** `+G`, `+F` and `+<line>`: any other word with a `+` is a command that the pager runs first. */
const PAGER_PLUS = /^\+(?:[GF]|\d+)$/

const SED: Conditional = {
  options: { flags: 'nrsuzE', valued: 'e', long: '--posix --quiet --regexp-extended --separate --silent', longValued: '--expression' },
  // Each script is in the line, and only reads. `sed` is given it as written, so a reading with the backslashes taken out says nothing of it.
  isStillReading: (read, _, __, filled) => {
    const given = [...(read.values.get('e') ?? []), ...(read.values.get('--expression') ?? [])]
    const scripts = given.length > 0 ? given : read.operands.slice(0, 1)
    return isWithoutBackslashes() || scripts.every((script) => isReadingScript(script) && !(script.includes('$') && [...filled].some((word) => word.includes(script))))
  },
}

/** gawk reads more code into its program by `@include` and `@load`. */
const AWK: Conditional = { options: { valued: 'Fv' }, isStillReading: (_, __, rest) => !rest.some((word) => /@(?:include|load)\b/.test(word)) }

const copyDestination: Conditional['isStillReading'] = (read, isStore) => {
  const destination = read.values.get('t')?.at(-1) ?? read.values.get('--target-directory')?.at(-1) ?? read.operands.at(-1)
  return destination === undefined || !isStore(destination)
}

/** No `-l` and no `-s`: a link is another name for the file. */
const CP: Conditional = {
  options: { flags: 'acfinpruvxHLPRTX', valued: 't', long: '--archive --dereference --force --interactive --no-clobber --no-dereference --preserve --recursive --update --verbose', longValued: '--preserve --target-directory' },
  isStillReading: copyDestination,
}

/** No `--pager`, which runs a program, and no option that loads a file of options. */
const SEARCH: Conditional = { options: { flags: 'acfhilnosuvwzFHLQSU0', valued: 'ABCGgm', long: '--all-types --column --count --files-with-matches --hidden --ignore-case --literal --nobreak --nocolor --nofilename --nogroup --noheading --numbers --only-matching --silent --smart-case --word-regexp', longValued: '--after --before --context --depth --file-search-regex --ignore --max-count' } }

export const CONDITIONAL: ReadonlyMap<string, Conditional> = new Map([
  ['sort', SORT],
  ['gsort', SORT],
  ['sed', SED],
  ['gsed', SED],
  ['ssed', SED],
  ['awk', AWK],
  ['gawk', AWK],
  ['mawk', AWK],
  ['nawk', AWK],
  ['goawk', AWK],
  ['original-awk', AWK],
  ['ag', SEARCH],
  ['ack', SEARCH],
  // No `-D`, which may write a file of the devices.
  ['lsof', { options: { flags: 'abhlnoOPtUVRNXC', valued: 'cdgipsuF', plus: /^\+(?:[Dd]|L\d*|r\d*)$/ } }],
  ['cp', CP],
  ['gcp', CP],
  // No `-R`, which writes a page in each folder below. A value is stuck to its letter only as digits: any other letter is one more option.
  ['tree', { options: { flags: 'adfghilnpqrstuxCDFJNQX', valued: 'ILoP', stuckValue: /^\d+$/, long: '--dirsfirst --du --noreport --prune', longValued: '--filelimit' }, isStillReading: writesNoStoreBy('o') }],
  // The pattern of `-p` ends at a `$`, and what stands behind it is read as more options.
  ['less', { options: { flags: 'efimnqrFMNRSX', valued: 'px', long: '--no-init --quit-if-one-screen --RAW-CONTROL-CHARS', plus: PAGER_PLUS }, isStillReading: (read) => !(read.values.get('p') ?? []).some((value) => /\$./.test(value)) && (read.values.get('x') ?? []).every((value) => /^[\d,]*$/.test(value)) }],
  ['more', { options: { flags: 'cdflpsu', plus: PAGER_PLUS } }],
  ['base64', { options: { flags: 'dD', valued: 'biow', long: '--decode', longValued: '--input --output --wrap' }, isStillReading: writesNoStoreBy('o', '--output') }],
  ['uniq', { options: { flags: 'cdiuzD', valued: 'fsw', long: '--count --ignore-case --repeated --unique', plus: /(?!)/ }, isStillReading: writesNoStoreSecond }],
  ['xxd', { options: { flags: 'abeiprruCEX', valued: 'cglnos', long: '-autoskip -bits -decimal -include -plain -postscript -ps -revert -uppercase', longValued: '-cols -len -name -offset -seek', isUnbundled: true, stuckValue: /^[+-]?(?:0x[\da-fA-F]+|\d+)$/ }, isStillReading: writesNoStoreSecond }],
  // No `--pre` and no `-z`, which run a program on each file.
  ['rg', { options: { flags: 'abcfhilnopqsuvwxFHINPSU0', valued: 'eABCEgjMmTtdr', long: '--column --count --files --files-with-matches --files-without-match --fixed-strings --heading --hidden --ignore-case --json --line-number --multiline --no-heading --no-ignore --no-line-number --no-messages --only-matching --smart-case --stats --trim --vimgrep --word-regexp', longValued: '--after-context --before-context --color --colors --context --glob --max-count --max-depth --regexp --replace --sort --type --type-not' } }],
])
