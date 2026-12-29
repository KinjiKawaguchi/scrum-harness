import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { Config } from '../config.ts'
import { isSameName, parseConfig } from '../config.ts'
import type { RemoteHost, WorkerKeys } from '../ports/index.ts'
import { orgUnitOf, readOrg } from '../members/org-check.ts'
import { epicTeamDir, type EpicsConfig } from './epics.ts'
import { isHere, placementOf, type Machines } from './machines.ts'
import { parseTicketRef } from './ref.ts'
import { grantFileOf, writeRevokeFile } from './grant-file.ts'
import type { TeamSchedule } from '../schedule/team.ts'
import { fullRepoOf } from './resolve.ts'
import { grantCommandOf, keyPlanOf } from './worker-key.ts'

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
  /** The repositories of the team that is asked: the Epic must be an issue of one of them, and the new team records which */
  readonly repos: readonly string[]
  /** The first label of this machine's hostname: the machines of the template that are not reached over ssh are this one */
  readonly localMachine: string
  /** Makes the key of a Worker on this machine */
  readonly keys: WorkerKeys
  /** Puts the team's refresh and alerts under the scheduler of this machine, or takes them away */
  readonly schedule: TeamSchedule
  /** Adds a name to the options of the board's Assigned to field, which the Worker's session is started with. Absent when the board cannot: the team is then made without it, and the text says so. */
  readonly addAssigneeOption?: (name: string) => 'added' | 'exists'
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
function configOf(request: EpicTeamRequest, number: number, epic: string): { config: Config; raw: unknown } | string {
  const name = request.epics.name.replace('{number}', String(number))
  let template: unknown
  try {
    template = JSON.parse(request.template)
  } catch {
    return 'the template is not JSON'
  }
  const filledIn = filled(template, { number: String(number), team: name, worker: `Epic${number}Worker` }) as { launch?: { ticket?: Record<string, unknown> } }
  const ticket = filledIn.launch?.ticket
  const raw = ticket === undefined ? filledIn : { ...filledIn, launch: { ...filledIn.launch, ticket: { ...ticket, epic } } }
  const config = parseConfig(raw)
  if (config === null) return 'the configuration made from the template is not valid (`scrum lint` on a team shows what is wrong with a configuration)'
  if (config.launch?.ticket === undefined) return 'the template has no launch.ticket, so the team could start no ticket session'
  return { config, raw }
}

const isPlain = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The configuration with `overlay` laid over it: objects are merged key by key, any other value (a list too) replaces. Neither argument is changed. */
export function overlaid(raw: unknown, overlay: unknown): unknown {
  if (!isPlain(raw) || !isPlain(overlay)) return overlay === undefined ? raw : overlay
  return { ...raw, ...Object.fromEntries(Object.entries(overlay).map(([key, value]) => [key, key in raw ? overlaid(raw[key], value) : value])) }
}

const configText = (raw: unknown): string => `${JSON.stringify(raw, null, 2)}\n`

/**
 * `scrum epic-team write`: puts the configuration read from standard input into the state directory that `SCRUM_STATE_DIR` names, which must not have one. It is what
 * `create` runs on the other machines. The directory must be named in the environment: a missing one would be the default state directory of a team that exists.
 */
/**
 * Writes a team's configuration so that the owner writes it and the folder's group reads it (the team's operating-system user, whose group the state folder has,
 * reads the configuration its hook needs), whatever the umask is. The folder closes it to everyone else.
 */
function writeConfigFile(path: string, text: string): void {
  writeFileSync(path, text, { mode: 0o640 })
  chmodSync(path, 0o640)
}

export function writeTeamConfig(stateDir: string | undefined, text: string): EpicTeamResult {
  if (stateDir === undefined || stateDir === '') return { isOk: false, text: 'SCRUM_STATE_DIR is not set: it names the state directory of the new team' }
  if (parseConfig(safeJson(text)) === null) return { isOk: false, text: 'the configuration read is not valid' }
  if (existsSync(join(stateDir, 'config.json'))) return { isOk: false, text: `${stateDir} has a configuration already` }
  mkdirSync(stateDir, { recursive: true })
  writeConfigFile(join(stateDir, 'config.json'), text)
  return { isOk: true, text: `wrote ${join(stateDir, 'config.json')}` }
}

/**
 * `scrum epic-team remove`: takes away what `write` made, and only that: a state directory that holds nothing but its configuration and the `cache` folder that every run of
 * `scrum` makes in its state directory (this one included), which holds only what can be made again. Anything else there is a team that has worked, and it is left.
 */
export function removeTeamConfig(stateDir: string | undefined, keys: WorkerKeys, machine?: string, schedule?: TeamSchedule): EpicTeamResult {
  if (stateDir === undefined || stateDir === '') return { isOk: false, text: 'SCRUM_STATE_DIR is not set: it names the state directory of the team to take away' }
  const revokeFile = writeRevokeFile(stateDir)
  const revoke = revokeFile === null ? '' : `; the commands that end the grants of its keys, for the node's owner, are in ${revokeFile}`
  if (!existsSync(stateDir)) return { isOk: true, text: `${stateDir} is not there${revoke}` }
  const keyProblem = machine === undefined ? null : removeKeyOf(stateDir, machine, keys)
  if (keyProblem !== null) return { isOk: false, text: keyProblem }
  const cache = join(stateDir, 'cache')
  if (readdirSync(stateDir).some((name) => name !== 'config.json' && name !== 'cache')) return { isOk: false, text: `${stateDir} holds more than the configuration that was written, so it is left` }
  // The schedule is taken away while the configuration is still there, since the jobs a team has are read from it.
  const unscheduled = schedule === undefined ? null : schedule('uninstall', stateDir, basename(stateDir))
  rmSync(join(stateDir, 'config.json'), { force: true })
  rmSync(cache, { recursive: true, force: true })
  rmdirSync(stateDir)
  const left = unscheduled === null ? '' : `; its schedule could not be taken away (run \`scrum schedule uninstall --name ${basename(stateDir)}\` with SCRUM_STATE_DIR set to it before that, or remove its units by hand): ${unscheduled.slice(0, 300)}`
  return { isOk: true, text: `took away ${stateDir}${revoke}${left}` }
}

/** Takes away the Worker's key file that `key` made on this machine for the team whose configuration is in `stateDir`; why it could not, or null. */
function removeKeyOf(stateDir: string, machine: string, keys: WorkerKeys): string | null {
  const config = parseConfig(safeJson(existsSync(join(stateDir, 'config.json')) ? readFileSync(join(stateDir, 'config.json'), 'utf8') : ''))
  const plan = config === null ? { problem: 'the configuration there is not valid' } : keyPlanOf(config, machine)
  if ('problem' in plan) return `the key of ${machine} is not taken away: ${plan.problem}`
  const why = keys.remove(plan)
  // A folder that stays closed to this account would refuse every later run too: without `--machine` the key is not asked about.
  return why === null ? null : `${why}; once it is removed, run \`scrum epic-team remove\` without --machine`
}

/** `scrum epic-team key --machine <name>`: makes the key of the team's Worker on this machine, for the team whose configuration `SCRUM_STATE_DIR` names, and says its public half. */
export function makeKeyHere(config: Config, machine: string, keys: WorkerKeys): EpicTeamResult {
  const plan = keyPlanOf(config, machine)
  if ('problem' in plan) return { isOk: false, text: plan.problem }
  try {
    return { isOk: true, text: `public-key ${keys.make(plan)}` }
  } catch (error) {
    return { isOk: false, text: (error as Error).message }
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** One thing `create` does, and how to take it back. `run` says why it could not, or nothing; `undo` says what a person has to know when it could not take it back, or nothing. */
type Step = { readonly run: () => string | null; readonly undo: () => string | null }

/** The steps run in order; when one fails, the ones before it are taken back, last first. Why it failed, and what could not be taken back. */
function runSteps(steps: readonly Step[]): string | null {
  const done: Step[] = []
  for (const step of steps) {
    const why = step.run()
    if (why !== null) {
      const kept = done.reverse().flatMap((one) => one.undo() ?? [])
      const told = kept.map((left) => `\n${left}`).join('')
      return `${why}${kept.length === 0 ? '; nothing was made' : `; ${kept.length} step${kept.length === 1 ? '' : 's'} could not be taken back: run \`scrum epic-team remove\` on the machines it was made on${told}`}`
    }
    done.push(step)
  }
  return null
}

/** The Worker as an option of the board's Assigned to field, which the Worker's sessions are started with (the team's sessions are refused without it). It stays when a later step fails: the option does no harm. */
function assigneeOptionStep(request: EpicTeamRequest, worker: string, added: string[]): Step {
  return {
    run: () => {
      if (request.addAssigneeOption === undefined) return null
      try {
        if (request.addAssigneeOption(worker) === 'added') added.push(worker)
        return null
      } catch (error) {
        return `${worker} could not be made an option of the Assigned to field: ${(error as Error).message.slice(0, 300)}`
      }
    },
    undo: () => null,
  }
}

const publicKeyLine = (output: string): string | null => /^public-key (\S+)$/m.exec(output)?.[1] ?? null

/** What making the team on one machine takes: the state directory, over ssh unless it is this machine, and the Worker's key where the template says where. */
function machineSteps(request: EpicTeamRequest, made: { config: Config }, text: string, name: string, publicKeys: Map<string, string>): readonly Step[] {
  const machine = made.config.launch?.ticket?.machines?.[name]
  if (machine === undefined) return []
  const plan = machine.keys === undefined ? null : keyPlanOf(made.config, name)
  if (machine.ssh === undefined) return plan === null ? [] : [localKeyStep(request, made.config.launch?.ticket?.machines ?? {}, name, plan, publicKeys)]
  const { ssh } = machine
  const command = machine.command ?? ['scrum']
  const ask = (words: readonly string[], input?: string) => request.remote.run(ssh, [...command, 'epic-team', ...words], input)
  const takenBack = (words: readonly string[]): string | null => {
    const result = ask(words)
    return result.isOk ? null : `${name} (${ssh}): ${result.output.slice(0, 600)}`
  }
  const write: Step = { run: () => { const result = ask(['write'], text); return result.isOk ? null : `it could not be made on ${name} (${ssh}): ${result.output.slice(0, 300)}` }, undo: () => takenBack(['remove']) }
  if (plan === null) return [write]
  const key: Step = {
    run: () => {
      const result = ask(['key', '--machine', name])
      const publicKey = result.isOk ? publicKeyLine(result.output) : null
      if (publicKey === null) return `the key of the Worker could not be made on ${name} (${ssh}): ${result.output.slice(0, 300)}`
      publicKeys.set(name, publicKey)
      return null
    },
    undo: () => takenBack(['remove', '--machine', name]),
  }
  return [write, key]
}

/** The key of the Worker on this machine, for a machine of the template that is no other than this one. */
function localKeyStep(request: EpicTeamRequest, machines: Machines, name: string, plan: ReturnType<typeof keyPlanOf>, publicKeys: Map<string, string>): Step {
  if ('problem' in plan) return { run: () => plan.problem, undo: () => null }
  const isHereNow = isHere(placementOf(name, machines), request.localMachine)
  return {
    run: () => {
      if (!isHereNow) return `${name} has no ssh and is not this machine (${request.localMachine}), so its key cannot be made from here`
      try {
        publicKeys.set(name, request.keys.make(plan))
        return null
      } catch (error) {
        return `the key of the Worker could not be made on ${name}: ${(error as Error).message}`
      }
    },
    undo: () => request.keys.remove(plan),
  }
}

/** The commands the node's owner runs to grant the keys, by machine: the public halves only. */
function grantsFile(request: EpicTeamRequest, config: Config, publicKeys: ReadonlyMap<string, string>, name: string): string {
  const lines = [...publicKeys].flatMap(([machine, key]) => {
    const plan = keyPlanOf(config, machine)
    return 'problem' in plan ? [] : [`# the key made on ${machine}`, grantCommandOf(plan, key)]
  })
  const file = grantFileOf(join(request.epics.dir, name))
  writeFileSync(file, `${lines.join('\n')}\n`)
  return file
}

/**
 * Puts the team's refresh and alerts under the scheduler of each machine the team was written to: here, and over ssh on the others (`scrum schedule install --name <team>` with the
 * machine's own `command`, which names the team's state directory). A team that nothing refreshes raises no finding and tells no lead anything, so this is part of making it.
 * A machine whose scheduler cannot be installed does not undo the team: the text says which, why, and the command to run there.
 */
function installSchedules(request: EpicTeamRequest, machines: Machines, dir: string, team: string): string {
  const failures = Object.entries(machines).flatMap(([name, machine]): readonly string[] => {
    if (machine.ssh !== undefined) {
      const words = [...(machine.command ?? ['scrum']), 'schedule', 'install', '--name', team]
      const result = request.remote.run(machine.ssh, words)
      return result.isOk ? [] : [`${name}: ${result.output.slice(0, 300)} (run: ssh ${machine.ssh} ${words.join(' ')})`]
    }
    if (!isHere(placementOf(name, machines), request.localMachine)) return []
    const why = request.schedule('install', dir, team)
    return why === null ? [] : [`${name}: ${why.slice(0, 300)} (run: SCRUM_STATE_DIR=${dir} scrum schedule install --name ${team})`]
  })
  return failures.length === 0 ? '' : `; the refresh and alerts schedule could not be installed on ${failures.join('; ')}`
}

/**
 * `scrum epic-team create <repo>#<n> --template <file>`: the state directory and the configuration of the team of the Epic, made from a template, here and on each
 * machine the template lists with an `ssh` (where the tickets that must run there start it), and the key of the team's Worker on each machine that says where it is made.
 * It stops when the team is there already, and when the org definition has not the Epic's unit and worker: it then writes what to add to the definition (the file
 * `agency org-apply` takes) and makes nothing, since a team the org does not have would be a finding from its first minute. When one machine cannot have it, none has it.
 * What it writes of the keys is the public halves, as the commands the node's owner runs to grant them.
 */
export function createEpicTeam(request: EpicTeamRequest, ref: string): EpicTeamResult {
  const parsed = parseTicketRef(ref)
  if (parsed === null) return { isOk: false, text: `'${ref.slice(0, 60)}' is not an Epic: write it as <repository>#<number>` }
  const dir = epicTeamDir(request.epics, parsed.number)
  const teamName = basename(dir)
  if (existsSync(dir)) return { isOk: false, text: `${dir} exists already: the team of ${ref} is made` }
  const repo = fullRepoOf(request.repos, parsed)
  if (typeof repo !== 'string') return { isOk: false, text: repo.problem }
  const made = configOf(request, parsed.number, `${repo}#${parsed.number}`)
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
  const machines = made.config.launch?.ticket?.machines ?? {}
  const textFor = (name: string | undefined): string => configText(overlaid(made.raw, name === undefined ? undefined : machines[name]?.config))
  const invalid = Object.keys(machines).find((name) => parseConfig(overlaid(made.raw, machines[name]?.config))?.launch?.ticket === undefined)
  if (invalid !== undefined) return { isOk: false, text: `the configuration made for ${invalid} from the template and its \`config\` is not valid, so the team is not made` }
  const publicKeys = new Map<string, string>()
  const names = Object.entries(machines).sort(([, left], [, right]) => Number(right.ssh !== undefined) - Number(left.ssh !== undefined)).map(([name]) => name)
  const text = textFor(names.find((name) => machines[name]?.ssh === undefined && isHere(placementOf(name, machines), request.localMachine)))
  const writeHere: Step = {
    run: () => { mkdirSync(dir, { recursive: true }); writeConfigFile(join(dir, 'config.json'), text); return null },
    undo: () => {
      const removed = removeTeamConfig(dir, request.keys, undefined, request.schedule)
      return removed.isOk ? null : removed.text
    },
  }
  const addedOptions: string[] = []
  const why = runSteps([assigneeOptionStep(request, worker, addedOptions), ...names.flatMap((name) => machineSteps(request, made, textFor(name), name, publicKeys)), writeHere])
  if (why !== null) return { isOk: false, text: `the team of ${ref} is not made: ${why}` }
  const grants = publicKeys.size === 0 ? '' : `; the commands that grant the keys (public halves only) are in ${grantsFile(request, made.config, publicKeys, request.epics.name.replace('{number}', String(parsed.number)))}`
  const where = names.filter((name) => made.config.launch?.ticket?.machines?.[name]?.ssh !== undefined)
  const unscheduled = installSchedules(request, machines, dir, teamName)
  const option = request.addAssigneeOption === undefined ? `; the board cannot add ${worker} to the options of Assigned to from here: add it before the team starts a ticket` : addedOptions.length === 0 ? '' : `; ${worker} is now an option of Assigned to`
  return { isOk: true, text: `made the team of ${ref}: ${dir}${where.length === 0 ? '' : ` and on ${where.join(', ')}`} (unit ${unit}, worker ${worker})${option}${grants}${unscheduled}` }
}
