/**
 * A window is opened only once the copy names the session in it: a session the judgement does not know would be judged as an account outside the team. Every window
 * of a session is opened through the host's `start`, so the one wrapping holds for each way of starting one. The name that is looked for is the one the session
 * is given (`SCRUM_NAME` in its environment), which is what its hooks will say.
 */
import type { MemberHost } from '../ports/index.ts'
import type { Published } from './publish.ts'

const unwritten = (reason: string): string => `no session is started while the copy it is judged from cannot be written: ${reason}`

export function withCopyFirst(host: MemberHost, publish: () => Published): MemberHost {
  /** The one check before a window: the copy is written, and it names the session. */
  const problemOf = (name: string | undefined): string | null => {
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
