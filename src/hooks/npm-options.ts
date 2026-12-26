/**
 * How npm tells its options from the words that it is given, by the names in its own list of options and by the rules of its parser. `npx` moves its words first, and then npm reads them.
 */
import { ownEntry } from './own-entry.ts'

const names = (text: string): ReadonlySet<string> => new Set(text.split(' '))

/** The short names that stand for an option with its value. */
const WITH_VALUE = names('d dd ddd q quiet s silent verbose')
/** The short names that stand for an option that takes no value, and those. */
const SHORT_SWITCHES = names('d dd ddd q quiet s silent verbose desc help local n no porcelain readonly iwr ws a f g l p S B D E O P ? H h v y')
/** The short names that stand for an option that takes one. */
const SHORT_VALUED = names('enjoy-by reg L C w m')
/** The options that take no value. */
const SWITCHES = names(
  'all allow-same-version audit bin-links bypass-2fa commit-hooks dangerously-allow-all-scripts description dev diff-ignore-all-space diff-name-only diff-no-prefix diff-text dry-run engine-strict expect-results force foreground-scripts format-package-lock fund git-tag-version global global-style if-present ignore-scripts include-staged include-workspace-root include-attestations init-private install-links json legacy-bundling legacy-peer-deps link long offline omit-lockfile-registry-resolved optional package-lock package-lock-only parseable allow-scripts-pending allow-scripts-pin prefer-dedupe prefer-offline prefer-online production progress provenance read-only rebuild-bundle save save-bundle save-dev save-exact save-optional save-peer save-prod packages-all shrinkwrap sign-git-commit sign-git-tag strict-peer-deps strict-allow-scripts strict-ssl timing unicode update-notifier usage version versions workspaces workspaces-update yes color',
)
/** The options whose value is the next word, whatever it is. */
const TAKES_ANY = names(
  '_auth access allow-directory allow-file allow-git allow-remote allow-scripts also audit-level auth-type before ca cache cache-max cache-min cafile cert cidr cpu depth diff diff-unified expect-result-count expires fetch-retries fetch-retry-factor fetch-retry-maxtimeout fetch-retry-mintimeout fetch-timeout globalconfig https-proxy include init-author-url init-module init-version init.author.url init.module init.version install-strategy key libc local-address location lockfile-version loglevel logs-dir logs-max name maxsockets min-release-age min-release-age-exclude node-gyp node-options noproxy omit only orgs os otp package packages prefix provenance-file proxy registry replace-registry-host sbom-format sbom-type scopes packages-and-scopes-permission orgs-permission password token-description script-shell searchlimit searchstaleness umask userconfig which workspace' +
    ' enjoy-by reg L C w',
)
/** The options whose value is the next word, where that is no option. */
const TAKES_TEXT = names(
  'call diff-dst-prefix diff-src-prefix editor git heading init-author-email init-author-name init-license init-type init.author.email init.author.name init.license message pack-destination preid save-prefix scope searchexclude searchopts shell tag tag-version-prefix user-agent viewer browser m c',
)

/** What turns an option off, in front of its name. */
const TURNED_OFF = /^(?:no-)+/i
const keyOf = (word: string): string => word.replace(/^-+/, '').replace(/=.*$/s, '')
const isOption = (word: string | undefined): boolean => word !== undefined && word.startsWith('-')
const isEnd = (word: string): boolean => /^-{2,}$/.test(word)
const isSwitch = (key: string): boolean => SWITCHES.has(key) || SHORT_SWITCHES.has(key)
const isKnown = (key: string): boolean => isSwitch(key) || TAKES_ANY.has(key) || TAKES_TEXT.has(key)

/** The names of the options in a word: letters that are no name together are options of one letter each. */
function keysOf(word: string): readonly string[] {
  const key = keyOf(word)
  return !isKnown(key) && key !== '' && [...key].every(isKnown) ? [...key] : [key]
}

/** The options that npm reads as yes or no, and that may be told `null` as well: these, and any other of this list where it is turned off. Those of `TEXTS` take it as a text. */
const TAKES_NULL = names(
  'access also audit-level before depth expect-result-count expect-results expires https-proxy local-address lockfile-version logs-dir min-release-age only optional orgs-permission packages-and-scopes-permission production proxy which workspaces yes',
)
/** The options that take a word of their own where they are turned off (`--no-omit dev`). `color` takes it also where it is not. */
const OWN_WORDS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Object.entries({
    color: 'always', access: 'restricted public private', also: 'dev development', only: 'prod production', omit: 'dev optional peer', include: 'prod dev optional peer', location: 'global user project',
    'allow-directory': 'all none root', 'allow-file': 'all none root', 'allow-git': 'all none root', 'allow-remote': 'all none root', 'auth-type': 'legacy web', 'lockfile-version': '1 2 3', 'install-strategy': 'hoisted nested shallow linked',
    'audit-level': 'info low moderate high critical none', loglevel: 'silent error warn notice http info verbose silly', 'sbom-format': 'cyclonedx spdx', 'sbom-type': 'library application framework',
    'orgs-permission': 'read-only read-write no-access', 'packages-and-scopes-permission': 'read-only read-write read-write-stage-only no-access',
  }).map(([key, words]) => [key, names(words)]),
)
/** The options that take a number where they are turned off, and the ones that take any text. */
const NUMBERS = names('depth expect-result-count expires min-release-age which')
const TEXTS = names('_auth allow-scripts browser ca cert cidr cpu diff key libc min-release-age-exclude name node-options noproxy orgs os otp package packages password replace-registry-host scopes script-shell token-description workspace')
/** The short names of options that are read as yes or no and may be told more than that. */
const LONG: Readonly<Record<string, string>> = { y: 'yes', n: 'no-yes', no: 'no-yes', ws: 'workspaces' }

/** Whether an option that npm reads as yes or no takes the word behind it. */
function switchTakes(key: string, next: string, mayTakeAny: boolean): boolean {
  if (next === 'true' || next === 'false' || (next === 'null' && TAKES_NULL.has(key)) || OWN_WORDS.get(key)?.has(next) === true) return true
  if (next === '') return false
  if (NUMBERS.has(key)) return !Number.isNaN(Number(next))
  if (TEXTS.has(key)) return !/^-[^-]/.test(next)
  return mayTakeAny && !isOption(next)
}

/** Whether an option takes the word behind it. One that is not in the lists takes none; `isUnknownValued` reads it as one that does, as in another version of npm or where a name is cut short. */
function takes(key: string, next: string, isUnknownValued: boolean): boolean {
  if (WITH_VALUE.has(key)) return false
  const name = ownEntry(LONG, key) ?? key
  const named = name.replace(TURNED_OFF, '')
  const isOff = named !== name
  // Behind `no-` a short name is the beginning of a longer one. The words of `local-address` are the numbers of this machine.
  const isUnknown = !isKnown(named) || (isOff && (named === 'local-address' || SHORT_SWITCHES.has(named) || SHORT_VALUED.has(named)))
  if (isOff || isUnknown || named === 'browser' || isSwitch(named)) return switchTakes(named, next, isUnknownValued && isUnknown)
  return !isEnd(next) && (TAKES_ANY.has(named) || !/^-{1,2}[^-]/.test(next))
}

/** The option that holds a line, in each of its spellings. */
const CALL = /^(?:c|call)$/

export type ReadByNpm = {
  /** The words that are no options and no values. */
  readonly args: readonly string[]
  /** The names of its options; one that is turned off is `no-` and its name. */
  readonly options: readonly string[]
  /** The lines in the option for one. The last one counts. */
  readonly calls: readonly string[]
}

/** The words as npm reads them: its options may stand anywhere in front of `--`. */
export function readByNpm(given: readonly string[], isUnknownValued = false): ReadByNpm {
  const words = [...given]
  const args: string[] = []
  const options: string[] = []
  const calls: string[] = []
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at] as string
    if (isEnd(word)) return { args: [...args, ...words.slice(at + 1)], options, calls }
    if (!isOption(word) || word === '-') {
      args.push(word)
      continue
    }
    // What stands behind `=` is read as the next word, and letters that stand together as one option each.
    const isJoined = word.includes('=')
    if (isJoined) words.splice(at + 1, 0, word.slice(word.indexOf('=') + 1))
    const [key = '', ...letters] = keysOf(word)
    words.splice(at + 1, 0, ...letters.map((letter) => `--${letter}`))
    const next = words[at + 1]
    // An option that npm does not know has what stands behind its `=` for its value.
    const isValued = next !== undefined && (takes(key, next, isUnknownValued) || (isJoined && !isKnown(key) && !TURNED_OFF.test(key)))
    if (CALL.test(key)) calls.push(isValued ? next : '')
    options.push(isValued && next === 'false' ? `no-${key}` : key)
    if (isValued) at += 1
  }
  return { args, options, calls }
}

/** The options that `npx` takes off, and those of them that have a value. */
const REMOVED = names('always-spawn ignore-existing shell-auto-fallback npm node-arg n')
const NPX_SWITCHES = names('always-spawn ignore-existing shell-auto-fallback no-install browser')
/** The short names that `npx` writes out as `--no-…`, which it does not know for a switch. */
const WRITTEN_OUT = names('no local')
/** The options that `npx` gives another name. */
const RENAMED: Readonly<Record<string, string>> = { p: '--package', shell: '--script-shell', 'no-install': '--no-yes' }
/** The options of `npx` whose value is the next word even where that looks like an option. */
const ALWAYS_TAKES = names('npm node-arg n package p cache userconfig call c shell')

/** The words of `npx` as npm reads them: `npx` puts a `--` in front of the first word that it takes for the program. */
export function readByNpx(given: readonly string[], isUnknownValued = false): ReadByNpm {
  const words = [...given]
  const own: string[] = []
  let at = 0
  while (at < words.length && isOption(words[at]) && words[at] !== '--') {
    const key = keyOf(words[at] as string)
    // A short name is written out, and what stands behind its `=` is then a word of its own.
    if ((SHORT_SWITCHES.has(key) || SHORT_VALUED.has(key)) && key !== 'p') words.splice(at, 1, ...(words[at] as string).replace(/^-+/, '--').split(/=(.*)/s, 2))
    const word = words[at] as string
    const hasSwitch = NPX_SWITCHES.has(key) || (isSwitch(key) && !WRITTEN_OUT.has(key) && !ALWAYS_TAKES.has(key))
    const end = at + (!word.includes('=') && !hasSwitch && (ALWAYS_TAKES.has(key) || !isOption(words[at + 1])) ? 2 : 1)
    const renamed = ownEntry(RENAMED, key)
    if (!REMOVED.has(key)) own.push(renamed === undefined ? word : key === 'no-install' ? renamed : word.replace(/^[^=]*/, renamed), ...words.slice(at + 1, end))
    at = end
  }
  return readByNpm(at >= words.length ? own : [...own, '--', ...words.slice(words[at] === '--' ? at + 1 : at)], isUnknownValued)
}
