import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { releaseLock, tryLock } from '../store.ts'

/** The ticket's start lock names a pid, and a pid can be given to another process after the one that held the lock died (soon after a restart, the pids are small and given again). */
const START_SLACK_MS = 2_000

/** Clock ticks a second in `/proc/<pid>/stat`: 100 on every Linux the harness runs on. */
const LINUX_TICKS_PER_SECOND = 100

/** When the process `pid` started, from `/proc` (the 22nd field of `/proc/<pid>/stat`, in ticks after the boot time of `/proc/stat`). Null when it cannot be read. */
function linuxStartedAt(pid: number): number | null {
  try {
    return startFromProc(readFileSync(`/proc/${pid}/stat`, 'utf8'), readFileSync('/proc/stat', 'utf8'))
  } catch {
    return null
  }
}

/** The start time in milliseconds from the text of `/proc/<pid>/stat` and of `/proc/stat`; null when they do not say. */
export function startFromProc(stat: string, procStat: string): number | null {
  // The name of the process is in parentheses and can hold spaces and parentheses, so the fields are counted from the last closing one: field 3 is the first after it.
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
  const ticks = Number(fields[19])
  const boot = /^btime (\d+)$/m.exec(procStat)
  return fields[19] !== undefined && Number.isFinite(ticks) && boot !== null ? (Number(boot[1]) + ticks / LINUX_TICKS_PER_SECOND) * 1000 : null
}

/** When the process `pid` started, from `ps -o lstart=` (macOS). Null when it cannot be read. */
function psStartedAt(pid: number): number | null {
  const run = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 5_000, env: { ...process.env, LC_ALL: 'C' } })
  if (run.status !== 0) return null
  const at = Date.parse(run.stdout.trim())
  return Number.isNaN(at) ? null : at
}

/** When the process `pid` started: Linux reads `/proc`, macOS asks `ps`; the same on each system. Null when it cannot be told. */
export function processStartedAt(pid: number): number | null {
  return process.platform === 'linux' ? linuxStartedAt(pid) : psStartedAt(pid)
}

/** The key of the lock of a ticket's start: the repository with its owner, the number, and where the clone is, so that two tickets of the same name in different repositories never share one. */
export const startLockKey = (repo: string, number: number, repoPath: string): string => createHash('sha256').update(`${repo}#${number}\0${repoPath}`).digest('hex').slice(0, 24)

function writtenAt(path: string): number | null {
  try {
    return statSync(path).mtimeMs
  } catch {
    return null
  }
}

/**
 * Takes the lock of a ticket's start, without waiting. A holder that is gone is taken over, and so is one whose pid runs another process: the process that holds
 * the lock started before it wrote the lock, so a process of that pid that started after the lock was written is not the holder. When the start time of the
 * process cannot be told, it is not taken for the holder: the lock is taken over, so that a ticket is never kept from starting by something that cannot be checked.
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
    return started !== null && written !== null && started <= written + START_SLACK_MS
  }
  return tryLock(path, { isAlive })
}

export const releaseStartLock = releaseLock
