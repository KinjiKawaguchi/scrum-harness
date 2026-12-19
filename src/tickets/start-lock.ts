import { spawnSync } from 'node:child_process'
import { statSync } from 'node:fs'
import { releaseLock, tryLock } from '../store.ts'

/** The ticket's start lock names a pid, and a pid can be given to another process after the one that held the lock died (soon after a restart, the pids are small and given again). */
const START_SLACK_MS = 2_000

/** When the process `pid` started (`ps` knows it on both systems the harness runs on), or null when it cannot be told. */
export function processStartedAt(pid: number): number | null {
  const run = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 5_000, env: { ...process.env, LC_ALL: 'C' } })
  if (run.status !== 0) return null
  const at = Date.parse(run.stdout.trim())
  return Number.isNaN(at) ? null : at
}

function writtenAt(path: string): number | null {
  try {
    return statSync(path).mtimeMs
  } catch {
    return null
  }
}

/**
 * Takes the lock of a ticket's start, without waiting. A holder that is gone is taken over, and so is one whose pid runs another process: the process that holds
 * the lock started before it wrote the lock, so a process of that pid that started after the lock was written is not the holder. When the start time cannot be
 * told, a live pid holds the lock, as for any other lock.
 */
export function takeStartLock(path: string, startedAt: (pid: number) => number | null = processStartedAt): boolean {
  const isAlive = (pid: number): boolean => {
    try {
      process.kill(pid, 0)
    } catch {
      return false
    }
    const started = startedAt(pid)
    const written = writtenAt(path)
    return !(started !== null && written !== null && started > written + START_SLACK_MS)
  }
  return tryLock(path, { isAlive })
}

export const releaseStartLock = releaseLock
