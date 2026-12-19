import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import { specOf } from './plan.ts'

/**
 * M-USER-CLIPBOARD: a member runs as an operating-system user (`launch.members.<name>.user`) and the tmux server has `set-clipboard on`, so what that member's session
 * writes to its terminal reaches the clipboard of the terminal tmux is shown on. The harness does not change the setting, which is the owner's; `set-clipboard external`
 * stops it and leaves tmux's own copying as it is. Low, with the team's tmux session as the subject. `isOpen` is what the server says (null or false: no finding).
 */
export function lintUserClipboard(config: Config, isOpen: boolean): readonly Finding[] {
  const users = [...new Set(Object.keys(config.launch?.members ?? {}).flatMap((name) => specOf(config, name).user ?? []))]
  if (!isOpen || config.launch === undefined || users.length === 0) return []
  return [
    makeFinding({
      rule: 'M-USER-CLIPBOARD',
      subject: config.launch.tmuxSession,
      severity: 'low',
      message: `The tmux server has set-clipboard on, and members run as ${users.length === 1 ? 'the user' : 'users'} ${users.join(', ')}: what their sessions write to their terminals reaches the clipboard of the terminal tmux is shown on`,
      fix: 'Run `tmux set-option -s set-clipboard external` (and put it in tmux.conf): tmux then sets the clipboard only when it copies itself. The harness does not change it',
    }),
  ]
}
