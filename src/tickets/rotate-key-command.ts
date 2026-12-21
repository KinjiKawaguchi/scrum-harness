import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { parseConfig, type Config } from '../config.ts'
import { paths, type Paths } from '../store.ts'
import { siblingStateDirs } from './epic-sharing.ts'
import { readGrantRecord } from './grants.ts'
import { isHere, placementOf } from './machines.ts'
import { configFileOf, oldGrantsOf, rotationScript } from './rotate-key.ts'

const USAGE = 'usage: scrum epic-team rotate-key <team> --from <address>[,<address>...] [--machine <name>]'

const configOfDir = (dir: string): Config | null => {
  try {
    return parseConfig(JSON.parse(readFileSync(configFileOf(dir), 'utf8')))
  } catch {
    return null
  }
}

/** The state directory of a team by its folder's name, or else by the unit its configuration names: among this team's own folder and the folders beside it. */
function teamDirOf(p: Paths, team: string): string | null {
  const dirs = siblingStateDirs(p.dir, true)
  return dirs.find((dir) => basename(dir) === team) ?? dirs.find((dir) => configOfDir(dir)?.orgUnit === team) ?? null
}

/** The machine the key is rotated on: the one named, or the only one with keys that is this machine. The script writes the configuration it is run beside, so it is printed on that machine. */
function machineOf(config: Config, named: string | undefined, local: string): { readonly machine: string } | { readonly problem: string } {
  const machines = config.launch?.ticket?.machines ?? {}
  const withKeys = Object.keys(machines).filter((name) => machines[name]?.keys !== undefined)
  const here = withKeys.filter((name) => isHere(placementOf(name, machines), local))
  if (named !== undefined) {
    if (!withKeys.includes(named)) return { problem: `${named} has no launch.ticket.machines.${named}.keys: it says where the key of the Worker is made there` }
    return here.includes(named) ? { machine: named } : { problem: `${named} is not this machine: run this on ${named}, which writes the team's configuration there` }
  }
  if (here.length === 1) return { machine: here[0] as string }
  return { problem: here.length === 0 ? `none of the machines with keys (${withKeys.join(', ') || 'none'}) is this machine: run this on one of them` : `more than one machine with keys is this machine (${here.join(', ')}): name one with --machine` }
}

/**
 * `scrum epic-team rotate-key <team> --from <addresses>`: prints the bash procedure that replaces the key of the team's Worker on this machine (a new key and its grant, the team's
 * configuration pointed at it, a test message, then the old grant ended). It runs none of it. The old grants it names are the active ones in the team's last list of the node's grants.
 */
export function rotateKeyCommand(p: Paths, positional: readonly string[], flags: Readonly<Record<string, string | true>>, local: string, now: Date): { readonly isOk: boolean; readonly text: string } {
  const team = positional[1]
  if (positional[0] !== 'rotate-key' || team === undefined || typeof flags.from !== 'string') return { isOk: false, text: USAGE }
  const dir = teamDirOf(p, team)
  const config = dir === null ? null : configOfDir(dir)
  if (dir === null || config === null) return { isOk: false, text: `no team ${team} with a valid configuration is beside this team's state directory` }
  const chosen = machineOf(config, typeof flags.machine === 'string' ? flags.machine : undefined, local)
  if ('problem' in chosen) return { isOk: false, text: chosen.problem }
  const record = readGrantRecord(paths(dir).agentGrants)
  const made = rotationScript({
    config,
    configPath: configFileOf(dir),
    machine: chosen.machine,
    froms: flags.from.split(',').map((one) => one.trim()),
    stamp: now.toISOString().slice(0, 10).replace(/-/g, ''),
    old: record === null ? [] : oldGrantsOf(record.grants, config),
  })
  return 'problem' in made ? { isOk: false, text: made.problem } : { isOk: true, text: made.script }
}
