import { existsSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { StoppedProcess } from '../../ports/index.ts'
import type { Run } from '../run.ts'

/** What the adapter needs of the machine's processes: the list of its own user's, a signal, and whether one still runs. Tests pass a fake. */
export type OsProcesses = {
  readonly userId: number
  readonly ownPids: readonly number[]
  readonly terminate: (pid: number) => boolean
  readonly isRunning: (pid: number) => boolean
  readonly pause: (milliseconds: number) => void
}

export const realProcesses: OsProcesses = {
  userId: process.getuid?.() ?? -1,
  ownPids: [process.pid, process.ppid],
  terminate: (pid) => {
    try {
      process.kill(pid, 'SIGTERM')
      return true
    } catch {
      return false
    }
  },
  isRunning: (pid) => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  },
  pause: (milliseconds) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds),
}

/** The spellings of `dir` that a process may be listed under: as written, and with the folders above it resolved (the folder itself may be gone). */
function spellingsOf(dir: string): readonly string[] {
  try {
    return [dir, join(realpathSync(dirname(dir)), basename(dir))]
  } catch {
    return [dir]
  }
}

const isInside = (path: string, spellings: readonly string[]): boolean => {
  const clean = path.replace(/ \(deleted\)$/, '')
  return spellings.some((one) => clean === one || clean.startsWith(`${one}/`))
}

const firstAnswer = (run: Run, programs: readonly string[], args: readonly string[]): ReturnType<Run> => {
  for (const program of programs) {
    const answer = run(program, args, 30_000)
    if (answer.status !== null) return answer
  }
  return { status: null, stdout: '', stderr: '' }
}

/** The processes of the user that run in `dir` (their working folder) or run a program from it, read from `lsof`'s field output. */
export function processesIn(run: Run, dir: string, os: OsProcesses): readonly StoppedProcess[] {
  const args = ['-a', '-u', String(os.userId), '-d', 'cwd,txt', '-F', 'pcn']
  // A scheduled job may run with a path that has no /usr/sbin, where macOS keeps lsof.
  const listed = firstAnswer(run, ['lsof', '/usr/sbin/lsof'], args)
  const spellings = spellingsOf(dir)
  const found = new Map<number, string>()
  let pid = Number.NaN
  let name = ''
  for (const line of listed.stdout.split('\n')) {
    const field = line.slice(1)
    if (line.startsWith('p')) [pid, name] = [Number(field), '']
    else if (line.startsWith('c')) name = field
    else if (line.startsWith('n') && Number.isInteger(pid) && isInside(field, spellings)) found.set(pid, name)
  }
  return [...found].filter(([pid]) => !os.ownPids.includes(pid)).map(([pid, name]) => ({ pid, name }))
}

/** Stops with TERM what runs in the folder of an ended session, and waits a little for it to go. Never throws: what cannot be stopped is not in the answer. */
export function stopProcessesIn(run: Run, dir: string, os: OsProcesses = realProcesses): readonly StoppedProcess[] {
  if (!existsSync(dir)) return []
  const stopped = processesIn(run, dir, os).filter((one) => os.terminate(one.pid))
  for (let waited = 0; waited < 2000 && stopped.some((one) => os.isRunning(one.pid)); waited += 200) os.pause(200)
  return stopped
}
