import { createHash } from 'node:crypto'
import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import type { LaunchProblem } from './config.ts'

/** The problems of the launch section that are on this member's entry. */
export const problemsOf = (config: Config, member: string): readonly LaunchProblem[] => (config.launchProblems ?? []).filter((problem) => problem.member === member)

/** What `scrum member` says in place of silence when the launch section has something wrong in it: one line for each problem. */
export const problemLines = (problems: readonly LaunchProblem[]): readonly string[] => problems.map((problem) => `  - ${problem.text}`)

/**
 * M-LAUNCH-CONFIG: the `launch` section of the configuration has something wrong in it. A member whose entry is wrong is left out (it cannot be started
 * from here, and the others are not touched); a feature that is wrong is off; and when what the others depend on is wrong, there is no launch section at all, so
 * no windows are read, no member is started, and the budget hold and continuation do nothing. High, since the team's launch stops without it showing.
 * One finding for each member (or for the section), carrying every sentence.
 */
export function lintLaunchConfig(config: Config): readonly Finding[] {
  const problems = config.launchProblems ?? []
  const subjects = [...new Set(problems.map((problem) => problem.member ?? 'launch'))]
  return subjects.map((subject) => {
    const own = problems.filter((problem) => (problem.member ?? 'launch') === subject).map((problem) => problem.text)
    const isMember = subject !== 'launch'
    return makeFinding({
      rule: 'M-LAUNCH-CONFIG',
      subject,
      severity: 'high',
      message: `${isMember ? `The launch entry of ${subject} is not valid, so it is left out and cannot be started from here` : config.launch === undefined ? 'The launch section is not valid, so it is ignored: no windows are read and no member is started from here' : 'The launch section has a part that is not valid, which is off'}: ${own.join('; ')}`,
      fix: 'Correct the launch section of the configuration file (`scrum member list` shows each problem); the next command reads it again',
      keySuffix: createHash('sha1').update(own.join('\n')).digest('hex').slice(0, 8),
    })
  })
}
