import { homedir } from 'node:os'
import { join } from 'node:path'

/** A path as written in the configuration: absolute, or under the home directory (`~/...`). A relative one would mean a different place in every process. */
export const isConfigPath = (value: unknown): value is string => typeof value === 'string' && (value.startsWith('/') || value.startsWith('~/')) && value.length > 1

/** Where Claude Code keeps its files when no configuration directory is set: the login a source runs on when it sets no `CLAUDE_CONFIG_DIR`. */
export const DEFAULT_CLAUDE_CONFIG_DIR = '~/.claude'

export function expandHome(path: string): string {
  return path.startsWith('~/') ? join(homedir(), path.slice(2)) : path
}
