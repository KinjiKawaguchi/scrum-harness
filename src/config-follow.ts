import { statSync } from 'node:fs'
import { configPath, loadConfig, type Config } from './config.ts'

/** When the configuration file was last written, or null when it cannot be read. */
function writtenAt(dir: string): number | null {
  try {
    return statSync(configPath(dir)).mtimeMs
  } catch {
    return null
  }
}

/**
 * The configuration as the file has it now, for a process that lives for hours (a watch). One `stat` of the file for each call; the file is read again only when
 * its time changed, and the last good configuration stays in use while the file cannot be read or is not valid at that moment.
 */
export function followConfig(dir: string, started: Config): () => Config {
  let current = started
  let seen = writtenAt(dir)
  return () => {
    const written = writtenAt(dir)
    if (written !== null && written !== seen) {
      seen = written
      current = loadConfig(dir) ?? current
    }
    return current
  }
}
