import { whyLeadNotTaken, type UntakenLead } from '../config-operations.ts'
import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import { leadOf } from '../settings/lead.ts'
import { isInReach, type OrgReading } from './org-check.ts'

const REASONS: Readonly<Record<UntakenLead['why'], string>> = {
  name: "its label is none, or cannot be a session's name (letters, digits, _ and -, up to 40: it names a session and a branch)",
  liaison: "its label is the liaison's name",
  shared: 'another agent has the same label (without regard to case), so the session of that name could be either',
  member: 'it is listed as a member in the configuration file',
  elsewhere: 'it is an agent of another unit, not of the unit of this team',
}

/** Whether the finding is about a head that cannot be taken once the settings are handed over (the reasons of `whyLeadNotTaken`), and not about a team whose settings are not handed over yet. */
const isHandedOver = (lead: UntakenLead): boolean => lead.why !== 'member' && lead.why !== 'elsewhere'

/**
 * M-ORG-OPERATIONS-LEAD (medium): the definition names the head of the team's unit, and the harness cannot take that agent as the team's lead, so the lead of the configuration file
 * stands. Where the settings were handed over the reason is why the head cannot be taken; where they were not, it is that the head is listed as a member there, or belongs to another unit.
 */
export function untakenLeadFinding(lead: UntakenLead, version: number | null, config: Config): Finding {
  const name = lead.id ?? lead.label ?? 'head'
  const named = `The org's definition${version === null ? '' : ` (version ${version})`} names the agent ${name} as the head of the team's unit`
  const message = isHandedOver(lead)
    ? `${named}, but ${REASONS[lead.why]}, so it is not taken as the team's lead: the lead of the configuration file (${config.techlead}) stands`
    : `${named}, and ${REASONS[lead.why]}. The node has not handed the team's settings over, so the lead of the configuration file (${config.techlead}) stands`
  return makeFinding({
    rule: 'M-ORG-OPERATIONS-LEAD',
    subject: name,
    severity: 'medium',
    message,
    fix: isHandedOver(lead)
      ? `Give the agent ${name} a label of its own that can be a session's name (and is not the liaison's) in the next definition version, or name another agent as the head of the unit`
      : `Have the node hand the team's settings over, or take ${name} out of the members of the configuration file and make it the lead there (or name another agent as the head of the unit)`,
  })
}

/** Why the head of the unit is not the lead where the settings are not handed over, or null: the label is the file's lead's, or nothing separates the head from the members the harness runs. */
function whyHeadIsNotLead(config: Config, org: Extract<OrgReading, { kind: 'read' }>): UntakenLead | null {
  const head = leadOf(org.definition, org.unit)
  if (head === null || head.label?.toLowerCase() === config.techlead.toLowerCase()) return null
  const unusable = whyLeadNotTaken(head, config)
  if (unusable !== null) return unusable
  const named = { id: head.id, label: head.label }
  if (config.members.some((member) => member.toLowerCase() === head.label?.toLowerCase())) return { ...named, why: 'member' }
  const agent = org.definition.agents.find((one) => one.id === head.id)
  return agent !== undefined && !isInReach(org.definition, org.unit, agent.unit) ? { ...named, why: 'elsewhere' } : null
}

/**
 * M-ORG-OPERATIONS-LEAD from the definition itself, for a team whose settings the node has not handed over (the settings say nothing then): the head of the team's unit is listed as a member in
 * the configuration file, is an agent of another unit, or cannot be a lead. Where the settings are handed over the finding comes with them (`lintOrgOperations`), and a head that is another
 * agent of the unit is the missing or unrun agent's finding.
 */
export function lintOrgLead(config: Config, org: OrgReading): readonly Finding[] {
  if (org.kind !== 'read' || config.orgOperations !== undefined) return []
  const why = whyHeadIsNotLead(config, org)
  return why === null ? [] : [untakenLeadFinding(why, org.definition.version, config)]
}
