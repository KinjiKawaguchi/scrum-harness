import { talkOf } from '../agency-runtime/config.ts'
import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import type { WatchHookTimeout } from '../ports/index.ts'
import { watchTimeoutSecondsOf } from '../talk/wait.ts'
import { dirname } from 'node:path'

/**
 * M-WATCH-HOOK-SHORT: the team takes the owner's messages, whose watch lives for hours, but a settings file it writes hooks into has a `scrum watch` hook whose
 * timeout is shorter. Claude Code ends the hook at its timeout, so an idle session stops taking messages when the shorter one runs out. It happens when messages are
 * turned on after the hooks were installed: the file keeps the timeout of the installer that wrote it.
 */
export function lintWatchHook(found: readonly WatchHookTimeout[], config: Config): readonly Finding[] {
  if (talkOf(config) === null) return []
  const needed = watchTimeoutSecondsOf(config)
  return found
    .filter((one) => one.seconds === null || one.seconds < needed)
    .map((one) =>
      makeFinding({
        rule: 'M-WATCH-HOOK-SHORT',
        subject: one.path,
        severity: 'medium',
        message: `The scrum watch hook in ${one.path} ends after ${one.seconds === null ? 'its default time' : `${one.seconds} s`}, but the watch of a team that takes the owner's messages runs for ${needed} s: an idle session stops taking messages when the hook ends`,
        fix: `Run scrum install --dir ${dirname(one.path)} (it writes the timeout of ${needed} s, and never lowers one that is longer)`,
      }),
    )
}
