import { statSync } from 'node:fs'
import { join } from 'node:path'
import { configPath, loadConfig, type Config } from './config.ts'

/** When a file was last written, or null when it cannot be read. */
function writtenAt(path: string): number | null {
  try {
    return statSync(path).mtimeMs
  } catch {
    return null
  }
}

/** What the configuration is made from, as the times of its two files: the configuration file, and the settings the org's definition gave (`applySettings`). Null when the configuration file cannot be read. */
function sourcesWrittenAt(dir: string): string | null {
  const file = writtenAt(configPath(dir))
  return file === null ? null : `${file}:${writtenAt(join(dir, 'talk', 'applied-settings.json')) ?? ''}`
}

/**
 * The configuration just read, or what the process had when it is not one: the last good configuration stays in use while the file cannot be read or is not valid. The same
 * holds for the settings the org's definition gave: while their file cannot be read, the sections taken from them stay as they were (the finding still says the file is unreadable).
 */
function keepingOperations(current: Config, read: Config | null): Config {
  if (read === null) return current
  const kept = current.orgOperations
  if (read.orgOperations?.isUnreadable !== true || kept === undefined || kept.taken.length === 0) return read
  return { ...current, orgOperations: { ...kept, isUnreadable: true } }
}

/**
 * The configuration as its files have it now, for a process that lives for hours (a watch). Two `stat`s for each call; the files are read again only when
 * a time changed, and the last good configuration stays in use while the file cannot be read or is not valid at that moment.
 */
export function followConfig(dir: string, started: Config): () => Config {
  let current = started
  let seen = sourcesWrittenAt(dir)
  return () => {
    const written = sourcesWrittenAt(dir)
    if (written !== null && written !== seen) {
      seen = written
      current = keepingOperations(current, loadConfig(dir))
    }
    return current
  }
}
