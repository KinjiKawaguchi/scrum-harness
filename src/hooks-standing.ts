import { isToolPattern } from './command-tools.ts'
import { groups, type HookEntry, type HookGroup } from './install.ts'

/**
 * What keeps the harness's hooks of a settings file from running as an install wrote them:
 * - `unread`: the file is missing or is no settings file
 * - `gone`: a hook of an install is not there, or not as an install writes it, or the file switches all hooks off
 * - `emptied`: the hooks stand there, and the file's `env` sets a name that decides what they do
 * `what` names the hook or the setting, and never holds a value or a command of the file, which may be a secret.
 */
export type HookGap = { readonly kind: 'unread' | 'gone' | 'emptied'; readonly what: string }

/** What a settings file says of the hooks: the gaps, the checkouts its hooks run from, and the hooks and plugins that are not the harness's. */
export type StandingHooks = {
  readonly gaps: readonly HookGap[]
  /** Each `<checkout>/bin/scrum` that a hook of the harness runs */
  readonly bins: readonly string[]
  readonly others: readonly OtherHook[]
}

/** A hook that is not the harness's, or a plugin that is on: `text` tells one from another and is only for a fingerprint, `label` is for a person. */
export type OtherHook = { readonly label: string; readonly text: string }

/** The name of the gap where the file switches all hooks off. */
const EVERY_HOOK = 'every hook (`disableAllHooks`)'
export const isSwitchedOff = ({ what }: HookGap): boolean => what === EVERY_HOOK
/** Whether the hook of the guard itself is not on, by which calls are refused. */
export const isGuardGone = (gap: HookGap): boolean => gap.what === 'the hook of PreToolUse' || isSwitchedOff(gap)

type Fields = Readonly<Record<string, unknown>>

/** The command of an install in full: a plain path and the subcommand, with nothing in front of it or between. */
const PLAIN_COMMAND = /^(\/[^\s\"'`$&|;<>()\\*?[\]{}#~!]*\/bin\/scrum) (hook \w+|watch)$/

/** The names that decide what runs in front of a hook of the harness or in its place, which programs it finds, what its node loads, which state it reads, and whom it takes the session for. */
const DECIDES = /^(?:PATH|HOME|SHELL|ZDOTDIR|BASH_ENV|LD_\w*|DYLD_\w*|CLAUDE_CODE_SHELL\w*|NODE_(?!ENV$|EXTRA_CA_CERTS$)\w*|SCRUM_\w*|CLAUDE_CONFIG_DIR|CODEX_HOME)$/

/** A field an install writes in a hook. Another one can keep it from running or from being waited for. */
const OWN_FIELDS = new Set(['type', 'command', 'timeout', 'asyncRewake', 'onFailure'])

const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)
const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : [])

type Standing = { readonly event: string; readonly matcher: unknown; readonly entry: Fields }

function standingIn(hooks: unknown): readonly Standing[] {
  if (!isFields(hooks)) return []
  return Object.entries(hooks).flatMap(([event, list]) =>
    listOf(list)
      .filter(isFields)
      .flatMap((group) => listOf(group.hooks).filter(isFields).map((entry) => ({ event, matcher: group.matcher, entry }))),
  )
}

const commandIn = (entry: Fields): string | undefined => (typeof entry.command === 'string' ? entry.command : undefined)
const subcommandOf = (command: string | undefined): string | undefined => PLAIN_COMMAND.exec(command ?? '')?.[2]

/** The tools a matcher names, or null when it stands for all of them. One with a piece of any other form may hold each name and reach none of the tools, so it counts as reaching none. */
function toolsOf(matcher: unknown): readonly string[] | null {
  if (matcher === undefined || matcher === '' || matcher === '*' || matcher === '.*') return null
  const tools = typeof matcher === 'string' ? matcher.split('|') : []
  return tools.every(isToolPattern) ? tools : []
}

/** Whether the hook in the file does what the one of an install does: the same kind, no shorter time, the same way when it fails, and no field that an install does not write. The watch's time is each team's own (M-WATCH-HOOK-SHORT). */
function doesAsMuch(found: Fields, own: HookEntry): boolean {
  const isWatch = own.asyncRewake === true
  const isLongEnough = isWatch || found.timeout === undefined || (typeof found.timeout === 'number' && found.timeout >= (own.timeout ?? 0))
  return found.type === own.type && isLongEnough && (found.asyncRewake === true) === isWatch && (own.onFailure === undefined || found.onFailure === own.onFailure) && Object.keys(found).every((name) => OWN_FIELDS.has(name))
}

function isCovered(standing: readonly Standing[], event: string, group: HookGroup, own: HookEntry): boolean {
  const same = standing.filter((one) => one.event === event && subcommandOf(commandIn(one.entry)) === subcommandOf(own.command) && doesAsMuch(one.entry, own))
  const reached = same.map((one) => toolsOf(one.matcher))
  if (reached.includes(null)) return true
  const wanted = toolsOf(group.matcher)
  const all = new Set(reached.flatMap((tools) => tools ?? []))
  return wanted !== null && wanted.every((tool) => all.has(tool))
}

/** Any checkout will do for the comparison: which one the hooks run from is judged on its own. */
const ANY_BIN = '/any/bin/scrum'

function missingHooks(standing: readonly Standing[], tools: readonly string[]): readonly HookGap[] {
  return Object.entries(groups(ANY_BIN, tools)).flatMap(([event, list]) =>
    list.flatMap((group) => group.hooks.filter((own) => !isCovered(standing, event, group, own)).map((own) => ({ kind: 'gone' as const, what: `${subcommandOf(own.command) === 'watch' ? 'the watch' : 'the hook'} of ${event}` }))),
  )
}

/** A name in the file may be any text, and a finding is read by an agent: only what looks like a name is passed on, and no more of it than a name has. */
const LONGEST_NAME = 40
const EVENT_NAME = /^[A-Za-z]{1,40}$/

function otherHooks(standing: readonly Standing[], settings: Fields): readonly OtherHook[] {
  const hooks = standing.filter(({ entry }) => subcommandOf(commandIn(entry)) === undefined).map(({ event, matcher, entry }) => ({ label: EVENT_NAME.test(event) ? `a hook of ${event}` : 'a hook of an event with no name of that form', text: JSON.stringify([event, matcher ?? null, entry]) }))
  const plugins = Object.entries(isFields(settings.enabledPlugins) ? settings.enabledPlugins : {})
    .filter(([, isOn]) => isOn !== false)
    .map(([name]) => ({ label: 'a plugin', text: JSON.stringify(['plugin', name]) }))
  return [...hooks, ...plugins]
}

/** What a person does about the gaps of the settings file in a directory, as the rest of a sentence. An install writes the hooks, and takes nothing out of the file that is not the harness's. */
export function wayToMend(gaps: readonly HookGap[], dir: string): string {
  const names = gaps.filter(({ kind }) => kind === 'emptied').map(({ what }) => `\`${what}\``)
  const takenOut = [...(gaps.some(isSwitchedOff) ? ['`disableAllHooks`'] : []), ...(names.length === 0 ? [] : [`${names.join(', ')} in \`env\``])]
  const isInstalled = gaps.every((gap) => gap.kind === 'emptied' || isSwitchedOff(gap))
  return [...(takenOut.length === 0 ? [] : [`take ${takenOut.join(' and ')} out of ${dir}/settings.json`]), ...(isInstalled ? [] : [`run \`scrum install --dir ${dir}\``])].join(', ')
}

/** Compares a settings file, as it was parsed (null when it is missing or could not be), with what an install writes there. `tools` are the configured `hookTools`. */
export function standingHooks(settings: unknown, tools: readonly string[] = []): StandingHooks {
  if (!isFields(settings)) return { gaps: [{ kind: 'unread', what: 'the file' }], bins: [], others: [] }
  const standing = standingIn(settings.hooks)
  const switchedOff: readonly HookGap[] = settings.disableAllHooks === undefined || settings.disableAllHooks === false ? [] : [{ kind: 'gone', what: EVERY_HOOK }]
  const emptied = Object.keys(isFields(settings.env) ? settings.env : {}).filter((name) => DECIDES.test(name)).map((name) => ({ kind: 'emptied' as const, what: name.slice(0, LONGEST_NAME) }))
  const bins = standing.flatMap(({ entry }) => PLAIN_COMMAND.exec(commandIn(entry) ?? '')?.[1] ?? [])
  return { gaps: [...switchedOff, ...missingHooks(standing, tools), ...emptied], bins: [...new Set(bins)], others: otherHooks(standing, settings) }
}
