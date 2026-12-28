import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { COMMAND_MATCHERS, isToolPattern } from './command-tools.ts'
import { writeJson, type Paths } from './store.ts'

/**
 * The events the harness writes a hook for. `groups()` has exactly these keys (its type says so, so an event cannot be added there without being added here),
 * and the shape of the harness's own commands is built from them.
 */
export const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'StopFailure', 'Notification', 'SessionEnd'] as const
type HookEvent = (typeof HOOK_EVENTS)[number]

/** What the harness writes as a hook command, whatever the checkout is called: `<path>/bin/scrum hook <one of its events>` or `<path>/bin/scrum watch`. */
const OWN_COMMAND = new RegExp(`/bin/scrum (hook (${HOOK_EVENTS.join('|')})|watch)$`)

/**
 * Whether a command of a hook in a settings file is one the harness added, from any checkout of it. Only the shape of what the installer writes counts: every
 * command it ever wrote is of this shape (its events have only been added to), and a command that merely mentions the project, or has another event or
 * subcommand, is someone else's and is left alone.
 */
export const isOurCommand = (command: string | undefined): boolean => command !== undefined && OWN_COMMAND.test(command)

export type HookEntry = { readonly type: string; readonly command?: string; readonly timeout?: number; readonly asyncRewake?: boolean; readonly onFailure?: 'continue' | 'block' }
export type HookGroup = { readonly matcher?: string; readonly hooks: readonly HookEntry[] }
type Settings = { readonly hooks?: Readonly<Record<string, readonly HookGroup[]>> } & Record<string, unknown>

/** timeout applies to asyncRewake hooks, so it is set slightly longer than the watch's upper limit (50 minutes; hours while the owner's messages are on). */
const WATCH_TIMEOUT_SECONDS = 3100

/** The hooks that an install writes, by their event. What stands in a settings file is compared with the same list (hooks-standing.ts). */
export function groups(bin: string, tools: readonly string[] = [], watchSeconds: number = WATCH_TIMEOUT_SECONDS): Readonly<Record<HookEvent, readonly HookGroup[]>> {
  const hook = (event: HookEvent, timeout: number, onFailure?: 'block'): HookEntry => ({ type: 'command', command: `${bin} hook ${event}`, timeout, ...(onFailure === undefined ? {} : { onFailure }) })
  const watch: HookEntry = { type: 'command', command: `${bin} watch`, asyncRewake: true, timeout: watchSeconds }
  return {
    SessionStart: [{ hooks: [hook('SessionStart', 30), watch] }],
    UserPromptSubmit: [{ hooks: [hook('UserPromptSubmit', 15)] }],
    // The tools that run a command line (command-tools.ts), the tools that write files (the guard also refuses an agent a write of the harness's configuration or message store while messages are on), and the tools that read them, which
    // the guard keeps from the folders of keys. It is the guard: a call is stopped
    // when this hook times out, ends with an error, writes what cannot be read, or is not there (Claude Code 2.1.295 and later; an earlier one does not know the setting).
    PreToolUse: [{ matcher: [...COMMAND_MATCHERS, 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Read', 'Grep', 'Glob', ...tools].join('|'), hooks: [hook('PreToolUse', 10, 'block')] }],
    PostToolUse: [{ hooks: [hook('PostToolUse', 30)] }],
    Stop: [{ hooks: [hook('Stop', 15), watch] }],
    // A turn that ended because the subscription refused it: the harness moves the member to a login with room (see members/move.ts)
    StopFailure: [{ hooks: [hook('StopFailure', 10)] }],
    Notification: [{ matcher: 'permission_prompt', hooks: [hook('Notification', 10)] }],
    SessionEnd: [{ hooks: [hook('SessionEnd', 10)] }],
  }
}

/** The longest `timeout` among the `scrum watch` hooks of a settings file, in seconds; 0 when it has none. */
function longestWatchTimeout(settings: Settings): number {
  const entries = Object.values(settings.hooks ?? {}).flatMap((list) => list.flatMap((group) => group.hooks))
  return Math.max(0, ...entries.filter((entry) => isOurCommand(entry.command) && entry.command?.endsWith(' watch') === true).map((entry) => (typeof entry.timeout === 'number' && Number.isFinite(entry.timeout) ? entry.timeout : 0)))
}

/** The group without the hooks the harness added; the group itself when it held none of them, and nothing when nothing else is left in it. A user's own hook stays, with the group's matcher. */
function withoutOurEntries(group: HookGroup): HookGroup | null {
  const kept = group.hooks.filter((hook) => !isOurCommand(hook.command))
  if (kept.length === group.hooks.length) return group
  return kept.length === 0 ? null : { ...group, hooks: kept }
}

export function withoutHooks(settings: Settings): Settings {
  const entries = Object.entries(settings.hooks ?? {})
    .map(([event, list]) => [event, list.flatMap((group) => withoutOurEntries(group) ?? [])] as const)
    .filter(([, list]) => list.length > 0)
  const { hooks: _hooks, ...rest } = settings
  return entries.length === 0 ? rest : { ...rest, hooks: Object.fromEntries(entries) }
}

/** The tools besides the harness's own that its guard is given in a settings file: those that this or another team's install named there. */
function toolsNamed(settings: Settings): readonly string[] {
  const own = new Set(groups('', []).PreToolUse.flatMap(({ matcher = '' }) => matcher.split('|')))
  const ours = (settings.hooks?.PreToolUse ?? []).filter((group) => group.hooks.some((hook) => isOurCommand(hook.command)))
  return ours.flatMap(({ matcher }) => (typeof matcher === 'string' ? matcher.split('|') : [])).filter((tool) => isToolPattern(tool) && !own.has(tool))
}

/** `tools` are names (regular expressions) of tools besides Bash whose calls the write guard also reads, for example the tools of an MCP server (`mcp__<server>__.*`). */
export function withHooks(settings: Settings, bin: string, tools: readonly string[] = [], watchSeconds: number = WATCH_TIMEOUT_SECONDS): Settings {
  const base = withoutHooks(settings).hooks ?? {}
  // Several teams can share a settings file while the watch's length is each team's own, so an install never lowers the timeout another team's install raised.
  // For the same reason it keeps the tools that another one gave the guard to read: a tool more costs little, and a team's tool that is left out goes unread.
  const read = [...new Set([...tools, ...toolsNamed(settings)])]
  const ours: Readonly<Record<string, readonly HookGroup[]>> = groups(bin, read, Math.max(watchSeconds, longestWatchTimeout(settings)))
  const events = [...new Set([...Object.keys(base), ...Object.keys(ours)])]
  const hooks = Object.fromEntries(events.map((event) => [event, [...(base[event] ?? []), ...(ours[event] ?? [])]]))
  return { ...settings, hooks }
}

/**
 * Takes a copy of settings.json and then rewrites the hooks. A configuration directory that has no settings.json yet gets one (there is nothing to copy);
 * the returned backup is null then.
 */
export function updateSettings(settingsPath: string, change: (settings: Settings) => Settings): string | null {
  const isNew = !existsSync(settingsPath)
  const backup = `${settingsPath}.bak-scrum-harness`
  if (!isNew) copyFileSync(settingsPath, backup)
  const current = isNew ? {} : (JSON.parse(readFileSync(settingsPath, 'utf8')) as Settings)
  if (isNew) mkdirSync(dirname(settingsPath), { recursive: true })
  writeFileSync(settingsPath, `${JSON.stringify(change(current), null, 2)}\n`)
  return isNew ? null : backup
}

/** If there is no config, copies the example. The example's values must be adjusted to match the board. */
export function ensureConfig(p: Paths): boolean {
  const path = `${p.dir}/config.json`
  if (existsSync(path)) return false
  writeJson(path, JSON.parse(readFileSync(new URL('../config.example.json', import.meta.url), 'utf8')))
  return true
}
