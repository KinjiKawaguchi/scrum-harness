import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { writeJson, type Paths } from './store.ts'

/** The mark of the hooks that were added in the path of `bin/scrum`, which every checkout called `scrum-harness` has. A checkout with another name has none: see `isOurCommand`. */
export const MARKER = 'scrum-harness'

/** What the harness writes as a hook command whatever the checkout is called: `<path>/bin/scrum hook <Event>` or `<path>/bin/scrum watch`. */
const OWN_COMMAND = /\/bin\/scrum (hook [A-Za-z]+|watch)$/

/** Whether a command of a hook in a settings file is one the harness added, from any checkout of it: by its shape, or by the mark in its path. */
export const isOurCommand = (command: string | undefined): boolean => command !== undefined && (command.includes(MARKER) || OWN_COMMAND.test(command))

type HookEntry = { readonly type: string; readonly command?: string; readonly timeout?: number; readonly asyncRewake?: boolean }
type HookGroup = { readonly matcher?: string; readonly hooks: readonly HookEntry[] }
type Settings = { readonly hooks?: Readonly<Record<string, readonly HookGroup[]>> } & Record<string, unknown>

/** timeout applies to asyncRewake hooks, so it is set slightly longer than the watch's upper limit (50 minutes; hours while the owner's messages are on). */
const WATCH_TIMEOUT_SECONDS = 3100

function groups(bin: string, tools: readonly string[], watchSeconds: number): Readonly<Record<string, readonly HookGroup[]>> {
  const hook = (event: string, timeout: number): HookEntry => ({ type: 'command', command: `${bin} hook ${event}`, timeout })
  const watch: HookEntry = { type: 'command', command: `${bin} watch`, asyncRewake: true, timeout: watchSeconds }
  return {
    SessionStart: [{ hooks: [hook('SessionStart', 30), watch] }],
    UserPromptSubmit: [{ hooks: [hook('UserPromptSubmit', 15)] }],
    // Bash and the tools that write files (the guard also refuses an agent a write of the harness's configuration or message store while messages are on)
    PreToolUse: [{ matcher: ['Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', ...tools].join('|'), hooks: [hook('PreToolUse', 10)] }],
    PostToolUse: [{ hooks: [hook('PostToolUse', 30)] }],
    Stop: [{ hooks: [hook('Stop', 15), watch] }],
    // A turn that ended because the subscription refused it: the harness moves the member to a login with room (see members/move.ts)
    StopFailure: [{ hooks: [hook('StopFailure', 10)] }],
    Notification: [{ matcher: 'permission_prompt', hooks: [hook('Notification', 10)] }],
    SessionEnd: [{ hooks: [hook('SessionEnd', 10)] }],
  }
}

const isOurs = (group: HookGroup): boolean => group.hooks.some((hook) => isOurCommand(hook.command))

export function withoutHooks(settings: Settings): Settings {
  const entries = Object.entries(settings.hooks ?? {})
    .map(([event, list]) => [event, list.filter((group) => !isOurs(group))] as const)
    .filter(([, list]) => list.length > 0)
  const { hooks: _hooks, ...rest } = settings
  return entries.length === 0 ? rest : { ...rest, hooks: Object.fromEntries(entries) }
}

/** `tools` are names (regular expressions) of tools besides Bash whose calls the write guard also reads, for example the tools of an MCP server (`mcp__<server>__.*`). */
export function withHooks(settings: Settings, bin: string, tools: readonly string[] = [], watchSeconds: number = WATCH_TIMEOUT_SECONDS): Settings {
  const base = withoutHooks(settings).hooks ?? {}
  const ours = groups(bin, tools, watchSeconds)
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
