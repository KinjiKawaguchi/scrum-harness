import type { Config } from '../config.ts'
import { teamNamesOf } from '../config.ts'
import { runtimeOf, talkOf } from '../agency-runtime/config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import { verifiedDefinition, type Definition } from '../talk/definition.ts'
import { readDefinitionConfirmedAt, readDefinitions, readLatestDefinition } from '../talk/store.ts'

/**
 * A team's members are written in two places: the configuration (who the harness runs) and the org definition (the agents of the team's unit, which the org chart,
 * the evaluation screens and the spending per unit show). The harness has no way of its own to ask the node for the definition; it keeps the newest one the node passed
 * on a `view` call and verified against the pinned root key (agency-runtime/talk.ts), and this reads that copy.
 */
export type OrgReading =
  | { readonly kind: 'read'; readonly unit: string; readonly definition: Definition; readonly confirmedAt: Date | null; readonly configChangedAt: Date | null }
  | { readonly kind: 'unread'; readonly why: string }

/** The unit of the org definition this team is: `orgUnit` when the configuration says so, else the team's name in `runtime.talk`. */
export const orgUnitOf = (config: Config): string | null => config.orgUnit ?? runtimeOf(config).talk?.team ?? null

/**
 * The newest verified definition the harness kept, with the unit this team is in it; why there is none when it cannot be read. `confirmedAt` is when the node last
 * handed it over: a unit-apply moves the node's version at once and the harness learns of it only with the next hand-over, so the definition speaks only for what
 * happened before then. `configChangedAt` is when the configuration was last written (null when it is not known).
 */
export function readOrg(talkDir: string, config: Config, configChangedAt: Date | null = null): OrgReading {
  const talk = talkOf(config)
  const unit = orgUnitOf(config)
  if (talk === null) return { kind: 'unread', why: 'runtime.talk is not on, so the node passes no definition to keep' }
  if (unit === null) return { kind: 'unread', why: 'the team has no unit: set `orgUnit`, or `runtime.talk.team`' }
  const kept = readLatestDefinition(talkDir)
  if (kept === null) return { kind: 'unread', why: 'no definition is kept yet: the node passes it on its next `view` call' }
  const definition = verifiedDefinition(kept, talk.rootKey, 0, readDefinitions(talkDir))
  if (definition === null || definition.org !== talk.org) return { kind: 'unread', why: 'the definition that is kept is not signed by the pinned root key for this org' }
  return { kind: 'read', unit, definition, confirmedAt: readDefinitionConfirmedAt(talkDir), configChangedAt }
}

/** Whether the definition was handed over at or after `at`, so that it can say a name is missing; false when no hand-over is noted. */
export const isConfirmedSince = (reading: Extract<OrgReading, { kind: 'read' }>, at: Date | null): boolean =>
  reading.confirmedAt !== null && (at === null || at.getTime() <= reading.confirmedAt.getTime())

/**
 * M-ORG-UNIT-SPLIT: `orgUnit` names another unit than the team's name in `runtime.talk.team`. The members are compared with the agents of `orgUnit`, but the node
 * (and so the harness, which follows it) reads the custody a team takes messages from out of the unit whose id is the team's name: the two settings then look at
 * different units. Only while messages are on, since nothing reads custody otherwise.
 */
export function lintUnitSplit(config: Config): readonly Finding[] {
  const team = talkOf(config)?.team
  if (config.orgUnit === undefined || team === undefined || config.orgUnit === team) return []
  return [
    makeFinding({
      rule: 'M-ORG-UNIT-SPLIT',
      subject: config.orgUnit,
      severity: 'medium',
      message: `orgUnit is ${config.orgUnit}, but the team's name in runtime.talk is ${team}: the members are compared with the unit ${config.orgUnit}, while the custody messages are taken from is read from the unit ${team}`,
      fix: `Set the unit of the org definition to the team's name, and take \`orgUnit\` out of the configuration (or set it to ${team}); the custody of units[].team.talk is read from the unit ${team} either way`,
    }),
  ]
}

/** A name the harness writes (`AliceBot`) and an id the definition writes (`alicebot`) are the same one. */
export const isSameName = (left: string, right: string): boolean => left.toLowerCase() === right.toLowerCase()

const hasUnit = (reading: Extract<OrgReading, { kind: 'read' }>): boolean => reading.definition.units.some((unit) => unit.id === reading.unit)

/**
 * Whether an agent in the unit `agentUnit` is one the team that is the unit `team` speaks for: the agents of the team's own unit, and those of every unit below it
 * that has no team of its own, up to a unit that has one (the node reads the same reach: `OrgDefinition::team_of` of agency). An agent in no unit, or in a unit the
 * definition does not have, belongs to no team.
 */
export function isInReach(definition: Definition, team: string, agentUnit: string | null): boolean {
  let at = agentUnit
  // A definition is signed and checked for a cycle; the bound keeps a malformed copy from looping all the same.
  for (let steps = 0; at !== null && steps <= definition.units.length; steps += 1) {
    if (at === team) return true
    const unit = definition.units.find((one) => one.id === at)
    if (unit === undefined || unit.hasTeam) return false
    at = unit.parent
  }
  return false
}

/**
 * The team the definition places the unit in: the unit itself when it has a team, else the nearest unit above it that has one; null when none does (or the unit is
 * not in the definition). The reach of isInReach read from the other end.
 */
export function teamOfUnit(definition: Definition, unit: string): string | null {
  let at: string | null = unit
  for (let steps = 0; at !== null && steps <= definition.units.length; steps += 1) {
    const found = definition.units.find((one) => one.id === at)
    if (found === undefined) return null
    if (found.hasTeam) return found.id
    at = found.parent
  }
  return null
}

/** How the definition places an agent of `unit`: the unit, and the team it is in when that is another unit. */
const placedIn = (definition: Definition, unit: string): string => {
  const team = teamOfUnit(definition, unit)
  return team === null || team === unit ? `the unit ${unit}` : `the unit ${unit} of the team ${team}`
}

/** The agent entry that adds `name` to the unit: what goes into `agents` of the next definition version. */
export const agentEntryFor = (name: string, unit: string): string => JSON.stringify({ id: name.toLowerCase(), label: name, unit })

/**
 * Why `name` is not an agent of this team's unit, or null when it is, or when nothing can be said (the definition is not read, or does not have the unit: that is a
 * finding of its own, and it does not stop the start of a whole team).
 */
export function whyNotInOrg(reading: OrgReading, name: string): string | null {
  if (reading.kind !== 'read' || !hasUnit(reading)) return null
  const own = reading.definition.agents.find((agent) => isSameName(agent.id, name))
  if (own !== undefined && isInReach(reading.definition, reading.unit, own.unit)) return null
  const where = own === undefined ? 'is not an agent of the org' : own.unit === null ? 'is an agent in no unit' : `is an agent of ${placedIn(reading.definition, own.unit)}`
  return `${name} ${where}, not of the unit ${reading.unit} (definition version ${reading.definition.version}). The next definition version needs the agent ${agentEntryFor(name, reading.unit)}`
}

/** Whether the definition is read, has this team's unit, and places `name` in it: unlike whyNotInOrg, a definition that cannot say is not taken as yes. */
export const isPlacedInTeam = (reading: OrgReading, name: string): boolean => reading.kind === 'read' && hasUnit(reading) && whyNotInOrg(reading, name) === null

/**
 * M-ORG-MEMBER-MISSING, M-ORG-AGENT-UNRUN and M-ORG-UNIT-MISSING: the members the harness runs and the agents of the team's unit in the org definition are not the
 * same people. High: what the org chart and the spending per unit show is not what runs. M-ORG-UNREAD (low) says that nothing could be compared, so that no finding
 * does not read as the two agreeing.
 */
export function lintOrg(reading: OrgReading, config: Config): readonly Finding[] {
  if (reading.kind === 'unread') {
    return [
      makeFinding({
        rule: 'M-ORG-UNREAD',
        subject: 'org',
        severity: 'low',
        message: `The members of the team are not compared with the org definition: ${reading.why}`,
        fix: 'The node passes its definition with each `view` call while `runtime.talk` is on and pinned; set `orgUnit` when the unit\'s id is not the team\'s name in `runtime.talk.team`',
      }),
    ]
  }
  const { unit, definition } = reading
  if (!hasUnit(reading)) {
    return [
      makeFinding({
        rule: 'M-ORG-UNIT-MISSING',
        subject: unit,
        severity: 'high',
        message: `The harness runs this team as the unit ${unit}, which the org definition (version ${definition.version}) does not have`,
        fix: `Add the unit ${unit} to the next definition version, or set \`orgUnit\` in the configuration to the id of the unit this team is`,
      }),
    ]
  }
  // The worker identity of the team's ticket sessions is run by the harness, though it is not a member: the sessions count as it.
  const members = [...teamNamesOf(config), ...(config.launch?.ticket === undefined ? [] : [config.launch.ticket.agent])]
  const agents = definition.agents.filter((agent) => isInReach(definition, unit, agent.unit))
  // Members the configuration gained after the last hand-over may be in a newer version the harness has not been given yet: they are not called missing until it comes.
  const missing = isConfirmedSince(reading, reading.configChangedAt) ? members.filter((name) => !agents.some((agent) => isSameName(agent.id, name))) : []
  const unrun = agents.filter((agent) => !members.some((name) => isSameName(agent.id, name)))
  return [
    ...missing.map((name) =>
      makeFinding({
        rule: 'M-ORG-MEMBER-MISSING',
        subject: name,
        severity: 'high',
        message: `The harness runs ${name}, who is not an agent of the unit ${unit} in the org definition (version ${definition.version})`,
        fix: `Add the agent ${agentEntryFor(name, unit)} to the next definition version (the owner signs it), or take ${name} out of the configuration`,
      }),
    ),
    ...unrun.map((agent) =>
      makeFinding({
        rule: 'M-ORG-AGENT-UNRUN',
        subject: agent.id,
        severity: 'high',
        message:
          agent.unit === unit
            ? `${agent.id} is an agent of the unit ${unit} in the org definition (version ${definition.version}) that the harness does not run`
            : `${agent.id} is an agent of the unit ${agent.unit}, which the team ${unit} speaks for, in the org definition (version ${definition.version}) that the harness does not run`,
        fix: `Remove ${agent.id} from the next definition version (the owner signs it) if it is retired, or add it to the members of the configuration and start it`,
      }),
    ),
  ]
}
