import { existsSync, statSync } from 'node:fs'
import type { Config } from '../config.ts'
import { expandHome } from '../paths.ts'
import type { MemberSpec } from './config.ts'

/**
 * What the harness adds to the first message of a member it starts, besides the brief the team wrote: where the previous session left its handoff, and, for the
 * lead, how the owner is asked. Both are plain sentences, so a lead started by hand and one started by the harness read the same.
 */

/** Whether a file can be read as the handoff: a file that is there. */
function isFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile()
  } catch {
    return false
  }
}

/** The path of the member's handoff file when it is set and there, else null. */
export function handoffPathOf(spec: MemberSpec): string | null {
  if (spec.handoff === undefined) return null
  const path = expandHome(spec.handoff)
  return isFile(path) ? path : null
}

/** The sentence that sends a session to the handoff file first, or an empty string when the member has none (or the file is not there yet). */
export function handoffLine(spec: MemberSpec): string {
  const path = handoffPathOf(spec)
  return path === null ? '' : `Your previous session left a handoff in ${path}. Read it first, before anything else, and go on from it.`
}

/**
 * What the lead is told about asking the owner, when the team's MCP entry is on, so that the right way is the easy one: the tools are there in its session.
 * A lead that is not started by the harness reads the same words in the team's own brief.
 */
export const LEAD_OWNER_RULES = `Asking the owner. A question, an approval or a decision for the owner goes through Agency: file it with the ask_owner tool, with an explanation a stranger can decide from (its description has the seven points). Chat only tells: it never asks the owner to decide, approve or answer, and a message that does is stopped. Before you ask, check that it was not decided already (a closed decision issue, a request that was answered), and decide an operational call yourself. Read the answers with my_requests, and close a request once you have acted on its answer.`

/** The brief with the lead's rules added: only for the lead, and only where the node's MCP entry is on (the tools are then in its session). */
export function withLeadRules(config: Config, name: string, brief: string): string {
  if (name !== config.techlead || config.launch?.mcp === undefined) return brief
  return brief === '' ? LEAD_OWNER_RULES : `${brief}\n\n${LEAD_OWNER_RULES}`
}
