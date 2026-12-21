/**
 * The configuration keys of git whose value git runs as a program. A key is one pattern here; `<x>` stands for the name a user gives (a tool, a driver, a remote, a
 * section's subsection). The tests list one row for every key, so a key that is missing is one row more.
 */
const COMMAND_KEYS = [
  'core\\.(pager|editor|sshcommand|fsmonitor|askpass|gitproxy|alternaterefscommand)',
  'diff\\.external',
  'sequence\\.editor',
  'gpg\\.(.+\\.)?program',
  'gpg\\.ssh\\.defaultkeycommand',
  'pager\\..+',
  '(difftool|mergetool)\\..+\\.(cmd|path)',
  '(browser|man)\\..+\\.(cmd|path)',
  '(web|help)\\.browser',
  'guitool\\..+\\.cmd',
  'diff\\..+\\.(textconv|command)',
  'filter\\..+\\.(clean|smudge|process)',
  'lfs\\.(customtransfer\\..+\\.path|extension\\..+\\.(clean|smudge))',
  'merge\\..+\\.driver',
  'trailer\\..+\\.(cmd|command)',
  'remote\\..+\\.(uploadpack|receivepack)',
  'interactive\\.difffilter',
  'uploadpack\\.packobjectshook',
  'sendemail\\.(.+\\.)?(smtpserver|tocmd|cccmd)',
]

/** The keys whose value git runs as a program, whatever the value is. */
const RUNS_VALUE = new RegExp(`^(${COMMAND_KEYS.join('|')})$`, 'i')

/** The keys whose value is a command line when it starts with `!`: an alias, a credential helper, what a submodule's update does. */
const RUNS_BANG_VALUE = /^(alias\..+|credential\..*helper|submodule\..+\.update)$/i

const isCredentialHelper = (key: string): boolean => /^credential\..*helper$/i.test(key)

/** Whether git runs the value as a program given the key alone, for a value the line does not show (`--config-env`). */
export const isCommandKey = (key: string): boolean => RUNS_VALUE.test(key) || RUNS_BANG_VALUE.test(key)

/** Whether a setting is one that git runs: a key of the list; an alias, a credential helper or a submodule's update that starts with `!`; or a credential helper that is an absolute path. */
export function isCommandSetting(key: string, value: string): boolean {
  if (RUNS_VALUE.test(key)) return true
  if (!RUNS_BANG_VALUE.test(key)) return false
  return value.startsWith('!') || (isCredentialHelper(key) && value.startsWith('/'))
}
