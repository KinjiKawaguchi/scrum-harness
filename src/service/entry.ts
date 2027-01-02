import { join } from 'node:path'
import { parseFixedConfig, type FixedConfig } from './fixed-config.ts'
import { pathProblem, treeProblem, type FileFacts } from './ownership.ts'

/**
 * What the service account's entry point does when it is called. It runs only when root alone can change its configuration, its program and its node, as the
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

/** A command of the list with the configuration it runs under, or why there is none. */
export type Prepared = { readonly refusal: string } | { readonly config: FixedConfig; readonly command: Command }

/** A command of the list. It is run after the process has the environment of the configuration. */
export type Command = (config: FixedConfig, args: readonly string[]) => { readonly status: number; readonly lines: readonly string[] }

const check: Command = (config, args) =>
  args.length > 0
    ? { status: 2, lines: ['`check` takes no argument'] }
    : { status: 0, lines: [`ok: ${config.sessionUser} may call, ${config.serviceUser} runs, and root alone can change the program`] }

const COMMANDS: ReadonlyMap<string, Command> = new Map([['check', check]])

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

export function prepare(name: string, deps: ServiceDeps): Prepared {
  const command = COMMANDS.get(name)
  if (command === undefined) return { refusal: `unknown command: ${JSON.stringify(name)}` }
  const trusted = trustedConfig(deps)
  if ('problem' in trusted) return { refusal: trusted.problem }
  const { config } = trusted
  const problem = callerProblem(config, deps) ?? programProblem(config, deps)
  if (problem !== null) return { refusal: problem }
  return { config, command }
}
