import { isInterpreter } from './command-reach.ts'
import { checkTime } from './judging-time.ts'
import { toolOf } from './tool-names.ts'

/**
 * The files that an interpreter writes by itself, whatever code it runs: a profile, a log, a report, a bundle, what an archive holds. They are named by its own options, by the arguments of
 * a module it runs, and by variables of the environment. These are many and each version adds some, so a place that is named there is taken as written unless what names it is known to read.
 */

/** The options that take code, which is judged as code, in the next word where nothing stands behind a `=`. */
const TAKES_CODE = /^(?:-[A-Za-z]*[eE]|-p|-pe|-[BR]|--eval|--print)$/
/** The options that only read what they name. */
const READS = new Set([
  '-r', '--require', '--import', '--preload', '--loader', '--experimental-loader', '--env-file', '--env-file-if-exists', '--check', '--config', '--config-file', '-c', '--tsconfig-override', '--import-map', '--allow-fs-read', '--allow-read',
  '--watch-path', '--openssl-config', '--icu-data-dir', '--cert', '--test-global-setup', '-I', '-C', '-f', '-F', '-t', '-z', '-W',
])
/** The options that go to a folder before anything is read or written: where it leads counts, and it is not written itself. */
const goesTo = (program: string, name: string): boolean => name === '--cwd' || (/^=?ruby/.test(program) && /^-[CX]$/.test(name))
/** The options of node, bun, deno, php, ruby and python that take the next word where nothing stands behind a `=`, so that the word is not the script. */
const TAKES_A_WORD = new RegExp(`^(?:-[Xd]|--(?:${[
  '(?:cpu|heap)-prof-(?:dir|name|interval)', 'allow-fs-write', 'build-(?:sea|snapshot-config)', 'bench-[a-z-]+', 'conditions', 'debug-port', 'diagnostic-dir', 'disable-(?:proto|warning)', 'dns-result-order', 'experimental-(?:package-map|sea-config|test-isolation|test-tag-filter)',
  'heapsnapshot-(?:near-heap-limit|signal)', 'input-type', 'inspect-(?:port|publish-uid)', 'localstorage-file', 'max-(?:http-header-size|old-space-size-percentage)', 'network-family-autoselection-attempt-timeout', 'port', 'process-timeout', 'redirect-warnings', 'report-(?:dir|directory|filename|signal)', 'run', 'secure-heap(?:-min)?',
  'snapshot-blob', 'stack-trace-limit', 'test-(?!only|update|force)[a-z-]+', 'title', 'tls-(?:cipher-list|keylog)', 'trace-(?:event-[a-z-]+|require-module)', 'unhandled-rejections', 'use-largepages', 'user-agent', 'v8-pool-size', 'vfs-load', 'watch-kill-signal',
  'fetch-preconnect', 'filter', 'install', 'shell', 'console-depth', 'elide-lines', 'encoding', '(?:external|internal)-encoding', 'location', 'seed', 'lock', 'ext', 'crash-report',
].join('|')}))$`)
/** A word that looks like the file of a script. Behind an option that is not known, any other word may be the value of the option. */
const A_SCRIPT = /[./]/
/** The words of bun and deno that make every option of the line one of theirs, and the ones in front of a script. */
const SUBCOMMANDS = new Set(['build', 'test', 'pm', 'install', 'add', 'compile', 'bundle', 'doc', 'coverage', 'cache', 'vendor'])
const RUNS_A_SCRIPT = new Set(['run', 'serve'])
/** The options whose name says that they write, which are the ones judged where the place is a variable that can be any file. */
const SAYS_IT_WRITES = /^--(?:redirect-code-traces-to|trace-turbo-(?:path|cfg-file)|perf-(?:basic-)?prof-path|test-rerun-failures|zjit-stats|out(?:file|dir|put)|metafile(?:-md)?|reporter-outfile|(?:cpu|heap)-prof-(?:dir|name)|redirect-warnings|report-(?:dir|directory|filename)|diagnostic-dir|localstorage-file|tls-keylog|logfile|trace-event-file-pattern|test-reporter-destination|crash-report|yjit-log|destination|filename|log|coverdir|junit-path|coverage-dir)$/

/** The variables of the environment that an interpreter or its installer reads, and those of them that name what is only read. */
const OF_AN_INTERPRETER = /^(?:(?:NODE|BUN|DENO|PYTHON|PIP|RUBY|PERL|NPM_CONFIG)\w*|SSLKEYLOGFILE|COVERAGE_FILE)$/i
const NAMES_A_SOURCE = /^(?:NODE_(?:PATH|EXTRA_CA_CERTS|ICU_DATA)|PYTHON(?:PATH|HOME)|PIP_(?:CONFIG_FILE|CERT|FIND_LINKS|REQUIREMENT)|RUBYLIB|PERL5?LIB)$/i

/** The modules of python whose files `opens-otherwise.ts` judges: only what stands behind a `=` is looked at here. */
const MODULES_JUDGED = new Set(['cProfile', 'profile', 'pickletools', 'trace', 'zipapp'])
/** The modules of python that only read or show the files they are given. */
const MODULES_THAT_READ = new Set(['ast', 'base64', 'dis', 'http.server', 'json', 'json.tool', 'tabnanny', 'timeit', 'tokenize', 'unittest'])

/** Those that read a configuration that an option names. What else they are given may be written. */
const HAS_A_CONFIGURATION = new Set(['mypy', 'pytest'])

/** A place that something names to write to. `isPlain` says that the name of the option tells that it writes. */
export type Named = { readonly place: string; readonly isPlain: boolean }
/** The same with the option that names it (null where that is not told), and whether something only goes there. */
type Place = Named & { readonly by: string | null; readonly isOnlyAFolder?: true }

/** The places that the value of an option or a variable may name: the value, and each part of a list in it, without the name in front of a part (`name=place`, `-oplace`). */
export function placesIn(value: string): readonly string[] {
  const parts = /[\s,;]/.test(value) ? [value, ...value.split(/[\s,;]+/)] : [value]
  return [...new Set(parts.flatMap((part) => {
    const bare = part.replace(/^[\w.-]+=/, '')
    return [part, bare, bare.replace(/^(["'])(.*)\1$/s, '$2'), part.replace(/^-[A-Za-z]/, '')]
  }))].filter((one) => one !== '')
}

/** The places in the word of an option: what stands in it, and not the word itself. */
const placesInOption = (word: string): readonly string[] => placesIn(word).filter((one) => one !== word)

/** The places in the value of an option, each with what names it: the option, and for a setting of php (`-d dir=a -d name=b`) its key too. */
const namedPlaces = (value: string, option: string): readonly Pick<Place, 'place' | 'by'>[] => placesIn(value).map((place) => ({ place, by: option === '-d' ? `-d ${/^[\w.-]+(?==)/.exec(value)?.[0] ?? ''}` : option }))

/** The places that the options of an interpreter name, up to the script it runs: what stands behind that is the script's own. */
function byOptions(words: readonly string[]): readonly Place[] {
  const program = toolOf(words[0] ?? '')
  const hasSubcommands = /^=?(?:bun|deno)$/.test(program)
  const found: Place[] = []
  let option: string | null = null
  let isWhole = false
  for (let index = 1; index < words.length; index += 1) {
    const word = words[index] as string
    if (/^-./s.test(word)) {
      const at = word.indexOf('=')
      // node takes `_` for `-` in the name of an option.
      const name = (at === -1 ? word : word.slice(0, at)).replace(/_/g, '-')
      const namer = at === -1 && /^-[A-Za-z]./s.test(word) ? word.slice(0, 2) : name
      // What a module is given is judged with the module.
      if (/^python/.test(program) && /^-[bBdEhiIOPqRsSuvVx]*[cm]/.test(word)) break
      if (goesTo(program, name)) found.push(...placesIn(at === -1 ? (words[index + 1] ?? '') : word.slice(at + 1)).map((place) => ({ place, by: name, isPlain: false, isOnlyAFolder: true as const })))
      // bun takes its configuration only where it is stuck to the option.
      if (at === -1 && /^=?bun$/.test(program) && /^(?:-c|--config)$/.test(name)) continue
      if (goesTo(program, name) || TAKES_CODE.test(name) || READS.has(name)) {
        // The same letter takes nothing in another language (`perl -W`): a word that is an option itself is not its value.
        if (at === -1 && !(words[index + 1] ?? '').startsWith('-')) index += 1
        option = null
        continue
      }
      option = at === -1 ? name : null
      found.push(...namedPlaces(at === -1 ? word.replace(/^-[A-Za-z]?/, '') : word.slice(at + 1), namer).map((one) => ({ ...one, isPlain: SAYS_IT_WRITES.test(name) })))
      continue
    }
    if (hasSubcommands && !isWhole && SUBCOMMANDS.has(word)) {
      isWhole = true
      continue
    }
    if (hasSubcommands && RUNS_A_SCRIPT.has(word)) continue
    const before = option
    option = null
    if (before !== null) found.push(...namedPlaces(word, before).map((one) => ({ ...one, isPlain: SAYS_IT_WRITES.test(before) })))
    if (!isWhole && (before === null || (!TAKES_A_WORD.test(before) && A_SCRIPT.test(word)))) break
  }
  return found
}

/** The option of python that names a module, alone or behind others that take nothing (`-um`), and what stands in the same word. */
const MODULE_OPTION = /^-[bBdEhiIOPqRsSuvVx]*m(.*)$/s

/** The module that python is told to run, and what it is given. */
function moduleOf(words: readonly string[]): { readonly module: string; readonly behind: readonly string[] } | null {
  if (!/^=?python/.test(toolOf(words[0] ?? ''))) return null
  const at = words.findIndex((word, index) => index > 0 && MODULE_OPTION.test(word))
  if (at === -1) return null
  const inWord = MODULE_OPTION.exec(words[at] as string)?.[1] ?? ''
  const [module = '', ...behind] = [...(inWord === '' ? [] : [inWord]), ...words.slice(at + 1)]
  return { module, behind }
}

/** The modules of python that unpack an archive. */
export const UNPACKS: ReadonlySet<string> = new Set(['zipfile', 'tarfile'])

/** The places in which python unpacks an archive with a module of its own: the folder behind the archive, or else the one the line is in. */
export function unpackedByPython(words: readonly string[]): readonly Place[] {
  const { module, behind } = moduleOf(words) ?? { module: '', behind: [] }
  if (!UNPACKS.has(module) || !behind.some((word) => /^(?:-[A-Za-z]*e|--e)/.test(word))) return []
  // Which of the words is the folder is told by options that each version adds to, so any of them may be. It is the one the line is in where there are no more words than the options and the archive take.
  const files = behind.filter((word) => !word.startsWith('-'))
  const taken = behind.filter((word) => /^(?:-[A-Za-z]*e|--(?!e)[a-z-]+|--e[a-z]*)$/.test(word)).length
  return [...files, ...(files.length <= taken ? ['.'] : [])].map((place, index) => ({ place, by: 'words', isPlain: index >= taken }))
}

/** The places that the arguments of a module of python name. */
function byModule(words: readonly string[]): readonly Place[] {
  const told = moduleOf(words)
  if (told === null) return []
  const { module, behind } = told
  if (UNPACKS.has(module)) return unpackedByPython(words)
  if (MODULES_THAT_READ.has(module)) return []
  if (MODULES_JUDGED.has(module)) return behind.filter((word) => /^--[\w-]+=/.test(word)).flatMap((word) => placesInOption(word).map((place) => ({ place, by: word.slice(0, word.indexOf('=')), isPlain: SAYS_IT_WRITES.test(word.slice(0, word.indexOf('='))) })))
  const isRead = (index: number): boolean => HAS_A_CONFIGURATION.has(module) && /^(?:-c|--config-file)(?:=|$)/.test(`${behind[index]?.startsWith('-') === true ? behind[index] : behind[index - 1]}`)
  // The words that stand alone are a list, as the files of a formatter are.
  const by = (index: number): string => {
    // A letter with its value in the same word is one option, however many times it is given (`-Ia -Ib`).
    const stuck = /^-(?:[A-Z].|[a-z][^=]*$)/s.test(behind[index] as string) ? (behind[index] as string).slice(0, 2) : undefined
    return stuck ?? [behind[index], behind[index - 1]].find((word) => word?.startsWith('-') === true)?.split('=')[0] ?? 'words'
  }
  return behind.flatMap((word, index) => (isRead(index) ? [] : (word.startsWith('-') ? placesInOption(word.replace(/^--[\w-]+$/, '')) : placesIn(word)).map((place) => ({ place, by: by(index), isPlain: SAYS_IT_WRITES.test(word.startsWith('--') ? (word.split('=')[0] as string) : (behind[index - 1] ?? '')) }))))
}

/** The places that the variables of the environment name, wherever in a command they are set. */
function byVariables(words: readonly string[]): readonly Place[] {
  return words.flatMap((word) => {
    const [, name, value] = /^([A-Za-z_]\w*)\+?=(.*)$/s.exec(word) ?? []
    return name === undefined || value === undefined || !OF_AN_INTERPRETER.test(name) || NAMES_A_SOURCE.test(name) ? [] : placesIn(value).map((place) => ({ place, by: null, isPlain: false }))
  })
}

/** A place with nothing, and with anything, where a name of bun has a part that it fills in (`[dir]/a`, `a.[ext]`). */
const filledIn = (place: string): readonly string[] => (/\[\w+\]/.test(place) ? [place.replace(/\[\w+\]\/?/g, ''), place.replace(/\[\w+\]/g, '*')] : [])

/** Each place with what names it, or with null where more than one thing does. */
const namersOf = (places: readonly Place[]): ReadonlyMap<string, string | null> => places.reduce((all, { place, by }) => all.set(place, all.has(place) && all.get(place) !== by ? null : by), new Map<string, string | null>())

/** Each place behind each that something else names: a folder may be named in one option and the rest of the path in another. The words of one list, and the values of an option that is given many times, are not put together. */
function together(places: readonly Place[]): readonly string[] {
  const names = namersOf(places.filter(({ isOnlyAFolder }) => isOnlyAFolder !== true).flatMap((one) => [one, ...filledIn(one.place).map((place) => ({ ...one, place }))]).filter(({ place }) => !/^[/~$]/.test(place)))
  return [...namersOf(places)].flatMap(([folder, by]) => {
    checkTime()
    return [...names].flatMap(([name, other]) => (by !== null && by === other ? [] : [`${folder}/${name}`]))
  })
}

/** The places that a command is told to write to beside its code: by the options of an interpreter, by those of a module of python, and by the variables of the environment set in front of it (`words` is the command, `all` its words with what stands in front). */
export function namedForOutput(words: readonly string[], all: readonly string[]): readonly Named[] {
  const places: readonly Place[] = [...(isInterpreter(toolOf(words[0] ?? '')) ? [...byOptions(words), ...byModule(words)] : []), ...byVariables(all)]
  const alone = places.filter(({ isOnlyAFolder }) => isOnlyAFolder !== true)
  const named = [...alone, ...[...alone.flatMap(({ place }) => filledIn(place)), ...together(places)].map((place) => ({ place, isPlain: false }))]
  // Each place is judged once in each folder, by the plainest of what names it.
  return [...named.reduce((found, { place, isPlain }) => found.set(place, isPlain || found.get(place) === true), new Map<string, boolean>())].map(([place, isPlain]) => ({ place, isPlain }))
}
