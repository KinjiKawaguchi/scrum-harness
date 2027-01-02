import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { parseArguments, readInput } from './command-line.ts'
import { COMMANDS, type Command, type Result } from './commands.ts'
import { parseFixedConfig, type FixedConfig } from './fixed-config.ts'
import { pathProblem, treeProblem, type FileFacts } from '../trust/ownership.ts'

/**
 * What the service account's entry point does when it is called. It runs only when root alone can change its configuration, its program, its node and the folders
 * of its search path, when the service account alone can open its home folder and the state folder, as the service account, for the session account. Everything
 * it knows of the machine is given to it.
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

/** A command of the list with the configuration it runs under, or why there is none. */
export type Prepared = { readonly refusal: string } | { readonly config: FixedConfig; readonly command: Command }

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

/** The home folder holds what the programs read as their settings, and the state folder holds the harness's records. */
const ownFoldersProblem = (config: FixedConfig, deps: ServiceDeps): string | null => closedFolderProblem(config.serviceHome, deps) ?? closedFolderProblem(config.stateDir, deps)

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

export function prepare(name: string, deps: ServiceDeps, commands: ReadonlyMap<string, Command> = COMMANDS): Prepared {
  const command = commands.get(name)
  if (command === undefined) return { refusal: `unknown command: ${JSON.stringify(name)}` }
  const trusted = trustedConfig(deps)
  if ('problem' in trusted) return { refusal: trusted.problem }
  const { config } = trusted
  const problem = callerProblem(config, deps) ?? programProblem(config, deps) ?? searchPathProblem(config, deps) ?? ownFoldersProblem(config, deps)
  if (problem !== null) return { refusal: problem }
  return { config, command }
}

export type Given = { readonly programDir: string; readonly args: readonly string[]; readonly input: Readable }

/**
 * Takes from the caller what the command states, and runs it. It is called after the process has the environment of the configuration. What an exception says is
 * not passed on: it can hold what is in a file of the state.
 */
export async function runCommand({ config, command }: { readonly config: FixedConfig; readonly command: Command }, given: Given): Promise<Result> {
  const parsed = parseArguments(command, given.args)
  if ('problem' in parsed) return { status: 2, lines: [`scrum-service: ${parsed.problem}`] }
  const read = command.input === undefined ? { input: undefined } : await readInput(given.input, command.input)
  if ('problem' in read) return { status: 2, lines: [`scrum-service: ${read.problem}`] }
  try {
    return await command.run({ config, programDir: given.programDir, ...parsed, input: read.input })
  } catch {
    return { status: 1, lines: ['scrum-service: the command failed'] }
  }
}
