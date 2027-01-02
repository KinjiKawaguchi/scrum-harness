import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { parseArguments, readInput, type Shape } from './command-line.ts'
import { COMMANDS, type Command, type Result, type TeamFolder } from './commands.ts'
import { parseFixedConfig, type FixedConfig } from './fixed-config.ts'
import { pathProblem, treeProblem, type FileFacts } from '../trust/ownership.ts'
import { TEAM_ID } from '../trust/team-id.ts'

/**
 * What the service account's entry point does when it is called. It runs only when root alone can change its configuration, its program, its node and the folders
 * of its search path, when the service account alone can open its home folder, the folder of the states and the state folder of the team that is named, as the
 * service account, for the session account. Everything it knows of the machine is given to it.
 */
export type ServiceDeps = {
  readonly configPath: string
  /** The folder of the placed program, which holds `bin`, `src` and a link to node */
  readonly programDir: string
  readonly readText: (path: string) => string | null
  readonly facts: FileFacts
  readonly accountUid: (name: string) => number | null
  readonly uid: number
  /** The user id `sudo` names the caller by */
  readonly callerUid: string | undefined
}

export type Ready = {
  readonly config: FixedConfig
  readonly command: Command
  /** The team the caller named, for a command on one */
  readonly team: string | null
  readonly teams: readonly TeamFolder[]
}

/** A command of the list with the configuration it runs under, why it is refused, or how it was called wrongly. */
export type Prepared = { readonly refusal: string } | { readonly usage: string } | Ready

function callerProblem(config: FixedConfig, deps: ServiceDeps): string | null {
  if (deps.uid !== deps.accountUid(config.serviceUser)) return 'it is not run as the service account'
  const caller = /^\d+$/.test(deps.callerUid ?? '') ? Number(deps.callerUid) : null
  if (caller === null || caller !== deps.accountUid(config.sessionUser)) return 'the caller is not the session account (call it with `sudo -u`)'
  return null
}

function programProblem(config: FixedConfig, deps: ServiceDeps): string | null {
  const link = join(deps.programDir, 'node')
  const isNodeLink = deps.facts.entry(link)?.kind === 'link' && deps.facts.linkTarget(link) === config.node
  if (!isNodeLink) return 'the node of the program is not the one the configuration names'
  return treeProblem(deps.programDir, deps.facts)
}

/** A folder of the service account's own, which no other account can open, reached by names that root or that account alone can change. It is asked after the caller. */
function closedFolderProblem(folder: string, deps: ServiceDeps): string | null {
  const problem = pathProblem(folder, deps.facts, [0, deps.uid])
  if (problem !== null) return problem
  const entry = deps.facts.entry(folder)
  const isClosed = entry?.kind === 'folder' && entry.uid === deps.uid && (entry.mode & 0o077) === 0
  return isClosed ? null : `${folder} is not a folder that the service account alone can open`
}

/** The home folder holds what the programs read as their settings, and the folder of the states holds the harness's records. */
const ownFoldersProblem = (config: FixedConfig, deps: ServiceDeps): string | null => closedFolderProblem(config.serviceHome, deps) ?? closedFolderProblem(config.stateRoot, deps)

/** A name under the folder of the states is a team's when it is a folder, not a link, that the service account alone can open. */
const teamProblem = (config: FixedConfig, id: string, deps: ServiceDeps): string | null => closedFolderProblem(join(config.stateRoot, id), deps)

const teamFolders = (config: FixedConfig, deps: ServiceDeps): readonly TeamFolder[] =>
  deps.facts.names(config.stateRoot).toSorted().map((name) => (TEAM_ID.test(name) ? { id: name, problem: teamProblem(config, name, deps) } : { id: JSON.stringify(name), problem: 'this is not the name of a team' }))

/** What is started by name is looked for in these folders. */
const searchPathProblem = (config: FixedConfig, deps: ServiceDeps): string | null =>
  config.path.split(':').map((folder) => pathProblem(folder, deps.facts)).find((problem) => problem !== null) ?? null

function trustedConfig(deps: ServiceDeps): { readonly config: FixedConfig } | { readonly problem: string } {
  const text = deps.readText(deps.configPath)
  if (text === null) return { problem: `there is no configuration at ${deps.configPath}` }
  const problem = pathProblem(deps.configPath, deps.facts)
  if (problem !== null) return { problem }
  const parsed = parseFixedConfig(text)
  return 'config' in parsed ? parsed : { problem: `${deps.configPath}: ${parsed.problem}` }
}

/** `process.env` is what the modules of the harness read, so the object is changed in place: nothing that was in it stays. */
export function replaceEnvironment(target: Record<string, string | undefined>, environment: Readonly<Record<string, string>>): void {
  for (const name of Object.keys(target)) delete target[name]
  Object.assign(target, environment)
}

/** A name as `SCRUM_NAME` gives it. Whether it is one of the team is asked when the command runs. */
const CALLER = /.{1,80}/

/** What a command takes: a command on one team takes its name, and one that records a decision the caller's, besides what it states. */
const shapeOf = (command: Command): Shape => ({
  ...command,
  flags: { ...command.flags, ...(command.teamsOf === 'one' ? { team: TEAM_ID } : {}), ...(command.caller === true ? { caller: CALLER } : {}) },
})

/**
 * The name a decision is recorded under is to be one the team knows, so that a slip in it does not stand in the records as somebody's. It proves nothing: any
 * agent of the session account can name any member.
 */
async function nameProblem(caller: string): Promise<string | null> {
  const [{ loadConfig }, { baseName }, { isOrgLead }] = await Promise.all([import('../config.ts'), import('../usage/attribution.ts'), import('../freeze/freeze.ts')])
  const config = loadConfig()
  if (config === null) return 'the configuration of the team cannot be read'
  const name = baseName(caller)
  const isKnown = name === config.techlead || config.members.includes(name) || isOrgLead(caller, config)
  return isKnown ? null : `${JSON.stringify(caller)} is not the lead, a member or an org lead of the team`
}

/** The team is read from the arguments here, before the environment is made from it. */
function withTeam(config: FixedConfig, command: Command, args: readonly string[], deps: ServiceDeps): Prepared {
  if (command.teamsOf !== 'one') return { config, command, team: null, teams: command.teamsOf === 'each' ? teamFolders(config, deps) : [] }
  const parsed = parseArguments(shapeOf(command), args)
  if ('problem' in parsed) return { usage: parsed.problem }
  const team = parsed.flags.team ?? ''
  const problem = teamProblem(config, team, deps)
  return problem === null ? { config, command, team, teams: [] } : { refusal: problem }
}

export function prepare(name: string, deps: ServiceDeps, commands: ReadonlyMap<string, Command> = COMMANDS, args: readonly string[] = []): Prepared {
  const command = commands.get(name)
  if (command === undefined) return { refusal: `unknown command: ${JSON.stringify(name)}` }
  const trusted = trustedConfig(deps)
  if ('problem' in trusted) return { refusal: trusted.problem }
  const { config } = trusted
  const problem = callerProblem(config, deps) ?? programProblem(config, deps) ?? searchPathProblem(config, deps) ?? ownFoldersProblem(config, deps)
  if (problem !== null) return { refusal: problem }
  return withTeam(config, command, args, deps)
}

export type Given = { readonly programDir: string; readonly args: readonly string[]; readonly input: Readable }

/**
 * Takes from the caller what the command states, and runs it. It is called after the process has the environment of the configuration. What an exception says is
 * not passed on: it can hold what is in a file of the state.
 */
export async function runCommand({ config, command, teams }: Ready, given: Given): Promise<Result> {
  const parsed = parseArguments(shapeOf(command), given.args)
  if ('problem' in parsed) return { status: 2, lines: [`scrum-service: ${parsed.problem}`] }
  const read = command.input === undefined ? { input: undefined } : await readInput(given.input, command.input)
  // 2 says that nothing was run. A caller that was cut off while it wrote is not told so.
  if ('problem' in read) return { status: read.isCut === true ? 1 : 2, lines: [`scrum-service: ${read.problem}`] }
  try {
    if (command.caller === true) {
      const caller = parsed.flags.caller ?? ''
      const problem = await nameProblem(caller)
      if (problem !== null) return { status: 2, lines: [`scrum-service: ${problem}`] }
      // What the harness takes for the name of the session that runs it. It is never empty here, which would stand for a person at a terminal.
      process.env.SCRUM_NAME = caller
    }
    return await command.run({ config, programDir: given.programDir, ...parsed, input: read.input, teams })
  } catch {
    return { status: 1, lines: ['scrum-service: the command failed'] }
  }
}
