import { cpus } from 'node:os'
import type { Run } from '../run.ts'

/**
 * How many processes of the user the harness runs as are running or waiting on the disk: the part of the machine's load that the sessions this team starts can add to. On a
 * machine shared with other users, what they run is not ours, so it does not say whether one more session is too much. null when the processes cannot be listed.
 *
 * `ps` lists a state letter for each process (`R` running, `D` waiting on the disk, which macOS writes `U`): the same states the system's load average counts. Work that runs under another user's daemon
 * (a container build under a root `dockerd`, say) is not the user's process and is not listed. The `ps` the call starts is
 * running while it is listed, so a process whose parent is this one is left out.
 */
export function ownRunnableProcesses(run: Run, userId: number, ownPid: number): number | null {
  const result = run('ps', ['-U', String(userId), '-o', 'ppid=,stat='])
  if (result.status !== 0) return null
  const rows = result.stdout.split('\n').map((line) => line.trim().split(/\s+/)).filter((fields) => fields.length >= 2 && /^\d+$/.test(fields[0] ?? ''))
  if (rows.length === 0) return null
  return rows.filter(([parent, state]) => parent !== String(ownPid) && /^[RDU]/.test(state ?? '')).length
}

/** The runnable processes of this user per CPU, or null when they cannot be listed. */
export const ownLoadPerCpu = (run: Run, userId: number, ownPid: number, cpuCount: number = cpus().length): number | null => {
  const count = ownRunnableProcesses(run, userId, ownPid)
  return count === null ? null : count / Math.max(1, cpuCount)
}
