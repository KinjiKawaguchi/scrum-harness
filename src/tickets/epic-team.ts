import { existsSync, mkdirSync, readdirSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Config } from '../config.ts'
import { parseConfig } from '../config.ts'
import type { RemoteHost } from '../ports/index.ts'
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
  /** The other machines of the team, which the same state directory is made on */
  readonly remote: RemoteHost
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

/** The machines the template lists with a way to reach them over ssh, and the command that runs `scrum` on each (with the state directory of the new team in its environment). */
const machinesOf = (config: Config): readonly { readonly name: string; readonly ssh: string; readonly command: readonly string[] }[] =>
  Object.entries(config.launch?.ticket?.machines ?? {}).flatMap(([name, machine]) => (machine.ssh === undefined ? [] : [{ name, ssh: machine.ssh, command: machine.command ?? ['scrum'] }]))

const configText = (raw: unknown): string => `${JSON.stringify(raw, null, 2)}\n`

/**
 * `scrum epic-team write`: puts the configuration read from standard input into the state directory that `SCRUM_STATE_DIR` names, which must not have one. It is what
 * `create` runs on the other machines. The directory must be named in the environment: a missing one would be the default state directory of a team that exists.
 */
export function writeTeamConfig(stateDir: string | undefined, text: string): EpicTeamResult {
  if (stateDir === undefined || stateDir === '') return { isOk: false, text: 'SCRUM_STATE_DIR is not set: it names the state directory of the new team' }
  if (parseConfig(safeJson(text)) === null) return { isOk: false, text: 'the configuration read is not valid' }
  if (existsSync(join(stateDir, 'config.json'))) return { isOk: false, text: `${stateDir} has a configuration already` }
  mkdirSync(stateDir, { recursive: true })
  writeFileSync(join(stateDir, 'config.json'), text, { mode: 0o600 })
  return { isOk: true, text: `wrote ${join(stateDir, 'config.json')}` }
}

/**
 * `scrum epic-team remove`: takes away what `write` made, and only that: a state directory that holds nothing but its configuration and the `cache` folder that every run of
 * `scrum` makes in its state directory (this one included), which holds only what can be made again. Anything else there is a team that has worked, and it is left.
 */
export function removeTeamConfig(stateDir: string | undefined): EpicTeamResult {
  if (stateDir === undefined || stateDir === '') return { isOk: false, text: 'SCRUM_STATE_DIR is not set: it names the state directory of the team to take away' }
  if (!existsSync(stateDir)) return { isOk: true, text: `${stateDir} is not there` }
  const cache = join(stateDir, 'cache')
  if (readdirSync(stateDir).some((name) => name !== 'config.json' && name !== 'cache')) return { isOk: false, text: `${stateDir} holds more than the configuration that was written, so it is left` }
  rmSync(join(stateDir, 'config.json'), { force: true })
  rmSync(cache, { recursive: true, force: true })
  rmdirSync(stateDir)
  return { isOk: true, text: `took away ${stateDir}` }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** The new team made on each other machine, in turn; stops at the first that fails, and takes away what was made on the ones before it. */
function madeOnOtherMachines(machines: ReturnType<typeof machinesOf>, remote: RemoteHost, text: string): { isOk: true; done: typeof machines } | { isOk: false; why: string } {
  const done: (typeof machines)[number][] = []
  for (const machine of machines) {
    const result = remote.run(machine.ssh, [...machine.command, 'epic-team', 'write'], text)
    if (!result.isOk) {
      const failed = takenAway(done, remote)
      return { isOk: false, why: `it could not be made on ${machine.name} (${machine.ssh}): ${result.output.slice(0, 300)}${failed}` }
    }
    done.push(machine)
  }
  return { isOk: true, done }
}

/** Takes away the team from the machines it was made on; the words that say which of them kept it, or nothing when none did. */
function takenAway(machines: ReturnType<typeof machinesOf>, remote: RemoteHost): string {
  const kept = machines.filter((machine) => !remote.run(machine.ssh, [...machine.command, 'epic-team', 'remove']).isOk).map((machine) => machine.name)
  return kept.length === 0 ? '; nothing was made' : `; it could not be taken away from ${kept.join(', ')}: run \`scrum epic-team remove\` there`
}

/**
 * `scrum epic-team create <repo>#<n> --template <file>`: the state directory and the configuration of the team of the Epic, made from a template, here and on each
 * machine the template lists with an `ssh` (where the tickets that must run there start it). It stops when the team is there already, and when the org definition has not
 * the Epic's unit and worker: it then writes what to add to the definition (the file `agency org-apply` takes) and makes nothing, since a team the org does not have would
 * be a finding from its first minute. When it cannot be made on one of the machines it is made on none.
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
  const text = configText(made.raw)
  const others = madeOnOtherMachines(machinesOf(made.config), request.remote, text)
  if (!others.isOk) return { isOk: false, text: `the team of ${ref} is not made: ${others.why}` }
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'config.json'), text, { mode: 0o600 })
  const where = others.done.length === 0 ? '' : ` and on ${others.done.map((machine) => machine.name).join(', ')}`
  return { isOk: true, text: `made the team of ${ref}: ${dir}${where} (unit ${unit}, worker ${worker}). Try it: \`scrum ticket start <repository>#<n> --dry-run\` for a ticket under ${ref}` }
}
