import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { SessionDirectory } from '../../ports/index.ts'
import { isPidAlive } from '../../store.ts'
import type { ActivityState, SessionSignal } from '../../team/types.ts'
import { claudeConfigDirs, projectsDirs, sessionsDirs, settingsPaths } from './config-dirs.ts'
import { readHookFiles } from './hook-files.ts'
import { commandLineOf, hasAgencyEntry } from './process-args.ts'
import { claudeCodeTurnError, claudeCodeVersion } from './turn-error.ts'
import { readWatchHookTimeouts } from './watch-hooks.ts'

type SessionRecord = { readonly pid?: unknown; readonly sessionId?: unknown; readonly name?: unknown }

export function findSessionName(records: readonly SessionRecord[], sessionId: string): string | null {
  const record = records.find((one) => one.sessionId === sessionId)
  return typeof record?.name === 'string' ? record.name : null
}

/**
 * Parses the first complete JSON object of a record and ignores whatever follows it. Claude Code overwrites a record in place, so when the new text is
 * shorter than the old one the tail of the old text is left behind (a stray `}`), and the record as a whole is not valid JSON.
 */
export function parseRecordText(text: string): SessionRecord | null {
  let depth = 0
  let isInString = false
  let isEscaped = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (isInString) {
      if (isEscaped) isEscaped = false
      else if (char === '\\') isEscaped = true
      else if (char === '"') isInString = false
      continue
    }
    if (char === '"') isInString = true
    if (char === '{') depth += 1
    if (char === '}') depth -= 1
    if (char === '}' && depth === 0) return parseObject(text.slice(0, index + 1))
  }
  return null
}

function parseObject(text: string): SessionRecord | null {
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null ? (value as SessionRecord) : null
  } catch {
    return null
  }
}

/** Reads ~/.claude/sessions/<pid>.json. It is Claude Code's internal record, so anything unreadable is discarded. */
export function readSessionRecords(dir: string): readonly SessionRecord[] {
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith('.json'))
      .flatMap((name) => {
        try {
          const record = parseRecordText(readFileSync(join(dir, name), 'utf8'))
          return record === null ? [] : [record]
        } catch {
          return []
        }
      })
  } catch {
    return []
  }
}

/** The records of every session folder, one after the other. */
export function readSessionRecordsIn(dirs: readonly string[]): readonly SessionRecord[] {
  return dirs.flatMap((dir) => readSessionRecords(dir))
}

const SESSION_STATUS: Readonly<Record<string, ActivityState>> = {
  busy: 'busy',
  shell: 'busy',
  idle: 'idle',
  waiting: 'waiting',
}

const toIso = (value: unknown): string | null => (typeof value === 'number' ? new Date(value).toISOString() : null)

/**
 * Turns ~/.claude/sessions/<pid>.json (Claude Code's internal record, whose format is not public) into a signal.
 * Returns null when the shape is unreadable, so that only the hook heartbeat drives it.
 */
export function parseSessionFile(raw: unknown, isAlive: (pid: number) => boolean): SessionSignal | null {
  if (typeof raw !== 'object' || raw === null) return null
  const record = raw as Record<string, unknown>
  const state = SESSION_STATUS[String(record.status)]
  const { pid, sessionId, name } = record
  const at = toIso(record.statusUpdatedAt)
  if (state === undefined || typeof name !== 'string' || typeof sessionId !== 'string') return null
  if (typeof pid !== 'number' || at === null) return null
  return { sessionId, name, state, since: at, updatedAt: at, isAlive: isAlive(pid), nameSince: toIso(record.nameSince) }
}

/**
 * The names of the live sessions whose record is in the i-th session folder, which belongs to the i-th settings file: only when the folders and the settings
 * files are the same number, so that they pair up (an environment variable that replaces one list and not the other breaks the pairing, and then it is not known).
 */
function liveSessionNamesIn(dirs: readonly string[], settings: readonly string[], index: number): readonly string[] | null {
  const dir = dirs[index]
  if (dirs.length !== settings.length || dir === undefined) return null
  return readSessionRecords(dir).flatMap((record) => {
    const signal = parseSessionFile(record, isPidAlive)
    return signal !== null && signal.isAlive ? [signal.name] : []
  })
}

/** Whether the i-th session folder and the i-th settings file stand in one directory: with only one of the two lists replaced by an environment variable they do not, though the lists may be as long. */
const isSameDirectory = (dirs: readonly string[], settings: readonly string[], index: number): boolean => dirname(dirs[index] ?? '') === dirname(settings[index] ?? '')

/** Re-reads Claude Code's session records (`sessions` in each configuration directory; SCRUM_SESSIONS_DIR replaces them with one folder) on every read. */
export function claudeCodeSessions(dirs: readonly string[] = sessionsDirs(claudeConfigDirs(undefined)), projects: readonly string[] = projectsDirs(claudeConfigDirs(undefined)), settings: readonly string[] = settingsPaths(claudeConfigDirs(undefined))): SessionDirectory {
  return {
    watchHookTimeouts: () => readWatchHookTimeouts(settings, (index) => liveSessionNamesIn(dirs, settings, index)),
    hookFiles: (tools) => readHookFiles(settings, (index) => (isSameDirectory(dirs, settings, index) ? liveSessionNamesIn(dirs, settings, index) : null), tools),
    turnError: (sessionId) => claudeCodeTurnError(projects, sessionId),
    version: (sessionId) => claudeCodeVersion(projects, sessionId),
    hasMcpEntry: (sessionId) => {
      const record = readSessionRecordsIn(dirs).find((one) => one.sessionId === sessionId)
      const line = typeof record?.pid === 'number' ? commandLineOf(record.pid) : null
      return line === null ? null : hasAgencyEntry(line)
    },
    find: (sessionId) => {
      const records = readSessionRecordsIn(dirs)
      const record = records.find((one) => one.sessionId === sessionId)
      return { name: findSessionName(records, sessionId), pid: typeof record?.pid === 'number' ? record.pid : null }
    },
    signals: () =>
      readSessionRecordsIn(dirs).flatMap((record) => {
        const signal = parseSessionFile(record, isPidAlive)
        return signal === null ? [] : [signal]
      }),
  }
}
