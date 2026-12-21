import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseConfig } from '../config.ts'
import type { Scheduler } from '../ports/index.ts'
import { ALERTS_JOB, jobsOf, REFRESH_JOB, scheduleCommand } from './command.ts'
import { scheduleSetup, type SetupInputs } from './setup.ts'

/** What puts a team's refresh and alerts under the scheduler of this machine: `install` or `uninstall`, for the team whose state directory is given. Why it could not, or null. */
export type TeamSchedule = (action: 'install' | 'uninstall', stateDir: string, team: string) => string | null

/** The values of this machine that every team's schedule shares: where the harness is, the program that runs it, and the PATH of the login shell. */
export type MachineInputs = Pick<SetupInputs, 'home' | 'scrumDir' | 'defaultStateDir' | 'nodePath' | 'shellPath'>

/** The team's configuration in its state directory, or null when it is not there or cannot be read. */
function configIn(stateDir: string) {
  try {
    const path = join(stateDir, 'config.json')
    return existsSync(path) ? parseConfig(JSON.parse(readFileSync(path, 'utf8'))) : null
  } catch {
    return null
  }
}

/**
 * The same as `scrum schedule <action> --name <team>` run with `SCRUM_STATE_DIR` set to the team's state directory: the team's jobs under the scheduler of this machine, with the
 * team's name in the unit names so that the teams of one machine do not share a unit. `install` puts the jobs the team's configuration needs (the alerts, and the refresh for a team
 * that starts tickets); `uninstall` takes both away, whatever the configuration says, since a job that was never there is nothing to take.
 */
export function scheduleOfTeam(scheduler: Scheduler | null, machine: MachineInputs): TeamSchedule {
  return (action, stateDir, team) => {
    const config = action === 'install' ? configIn(stateDir) : null
    if (action === 'install' && config === null) return `the configuration in ${stateDir} cannot be read`
    const setup = scheduleSetup({ ...machine, stateDir, instance: team, requireGh: action === 'install' })
    try {
      const result = scheduleCommand(action, scheduler, setup, action === 'install' ? jobsOf(config) : [ALERTS_JOB, REFRESH_JOB])
      return result.ok ? null : result.text
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }
}
