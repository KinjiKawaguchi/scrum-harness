import { createHash } from 'node:crypto'
import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'

/**
 * M-RUNTIME-UNREAD: the `runtime` section (or something in it) was written and is not read, so a label, a time zone, the messages or the ticket creation the
 * owner meant to set is not in force and nothing said so. Medium: the harness keeps working, with the defaults. One finding, carrying every sentence.
 */
export function lintRuntimeUnread(config: Config): readonly Finding[] {
  const problems = config.runtimeProblems ?? []
  if (problems.length === 0) return []
  return [makeFinding({
    rule: 'M-RUNTIME-UNREAD',
    subject: 'runtime',
    severity: 'medium',
    message: `The runtime section of the configuration has something that is not read: ${problems.join('; ')}`,
    fix: 'Correct the runtime section of the configuration file; the next command reads it again',
    keySuffix: createHash('sha1').update(problems.join('\n')).digest('hex').slice(0, 8),
  })]
}
