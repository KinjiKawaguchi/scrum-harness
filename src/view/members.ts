/**
 * A window is opened only once the copy names the session in it: a session the judgement does not know would be judged as an account outside the team. Every window
 * of a session is opened through the host's `start`, so the one wrapping holds for each way of starting one. The name that is looked for is the one the session
 * is given (`SCRUM_NAME` in its environment), which is what its hooks will say.
 */
import { lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { MemberHost } from '../ports/index.ts'
import type { Published } from './publish.ts'

const unwritten = (reason: string): string => `no session is started while the copy it is judged from cannot be written: ${reason}`

const PROGRAM_DIR = join(import.meta.dirname, '..', '..')

/**
 * Whether a program that was placed beside others, in a folder named by its commit, is no longer the one `current` points at. Such a program may still be running
 * when another takes its place, and what it writes then is not the copy the sessions are judged from. A program placed in no such way is always the one in use.
 */
export function isReplaced(programDir: string): boolean {
  if (!/^[0-9a-f]{40}$/.test(basename(programDir))) return false
  const current = join(dirname(programDir), 'current')
  try {
    return lstatSync(current).isSymbolicLink() && realpathSync(current) !== realpathSync(programDir)
  } catch {
    return false
  }
}

export function withCopyFirst(host: MemberHost, publish: () => Published, programDir: string = PROGRAM_DIR): MemberHost {
  /**
   * The checks before a window: this program is still the one in use, the copy is written, and it names the session. A start that is listed as starting before this
   * is asked is in every copy that the program taking over writes.
   */
  const problemOf = (name: string | undefined): string | null => {
    if (isReplaced(programDir)) return 'no session is started by a program that another has taken the place of'
    const done = publish()
    if (done.kind === 'failed') return unwritten(done.reason)
    if (done.kind === 'gone') return 'no session is started for a team whose state folder is gone'
    if (done.kind !== 'published' || (name !== undefined && done.isNamed(name))) return null
    return `no session is started that the copy it is judged from does not name: ${name ?? 'it is given no name'}`
  }
  return {
    ...host,
    startProblem: problemOf,
    start: (session, plan) => {
      const problem = problemOf(plan.env.SCRUM_NAME)
      if (problem !== null) throw new Error(problem)
      host.start(session, plan)
    },
  }
}
