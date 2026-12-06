import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Config } from '../config.ts'
import { parseConfig } from '../config.ts'
import { isSameName, orgUnitOf, readOrg } from '../members/org-check.ts'
import { epicTeamDir, type EpicsConfig } from './epics.ts'
import { parseTicketRef } from './ref.ts'

/** What making a team for an Epic takes: where the teams are, the template of their configuration, and the org definition the harness keeps. */
export type EpicTeamRequest = {
  readonly epics: EpicsConfig
  /** The text of the template: a team's configuration with `{number}` (the Epic's number), `{team}` (the name of its state directory and unit) and `{worker}` (`Epic<number>Worker`) in its text */
  readonly template: string
  /** Where the harness keeps the definitions the node passed on (`talk` of this team's state directory) */
  readonly talkDir: string
  /** The unit the Epic's unit is under in the org, when it is under one */
  readonly parentUnit?: string
}

export type EpicTeamResult = { readonly isOk: boolean; readonly text: string }

/** `{number}`, `{team}` and `{worker}` replaced in every text of the template, whatever its depth. */
function filled(value: unknown, words: Readonly<Record<string, string>>): unknown {
  if (typeof value === 'string') return Object.entries(words).reduce((text, [key, word]) => text.replaceAll(`{${key}}`, word), value)
  if (Array.isArray(value)) return value.map((one) => filled(one, words))
  if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, filled(one, words)]))
  return value
}

/** What the next definition version needs for the Epic: its unit (with the worker as its head) and the worker, in the form `agency org-apply` takes. */
export function orgChangesFor(unit: string, worker: string, number: number, parentUnit: string | undefined, isUnitMissing: boolean, isWorkerMissing: boolean): string {
  const changes = {
    ...(isUnitMissing ? { units: [{ id: unit, label: `Epic ${number}`, ...(parentUnit === undefined ? {} : { parent: parentUnit }), head: worker.toLowerCase() }] } : {}),
    ...(isWorkerMissing ? { agents: [{ id: worker.toLowerCase(), label: worker, unit }] } : {}),
  }
  return `${JSON.stringify(changes, null, 2)}\n`
}

/** The configuration of the team for the Epic, made from the template; or what is wrong with the template. */
function configOf(request: EpicTeamRequest, number: number): { config: Config; raw: unknown } | string {
  const name = request.epics.name.replace('{number}', String(number))
  let template: unknown
  try {
    template = JSON.parse(request.template)
  } catch {
    return 'the template is not JSON'
  }
  const raw = filled(template, { number: String(number), team: name, worker: `Epic${number}Worker` })
  const config = parseConfig(raw)
  if (config === null) return 'the configuration made from the template is not valid (`scrum lint` on a team shows what is wrong with a configuration)'
  if (config.launch?.ticket === undefined) return 'the template has no launch.ticket, so the team could start no ticket session'
  return { config, raw }
}

/**
 * `scrum epic-team create <repo>#<n> --template <file>`: the state directory and the configuration of the team of the Epic, made from a template. It stops when the team is
 * there already, and when the org definition has not the Epic's unit and worker: it then writes what to add to the definition (the file `agency org-apply` takes) and
 * makes nothing, since a team the org does not have would be a finding from its first minute.
 */
export function createEpicTeam(request: EpicTeamRequest, ref: string): EpicTeamResult {
  const parsed = parseTicketRef(ref)
  if (parsed === null) return { isOk: false, text: `'${ref.slice(0, 60)}' is not an Epic: write it as <repository>#<number>` }
  const dir = epicTeamDir(request.epics, parsed.number)
  if (existsSync(dir)) return { isOk: false, text: `${dir} exists already: the team of ${ref} is made` }
  const made = configOf(request, parsed.number)
  if (typeof made === 'string') return { isOk: false, text: made }
  const worker = made.config.launch?.ticket?.agent ?? ''
  const reading = readOrg(request.talkDir, made.config)
  if (reading.kind === 'unread') return { isOk: false, text: `the org definition cannot be read, so the team is not made: ${reading.why}` }
  const unit = orgUnitOf(made.config) ?? ''
  const isUnitMissing = !reading.definition.units.some((one) => one.id === unit)
  const isWorkerMissing = isUnitMissing || !reading.definition.agents.some((agent) => isSameName(agent.id, worker) && agent.unit === unit)
  if (isUnitMissing || isWorkerMissing) {
    const file = join(request.epics.dir, `${request.epics.name.replace('{number}', String(parsed.number))}.org-apply.json`)
    mkdirSync(request.epics.dir, { recursive: true })
    writeFileSync(file, orgChangesFor(unit, worker, parsed.number, request.parentUnit, isUnitMissing, isWorkerMissing))
    return { isOk: false, text: `the org definition (version ${reading.definition.version}) has not ${isUnitMissing ? `the unit ${unit} and ` : ''}the agent ${worker} in it, so the team is not made. What to add is in ${file} (the owner signs the version that applies it: \`agency org-apply --org ${reading.definition.org} --file ${file}\`); make the team after that` }
  }
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'config.json'), `${JSON.stringify(made.raw, null, 2)}\n`, { mode: 0o600 })
  return { isOk: true, text: `made the team of ${ref}: ${dir} (unit ${unit}, worker ${worker}). Try it: \`scrum ticket start <repository>#<n> --dry-run\` for a ticket under ${ref}` }
}
