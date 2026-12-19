import type { Config } from '../config.ts'
import type { Product } from '../members/config.ts'
import { specOf, ticketSpecOf } from '../members/plan.ts'
import type { Paths } from '../store.ts'
import { readTicketSessions } from '../tickets/sessions.ts'

/**
 * The product the session of `name` runs: a ticket session's from the settings it was started with (the member its record keeps), since no launch entry has the
 * session's name; any other session's from the entry of its own name.
 */
export function productOf(deps: { readonly config: Config; readonly p: Paths }, name: string): Product {
  const session = deps.config.launch?.ticket === undefined ? undefined : readTicketSessions(deps.p.ticketSessions).find((one) => one.name === name)
  return (session === undefined ? specOf(deps.config, name) : ticketSpecOf(deps.config, name, session.member)).product ?? 'claude-code'
}
