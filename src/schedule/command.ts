import type { Config } from '../config.ts'
import type { ScheduledJob, Scheduler, ScheduleSetup } from '../ports/index.ts'

/** The background loop: stall detection (E-STALL, Q-EMPTY) once every 5 minutes. The watch process lives for 50 minutes, shorter than the 60-minute limit. */
export const ALERTS_JOB: ScheduledJob = { name: 'alerts', args: ['alerts'], everySeconds: 300 }

/**
 * The board refresh, every 5 minutes, for a team that makes ticket sessions: it is what ends a session that is over, closes its window and removes its worktree.
 * The hooks of a running session start a refresh too, but a team with no session running (an Epic's team between tickets) has none to do it.
 */
export const REFRESH_JOB: ScheduledJob = { name: 'refresh', args: ['refresh'], everySeconds: 300 }

/** The jobs a team needs under the scheduler: stall detection, and the refresh when the team has a `launch.ticket` section. */
export const jobsOf = (config: Config | null): readonly ScheduledJob[] => (config?.launch?.ticket === undefined ? [ALERTS_JOB] : [ALERTS_JOB, REFRESH_JOB])

export const SCHEDULE_USAGE = 'Usage: scrum schedule <install|uninstall|status|print> [--name <team>]'

export type ScheduleResult = { readonly ok: boolean; readonly text: string }

/**
 * `scrum schedule`: puts the background loop under this platform's scheduler. `print` shows the files that `install` would write, and writes nothing.
 * `setup` is the machine's values (or the message why they cannot be worked out); `scheduler` is null on a platform with no adapter.
 */
export function scheduleCommand(action: string, scheduler: Scheduler | null, setup: ScheduleSetup | string, jobs: readonly ScheduledJob[] = [ALERTS_JOB]): ScheduleResult {
  if (!['install', 'uninstall', 'status', 'print'].includes(action)) return { ok: false, text: SCHEDULE_USAGE }
  if (scheduler === null) return { ok: false, text: 'There is no scheduler for this platform (launchd on macOS and systemd on Linux are supported)' }
  if (typeof setup === 'string') return { ok: false, text: setup }
  const each = (act: (job: ScheduledJob) => string): ScheduleResult => ({ ok: true, text: jobs.map(act).join('\n') })
  if (action === 'print') return each((job) => scheduler.files(job, setup).map((file) => `# ${file.path}\n${file.content}`).join('\n'))
  if (action === 'status') return each((job) => scheduler.status(job, setup))
  return each((job) => (action === 'install' ? scheduler.install(job, setup) : scheduler.uninstall(job, setup)))
}
