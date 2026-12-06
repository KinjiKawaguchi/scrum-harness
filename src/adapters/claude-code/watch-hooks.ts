import { existsSync } from 'node:fs'
import { isOurCommand } from '../../install.ts'
import type { WatchHookTimeout } from '../../ports/index.ts'
import { readJson } from '../../store.ts'

type Entry = { readonly command?: unknown; readonly timeout?: unknown }
type Settings = { readonly hooks?: Readonly<Record<string, readonly { readonly hooks?: readonly Entry[] }[]>> }

const isWatchCommand = (command: unknown): boolean => typeof command === 'string' && isOurCommand(command) && command.endsWith(' watch')

/** The `timeout` of each `scrum watch` hook in a settings file, in seconds; null for one that has none or one that is not a number. */
export function watchTimeoutsIn(settings: Settings): readonly (number | null)[] {
  return Object.values(settings.hooks ?? {})
    .flatMap((groups) => (Array.isArray(groups) ? groups : []))
    .flatMap((group) => (Array.isArray(group?.hooks) ? group.hooks : []))
    .filter((entry) => isWatchCommand(entry?.command))
    .map((entry) => (typeof entry.timeout === 'number' && Number.isFinite(entry.timeout) ? entry.timeout : null))
}

/**
 * What each settings file that exists says of the harness's watch hook: the shortest timeout among its `scrum watch` entries, and the live sessions under its
 * directory (`sessionsOf(i)`: null when the directory of the i-th file is not known). A file that cannot be read, or holds no watch hook, is left out: it is not a
 * file the harness installed into (the installer's own check says that a directory has no hooks at all).
 */
export function readWatchHookTimeouts(paths: readonly string[], sessionsOf: (index: number) => readonly string[] | null = () => null): readonly WatchHookTimeout[] {
  return paths.flatMap((path, index) => {
    if (!existsSync(path)) return []
    const timeouts = watchTimeoutsIn(readJson<Settings>(path, {}))
    if (timeouts.length === 0) return []
    return [{ path, seconds: timeouts.includes(null) ? null : Math.min(...(timeouts as readonly number[])), sessions: sessionsOf(index) }]
  })
}
