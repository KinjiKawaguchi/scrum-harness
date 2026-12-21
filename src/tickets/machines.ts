import { OS_USER } from '../members/config.ts'

/**
 * The machines a team's tickets can run on: the name a ticket's `Runs on:` line uses, the name the machine's own hostname has when it differs, and (for a machine
 * other than the one that starts the ticket) how to reach it. A name that is not listed is taken as a hostname, and a ticket for it is refused when it is not this machine.
 */

/** A machine the team's tickets name. */
export type Machine = {
  /** The first label of the machine's hostname, when it is not the name the tickets use */
  readonly hostname?: string
  /** Where `ssh` reaches it (a host of the ssh configuration, or `user@host`). None: a ticket for it is refused on any other machine */
  readonly ssh?: string
  /** The program and the words that come before `ticket start` there: an absolute path or a bare word, then its arguments (`env SCRUM_STATE_DIR=… /path/scrum`). Default: `scrum` */
  readonly command?: readonly string[]
  /** Where the Worker's key is made on this machine: the `agency` program (an absolute path, a version whose `mcp` takes --key) and the folder of key files (outside any git work tree) */
  readonly keys?: { readonly agency: string; readonly dir: string; /** The node's data directory, for `--dir`, when the node there does not use its default */ readonly nodeDir?: string }
  /** The operating-system user the team's ticket sessions run as on this machine (and whose home they run in, with that user's own login); none: they run as the user of the harness */
  readonly user?: string
  /** What is laid over the team's configuration where `epic-team create` makes it on this machine (paths and programs that differ from machine to machine); objects are merged, other values replaced */
  readonly config?: Readonly<Record<string, unknown>>
}

export type Machines = Readonly<Record<string, Machine>>

export const MACHINE_WORDS =
  'it takes names of machines (letters, digits and . _ -, up to 40) and for each hostname (the first label of its hostname), ssh (a host or user@host, not starting with -) command (a list of words, the first an absolute path or a bare word) config (an object laid over the configuration made there) keys (agency: the absolute path of the agency program, dir: the absolute path of the folder of key files) and user (the name of an operating-system account, not root)'

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/
const SSH = /^[A-Za-z0-9_][A-Za-z0-9._@:-]{0,99}$/
const WORD = /^[^\u0000-\u001f\u007f]{1,500}$/
const FIRST_WORD = /^(?:\/[^\u0000-\u001f\u007f]{1,499}|[A-Za-z0-9][A-Za-z0-9._-]{0,99})$/
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** A program and its words as a list: the first an absolute path (or, unless `isPathOnly`, a bare word), at most 20 words, none with a control character. */
export function isCommandWords(raw: unknown, isPathOnly = false): raw is readonly string[] {
  const first = Array.isArray(raw) ? (raw[0] as unknown) : undefined
  const isFirstOk = typeof first === 'string' && (isPathOnly ? first.startsWith('/') && FIRST_WORD.test(first) : FIRST_WORD.test(first))
  return Array.isArray(raw) && raw.length >= 1 && raw.length <= 20 && raw.every((word) => typeof word === 'string' && WORD.test(word)) && isFirstOk
}

function parseMachine(raw: unknown): Machine | null {
  if (!isObject(raw) || Object.keys(raw).some((key) => !['hostname', 'ssh', 'command', 'keys', 'config', 'user'].includes(key))) return null
  const { hostname, ssh, command, keys, config, user } = raw
  if (user !== undefined && !(typeof user === 'string' && OS_USER.test(user) && user !== 'root')) return null
  if (config !== undefined && !isObject(config)) return null
  if (hostname !== undefined && !(typeof hostname === 'string' && NAME.test(hostname))) return null
  if (ssh !== undefined && !(typeof ssh === 'string' && SSH.test(ssh))) return null
  if (command !== undefined && !isCommandWords(command)) return null
  if (keys !== undefined && !(isObject(keys) && Object.keys(keys).every((name) => ['agency', 'dir', 'nodeDir'].includes(name)) && [keys.agency, keys.dir, ...(keys.nodeDir === undefined ? [] : [keys.nodeDir])].every((path) => typeof path === 'string' && path.startsWith('/') && WORD.test(path) && !path.includes('..')))) return null
  return { ...(hostname === undefined ? {} : { hostname: hostname as string }), ...(ssh === undefined ? {} : { ssh: ssh as string }), ...(command === undefined ? {} : { command: command as readonly string[] }), ...(keys === undefined ? {} : { keys: keys as Machine['keys'] }), ...(config === undefined ? {} : { config: config as Machine['config'] }), ...(user === undefined ? {} : { user: user as string }) }
}

/** The machines as a value of their own type, or null when a name is not allowed or an entry is of the wrong shape. */
export function parseMachines(raw: unknown): Machines | null {
  if (!isObject(raw) || Object.keys(raw).some((name) => !NAME.test(name))) return null
  const parsed = Object.entries(raw).map(([name, one]) => [name, parseMachine(one)] as const)
  return parsed.some(([, machine]) => machine === null) ? null : Object.fromEntries(parsed as readonly (readonly [string, Machine])[])
}

/** Where a ticket that names `where` runs: the first label of the machine's hostname, its listed name, and what is listed about it. */
export type Placement = { readonly hostname: string; readonly name: string; readonly machine?: Machine }

const sameName = (one: string, other: string): boolean => one.toLowerCase() === other.toLowerCase()

/** The machine a `Runs on:` value names: a listed name, or the hostname of a listed machine, or else a hostname as written. */
export function placementOf(where: string, machines: Machines): Placement {
  const entries = Object.entries(machines)
  const found = entries.find(([name]) => sameName(name, where)) ?? entries.find(([, machine]) => machine.hostname !== undefined && sameName(machine.hostname, where))
  if (found === undefined) return { hostname: where, name: where }
  return { hostname: found[1].hostname ?? found[0], name: found[0], machine: found[1] }
}

/** Whether a placement is this machine, whose hostname's first label is `local`. */
export const isHere = (placement: Placement, local: string): boolean => sameName(placement.hostname, local)
