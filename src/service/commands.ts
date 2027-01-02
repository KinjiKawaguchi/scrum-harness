/**
 * The list of what the session account may ask of the service account. The caller is known as that account and no further, so the list holds what any agent of the
 * account may do. Nothing that changes the configuration, the keys or the installation belongs here.
 */
import { execFileSync } from 'node:child_process'
import { basename } from 'node:path'
import type { InputLimit, Shape } from './command-line.ts'
import type { FixedConfig } from './fixed-config.ts'

export type Result = { readonly status: number; readonly lines: readonly string[] }

export type Call = {
  readonly config: FixedConfig
  /** The folder of the placed program, named by its commit */
  readonly programDir: string
  readonly args: readonly string[]
  readonly flags: Readonly<Record<string, string>>
  /** The JSON value of standard input, for a command that states a limit for it */
  readonly input: unknown
}

export type Command = Shape & {
  readonly input?: InputLimit
  /** Runs in the environment of the fixed configuration. A module of the harness is loaded here, so that it reads no other. */
  readonly run: (call: Call) => Result | Promise<Result>
}

const namesOf = (lines: readonly string[]): string => lines.map((line) => line.split('=', 1)[0] ?? '').filter((name) => name !== '').toSorted().join(' ')

/** What is in effect, for a person or a test to hold against the configuration: names of variables, never their values. */
const check: Command = {
  run: ({ config, programDir }) => ({
    status: 0,
    lines: [
      `ok: ${config.sessionUser} may call, ${config.serviceUser} runs, root alone can change the program, and ${config.serviceUser} alone can open its home and state folders`,
      `commit: ${basename(programDir)}`,
      `environment: ${namesOf(Object.keys(process.env))}`,
      `environment of a child: ${namesOf(execFileSync('/usr/bin/env', { encoding: 'utf8' }).split('\n'))}`,
    ],
  }),
}

const acks: Command = {
  run: async () => {
    const [{ paths }, { acksCommand }] = await Promise.all([import('../store.ts'), import('../cli-commands.ts')])
    return { status: 0, lines: [acksCommand(paths())] }
  },
}

/** Writes the copy the session account judges from, with this program: what puts a new program in place runs this before it points at it. */
const publish: Command = {
  run: async () => {
    const [{ paths }, { loadConfig }, { buildPorts }, { publishView }] = await Promise.all([import('../store.ts'), import('../config.ts'), import('../wiring.ts'), import('../view/publish.ts')])
    const config = loadConfig()
    if (config === null) return { status: 1, lines: ['not written: the configuration of the team cannot be read'] }
    const done = publishView({ p: paths(), ports: buildPorts(config), now: new Date() })
    if (done.kind === 'published') return { status: 0, lines: ['written'] }
    return { status: 1, lines: [done.kind === 'off' ? 'not written: this machine has no copy for this state folder' : `not written: ${done.reason}`] }
  },
}

export const COMMANDS: ReadonlyMap<string, Command> = new Map([
  ['check', check],
  ['acks', acks],
  ['publish', publish],
])
