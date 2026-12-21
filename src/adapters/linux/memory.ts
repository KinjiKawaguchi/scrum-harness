import { readFileSync } from 'node:fs'

/** The memory a new program can have on Linux: `MemAvailable` of /proc/meminfo (MiB). null when it cannot be read. */
export function linuxFreeMemoryMB(path = '/proc/meminfo'): number | null {
  try {
    const kibibytes = /^MemAvailable:\s+(\d+) kB/m.exec(readFileSync(path, 'utf8'))?.[1]
    return kibibytes === undefined ? null : Math.floor(Number(kibibytes) / 1024)
  } catch {
    return null
  }
}
