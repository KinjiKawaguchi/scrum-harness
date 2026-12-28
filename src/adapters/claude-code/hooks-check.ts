import { join } from 'node:path'
import { type HookGap, standingHooks } from '../../hooks-standing.ts'
import { readSettings } from './hook-files.ts'

/** What keeps the harness's hooks from running as an install writes them in the `settings.json` of a Claude Code configuration directory; nothing where they stand. A file that is missing or unreadable is a gap of its own. */
export const claudeHookGaps = (configDir: string, tools: readonly string[] = []): readonly HookGap[] => standingHooks(readSettings(join(configDir, 'settings.json')), tools).gaps
