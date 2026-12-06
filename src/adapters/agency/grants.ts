import { realRun, runOrThrow, type Run } from '../run.ts'
import type { AgentGrants, GrantRead } from '../../ports/index.ts'

const FINGERPRINT = /^[0-9a-f]{16}$/

/** The rows of `agency agent-key list`: a header, then one line for each grant (fingerprint, team, agent, state, expiry, last use, last caller), then a note. Other lines are no grant. */
export function parseGrants(text: string): readonly GrantRead[] {
  return text.split('\n').flatMap((line) => {
    const [fingerprint, team, agent, state, expiresAt] = line.trim().split(/\s+/)
    return fingerprint !== undefined && FINGERPRINT.test(fingerprint) && team !== undefined && agent !== undefined && state !== undefined && expiresAt !== undefined && !Number.isNaN(Date.parse(expiresAt))
      ? [{ fingerprint, team, agent, state, expiresAt }]
      : []
  })
}

/** The grants as the node lists them, by running the command the team gives (which may reach the node's machine over ssh). */
export function agencyGrants(command: readonly string[], run: Run = realRun): AgentGrants {
  const [program = '', ...args] = command
  return { list: () => parseGrants(runOrThrow(run, program, args)) }
}
