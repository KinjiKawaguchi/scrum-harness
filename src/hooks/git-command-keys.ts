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

/**
 * The keys whose value names a place git takes programs or settings from: the folder its hooks run from, a file of settings it reads in, the folder it copies hooks from.
 * What is in the place is not read, so a line that sets one is refused, unless it sets the empty device, which is how a line leaves the place out.
 */
const PLACE_KEYS = /^(core\.hookspath|include\.path|includeif\..+\.path|init\.templatedir)$/i

/** A string that an expansion decides, which is how a line says that what it runs cannot be told from its text. */
export const UNREAD_LINE = 'eval "$PLACE"'

/** Whether the key names a place git takes programs or settings from. */
export const isPlaceKey = (key: string): boolean => PLACE_KEYS.test(key)

/** The line a setting stands for as something git runs, or null when it is not one: the value for a program, a string that cannot be read for a place that is not the empty device. */
export function lineOfSetting(key: string, value: string): string | null {
  if (isPlaceKey(key)) return value === '/dev/null' ? null : UNREAD_LINE
  if (!isCommandSetting(key, value)) return null
  return value.startsWith('!') ? value.slice(1) : value
}
