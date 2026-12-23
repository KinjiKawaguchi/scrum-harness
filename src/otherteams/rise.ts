import { alertsOf } from '../alerts/config.ts'
import { loadConfig, type Config } from '../config.ts'
import { siblingStateDirs } from '../tickets/epic-sharing.ts'
import type { LeadToldRecord } from './tell.ts'

/**
 * Whether something carries on what the team tells the lead above: a folder beside the team's own, on this machine, whose configuration names `upperLead.name` as its lead, reads other
 * teams and runs alerts. Only then does the lead above count what it was told as its own and tell the owner in turn. A lead above that is elsewhere, or reads no other team, or runs no alerts,
 * is told once and no more is done with it, which the team cannot see from here.
 */
export function isCarriedOnAbove(stateDir: string, config: Config): boolean {
  const upper = config.upperLead
  if (config.otherTeams?.tell !== true || upper === undefined) return false
  return siblingStateDirs(stateDir).some((dir) => {
    const sibling = loadConfig(dir)
    return sibling !== null && sibling.techlead === upper.name && sibling.otherTeams?.enabled === true && alertsOf(sibling).enabled
  })
}

/**
 * Whether the silence of the team's lead rises to the lead above before it is told to the owner: the team tells the lead above of its findings (`otherTeams.tell`, with `upperLead` named),
 * its last try did not fail, and something carries them on (`isCarried`). Where one of these does not hold, nothing would pass the finding on, so the owner is told at once.
 */
export const isRisingToUpperLead = (config: Config, told: LeadToldRecord | null | undefined, isCarried: boolean | undefined): boolean =>
  config.otherTeams?.tell === true && config.upperLead !== undefined && told?.problem === undefined && isCarried === true
