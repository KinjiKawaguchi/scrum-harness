import { dirname } from 'node:path'
import { talkOf } from '../agency-runtime/config.ts'
import { teamNamesOf, type Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import type { WatchHookTimeout } from '../ports/index.ts'
import { watchTimeoutSecondsOf } from '../talk/wait.ts'

/**
 * M-WATCH-HOOK-SHORT: the team takes the owner's messages, whose watch lives for hours, but the settings file of a directory its members run under has a `scrum
 * watch` hook whose timeout is shorter. Claude Code ends the hook at its timeout, so an idle session stops taking messages when the shorter one runs out. It
 * happens when messages are turned on after the hooks were installed: the file keeps the timeout of the installer that wrote it.
 *
 * The directory a member runs under is the one whose session record the member's live session has: a directory of the machine that no member of the team runs
 * under (another login of the person) is not the team's, and its settings are not looked at. M-WATCH-HOOK-UNKNOWN (low) is raised, instead, when none of the
 * directories known has a live session of a member, or it is not known which directory a session belongs to: which directory the team uses is then not guessed.
 */
export function lintWatchHook(found: readonly WatchHookTimeout[], config: Config): readonly Finding[] {
  if (talkOf(config) === null || found.length === 0) return []
  const members = new Set(teamNamesOf(config))
  const ofTeam = found.filter((one) => one.sessions?.some((name) => members.has(name)) === true)
  if (ofTeam.length === 0) return [unknownDirectory(found)]
  const needed = watchTimeoutSecondsOf(config)
  return ofTeam
    .filter((one) => one.seconds === null || one.seconds < needed)
    .map((one) =>
      makeFinding({
        rule: 'M-WATCH-HOOK-SHORT',
        subject: one.path,
        severity: 'medium',
        message: `The scrum watch hook in ${one.path}, which a member of the team runs under, ends after ${one.seconds === null ? 'its default time' : `${one.seconds} s`}, but the watch of a team that takes the owner's messages runs for ${needed} s: an idle session stops taking messages when the hook ends`,
        fix: `Run scrum install --dir ${dirname(one.path)} (it writes the timeout of ${needed} s, and never lowers one that is longer)`,
      }),
    )
}

function unknownDirectory(found: readonly WatchHookTimeout[]): Finding {
  const isPairingUnknown = found.some((one) => one.sessions === null)
  return makeFinding({
    rule: 'M-WATCH-HOOK-UNKNOWN',
    subject: 'team',
    severity: 'low',
    message: isPairingUnknown
      ? 'The scrum watch hook is not checked: it is not known which Claude Code directory a session of the team runs under (the session folders and the settings files are not paired)'
      : `The scrum watch hook is not checked: no live session of a member of the team is found under any of the directories known (${found.map((one) => dirname(one.path)).join(', ')}), so which one the team uses is not known`,
    fix: 'Start the members, or list the directories they run under in `claudeConfigDirs` (or the funding sources); the check then reads their settings files',
  })
}
