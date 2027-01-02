/**
 * The list of what the session account may ask of the service account. The caller is known as that account and no further, so the list holds what any agent of the
 * account may do. Nothing that changes the configuration, the keys or the installation belongs here.
 */
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { InputLimit, Shape } from './command-line.ts'
import type { FixedConfig } from './fixed-config.ts'

export type Result = { readonly status: number; readonly lines: readonly string[] }

/** A folder of the folder of the states, and why it cannot be a team's, or null. */
export type TeamFolder = { readonly id: string; readonly problem: string | null }

export type Call = {
  readonly config: FixedConfig
  /** The folder of the placed program, named by its commit */
  readonly programDir: string
  readonly args: readonly string[]
  readonly flags: Readonly<Record<string, string>>
  /** The JSON value of standard input, for a command that states a limit for it */
  readonly input: unknown
  /** Every folder of the folder of the states, for a command on each team; none for another */
  readonly teams: readonly TeamFolder[]
}

export type Command = Shape & {
  readonly input?: InputLimit
  /**
   * `one`: the caller names the team by `--team`, and the command runs with that team's state folder. `each`: it is told of every team's folder. `none`: it reads
   * no team's state. Each command says which: one run for no team has no state folder set, and the harness's modules would take the one in the service
   * account's home for a team's.
   */
  readonly teamsOf: 'one' | 'each' | 'none'
  /** The command records a decision: it takes `--caller`, a name of the team, and runs with it as `SCRUM_NAME`. */
  readonly caller?: true
  /** Runs in the environment of the fixed configuration. A module of the harness is loaded here, so that it reads no other. */
  readonly run: (call: Call) => Result | Promise<Result>
}

const namesOf = (lines: readonly string[]): string => lines.map((line) => line.split('=', 1)[0] ?? '').filter((name) => name !== '').toSorted().join(' ')

/** The user id of an account and its groups, by id and by name, or null when the machine cannot tell. */
function accountOf(name: string): { readonly uid: number; readonly gids: readonly number[]; readonly groups: readonly string[] } | null {
  try {
    const id = (flag: string): string => execFileSync('/usr/bin/id', [flag, name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    return { uid: Number(id('-u')), gids: id('-G').split(/\s+/).map(Number), groups: id('-Gn').split(/\s+/) }
  } catch {
    return null
  }
}

/** Whether the program has the compile cache that the session account's calls read: node reads the folder named by its version and that account's number. */
function compileCache({ config, programDir }: Call): string {
  const none = `none for node ${process.versions.node}, so each call of ${config.sessionUser} compiles the program (place the program again to make it)`
  try {
    const uid = accountOf(config.sessionUser)?.uid
    const names = readdirSync(join(programDir, 'cache')).filter((name) => name.startsWith(`v${process.versions.node}-`) && name.endsWith(`-${uid}`))
    // A folder with nothing in it holds no cache.
    return names.some((name) => readdirSync(join(programDir, 'cache', name)).length > 0) ? 'there' : none
  } catch {
    return none
  }
}

/** What is in effect, for a person or a test to hold against the configuration: names of variables, never their values. */
const check: Command = {
  teamsOf: 'each',
  run: async (call) => {
    const { config, programDir, teams } = call
    const [{ viewReport }, { VIEW_MARKER }] = await Promise.all([import('./view-check.ts'), import('../view/marker.ts')])
    const copies = viewReport(config, { marker: VIEW_MARKER, teams: teams.map(({ id }) => id), session: accountOf(config.sessionUser), service: accountOf(config.serviceUser)?.uid ?? null })
    const areTeamsSound = teams.every(({ problem }) => problem === null)
    const isSound = areTeamsSound && copies.isSound
    const why = areTeamsSound ? 'the copies are not' : 'the folder of a team is not'
    const verdict = isSound ? 'ok' : `not ok, for ${why} as it is to be (see below)`
    return {
      status: isSound ? 0 : 1,
      lines: [
        `${verdict}: ${config.sessionUser} may call, ${config.serviceUser} runs, root alone can change the program, and ${config.serviceUser} alone can open its home folder and the folder of the states`,
        `commit: ${basename(programDir)}`,
        `compile cache: ${compileCache(call)}`,
        `environment: ${namesOf(Object.keys(process.env))}`,
        `environment of a child: ${namesOf(execFileSync('/usr/bin/env', { encoding: 'utf8' }).split('\n'))}`,
        ...teams.map(({ id, problem }) => `team ${id}: ${problem ?? 'ok'}`),
        ...copies.lines,
      ],
    }
  },
}

const acks: Command = {
  teamsOf: 'one',
  run: async () => {
    const [{ paths }, { acksCommand }] = await Promise.all([import('../store.ts'), import('../cli-commands.ts')])
    return { status: 0, lines: [acksCommand(paths())] }
  },
}

const ack: Command = {
  teamsOf: 'one',
  caller: true,
  args: [/[A-Z]{1,3}-[A-Z0-9-]{1,40}/, /.{1,200}/],
  optional: { for: /\d{1,4}[mhd]/, until: /[0-9TZ:.+-]{10,40}/ },
  input: { maxBytes: 20_000, timeoutMs: 5_000, keys: ['reason'] },
  run: async ({ args, flags, input }) => {
    const [{ paths }, { loadConfig }, { buildPorts }, { ackCommand }, { publishAfter }] = await Promise.all([import('../store.ts'), import('../config.ts'), import('../wiring.ts'), import('../cli-commands.ts'), import('../view/publish.ts')])
    const config = loadConfig()
    if (config === null) return { status: 1, lines: ['not recorded: the configuration of the team cannot be read'] }
    const ports = buildPorts(config)
    const now = new Date()
    const line = ackCommand(paths(), args, { ...flags, ...(input as Readonly<Record<string, string>>) }, config, now, ports.issues ?? null)
    // The judgement reads some of what is recorded, so the copy follows, as at the end of a command of the command line.
    publishAfter(paths(), () => ports, now)
    return { status: 0, lines: [line] }
  },
}

/** Writes the copy the session account judges from, with this program: `--in-use no` where it is put in place and the sessions do not run it yet. */
const publish: Command = {
  teamsOf: 'one',
  flags: { 'in-use': /yes|no/ },
  run: async ({ flags }) => {
    const [{ paths }, { loadConfig }, { buildPorts }, { publishView }] = await Promise.all([import('../store.ts'), import('../config.ts'), import('../wiring.ts'), import('../view/publish.ts')])
    const config = loadConfig()
    if (config === null) return { status: 1, lines: ['not written: the configuration of the team cannot be read'] }
    const done = publishView({ p: paths(), ports: buildPorts(config), now: new Date(), isBeforeUse: flags['in-use'] === 'no' })
    if (done.kind === 'published') return { status: 0, lines: ['written'] }
    const why = done.kind === 'off' ? 'this machine has no copy for this state folder' : done.kind === 'gone' ? 'the state folder of the team is gone' : done.reason
    return { status: 1, lines: [`not written: ${why}`] }
  },
}

export const COMMANDS: ReadonlyMap<string, Command> = new Map([
  ['check', check],
  ['acks', acks],
  ['ack', ack],
  ['publish', publish],
])
