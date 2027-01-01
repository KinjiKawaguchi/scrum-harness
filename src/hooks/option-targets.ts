import { nameOf } from './disk-names.ts'
import { gitSubcommand } from './git-commands.ts'
import { checkTime } from './judging-time.ts'
import { placesIn, type Named } from './output-options.ts'

/**
 * The files that a program writes because one of its options names them. What an option does is known by its name in most programs (`--output`, `--log-file`), and by a list for the letters.
 * A package manager keeps settings, caches, logs and what it builds in places that its options name, and each version adds some: there a place counts as written unless the option is known to read.
 */

/** The parts of the name of an option that say that it writes, in any program. */
const WRITES = new Set([
  'out', 'output', 'outfile', 'outdir', 'log', 'logs', 'logfile', 'trace', 'dump', 'report', 'save', 'jar', 'dest', 'destination', 'target', 'stderr', 'tee', 'hsts', 'svc', 'libcurl', 'warc', 'metafile', 'iidfile', 'cidfile',
  'coverprofile', 'cpuprofile', 'memprofile', 'blockprofile', 'mutexprofile', 'kubeconfig', 'cache', 'info', 'write', 'fix',
])
/** Whole names that say it only as they stand, in any program: the parts of them are ordinary words. Some are a name cut short, as GNU tools take it. */
const WRITES_AS_A_WHOLE = new Set([
  'directory-prefix', 'export-json', 'keyout', 'writerand', 'backup-dir', 'partial-dir', 'temp-dir', 'junitxml', 'basetemp', 'metadata-file', 'result-file', 'reject-file', 'separate-git-dir', 'data-file',
  'append', 'append-o', 'append-ou', 'sav', 'etag-s', 'etag-sa', 'etag-sav', 'mf', 'o-n', 'o-x', 'o-g', 'o-a', 'o-s',
])
/** The letters that name a file to write beside `-o`, by program. */
const LETTERS: ReadonlyMap<string, string> = new Map([
  ['curl', 'Dc'], ['wget', 'OaP'], ['wget2', 'OaP'], ['aria2c', 'd'], ['yt-dlp', 'P'], ['pg_dump', 'f'], ['mysqldump', 'r'], ['javac', 'd'], ['helm', 'd'], ['ctags', 'f'], ['gh', 'OD'], ['ssh', 'E'], ['ssh-keygen', 'f'], ['tcpdump', 'w'], ['tshark', 'w'], ['psql', 'L'],
])
/** The programs whose `-o` takes nothing: what stands behind it is a file that they read. */
const TAKES_NOTHING_AT_O = /^(?:[efgz]?grep|rg|ag|ack|ls|lsof|test|\[\[?|od|strings|rsync)$/

const PACKAGE_MANAGERS = /^(?:npm|npx|pnpm|pnpx|yarn|yarnpkg|pip[\d.]*|pipx|uvx?|poetry|pdm|pipenv|conda|mamba|micromamba|cargo|gem|bundler?|composer|go|brew|mvn|gradle)$/
/** The words behind which a package manager runs a program: from its name on, the options are the program's. */
const RUNS_A_PROGRAM = new Set(['run', 'exec', 'dlx', 'x'])
const RUNS_AT_ONCE = /^(?:npx|pnpx|uvx)$/
/** The options of a package manager that only read what they name. */
const READS = new Set(['-r', '--requirement', '-c', '--constraint', '--editable'])

/** The name of an option in parts: `--logFile`, `--log_file` and `--log-file` are the same. */
const partsOf = (name: string): readonly string[] => name.replace(/^--?/, '').replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase().split(/[-_.]/)

/** Whether the name of an option says that it writes. GNU tools take a name cut short (`--outp`, `--ou`). */
const saysIt = (option: string): boolean => {
  const parts = partsOf(option)
  return parts.some((part) => WRITES.has(part) || /^outpu?$/.test(part)) || WRITES_AS_A_WHOLE.has(parts.join('-')) || /^--ou?$/.test(option)
}

/** Whether an option is the one of `wget` that names the folder of what it fetches, cut short: `wget` takes it down to `--directory`. */
const isFolderCutShort = (program: string, option: string): boolean => program === 'wget' && option.startsWith('--directory') && '--directory-prefix'.startsWith(option)

/** The letters of the program that name a file to write. */
const lettersOf = (program: string): string => `${LETTERS.get(program) ?? ''}${TAKES_NOTHING_AT_O.test(program) ? '' : 'o'}`

/** What stands behind the letter in a group of letters (`-fsSLo file`, `-ofile`), where the letter names a file to write. */
function behindLetter(letters: string, word: string, next: string): string | null {
  if (!/^-[A-Za-z0-9#]/.test(word)) return null
  const at = [...word].findIndex((letter) => letters.includes(letter))
  // In front of the letter only other letters stand: `-X/a/o` is the value of another option.
  if (at === -1 || !/^-[A-Za-z0-9#]*$/.test(word.slice(0, at))) return null
  const behind = word.slice(at + 1)
  // `-config=file` is one name, and no group of letters.
  if (at > 1 && /^[A-Za-z][\w-]*=/.test(behind)) return null
  return behind.replace(/^=/, '') || next
}

/** The commands of `git` in which `-S` and `-G` take the rest of their word as a text that they look for in the changes. */
const SEARCHES_CHANGES = new Set(['log', 'show', 'diff'])

/** The words of a command that are such a text: no letter in one is an option, and it names no file that is written. */
function searchedTexts(program: string, words: readonly string[]): ReadonlySet<string> {
  const command = program === 'git' ? gitSubcommand(words) : null
  return new Set(command !== null && SEARCHES_CHANGES.has(command.name) ? command.after.filter((word) => /^-[SG]./s.test(word)) : [])
}

/** The values of the options that say, by their name or by their letter, that they write. */
function sayingSo(program: string, words: readonly string[], searched: ReadonlySet<string>): readonly string[] {
  const letters = lettersOf(program)
  return words.flatMap((word, index) => {
    if (!/^-./s.test(word) || searched.has(word)) return []
    checkTime()
    const next = words[index + 1] ?? ''
    const at = word.indexOf('=')
    const value = at === -1 ? next : word.slice(at + 1)
    const option = at === -1 ? word : word.slice(0, at)
    return [...(saysIt(option) || isFolderCutShort(program, option) || (program === 'aria2c' && /^--dir(?:=|$)/.test(word)) ? placesIn(value) : []), ...placesIn(behindLetter(letters, word, next) ?? '')]
  })
}

/** The values of every option of a package manager, up to the program it runs. */
function ofPackageManager(program: string, words: readonly string[]): readonly string[] {
  const found: string[] = []
  let isRunning = RUNS_AT_ONCE.test(program)
  for (let index = 1; index < words.length; index += 1) {
    checkTime()
    const word = words[index] as string
    if (word === '--') break
    if (!word.startsWith('-')) {
      if (isRunning && !(words[index - 1] ?? '').startsWith('-')) break
      isRunning ||= RUNS_A_PROGRAM.has(word)
      continue
    }
    const at = word.indexOf('=')
    if (READS.has(at === -1 ? word : word.slice(0, at))) continue
    const value = at === -1 ? [words[index + 1] ?? '', word.startsWith('--') ? '' : word.slice(2)] : [word.slice(at + 1)]
    found.push(...value.flatMap(placesIn))
  }
  return found
}

/**
 * The places that the options of a command name to write to. One in a variable that the line does not show is left to the rules of the tools themselves. In a line that only reads
 * (`isReadingLine`), a text that `git` looks for names none.
 */
export function namedByOption(words: readonly string[], isOfReadingLine = false): readonly Named[] {
  const program = nameOf(words[0] ?? '').replace(/^=/, '')
  const searched = isOfReadingLine ? searchedTexts(program, words.slice(1)) : new Set<string>()
  return [...sayingSo(program, words.slice(1), searched), ...(PACKAGE_MANAGERS.test(program) ? ofPackageManager(program, words) : [])].map((place) => ({ place, isPlain: false }))
}
