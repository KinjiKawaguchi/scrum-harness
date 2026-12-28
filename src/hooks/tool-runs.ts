import { settingLines } from './option-programs.ts'
import { quoted } from './handed-paths.ts'
import { toolOf } from './tool-names.ts'
import { executedIn } from './wget-settings.ts'

/**
 * What the tools that fetch and send files run for a line: the options, settings and variables whose value is a command or a program, by the documentation of each.
 * A value is given back as text to read as a line of shell, also where a tool splits it into words itself or takes it as the path of a program.
 * What a transfer program is told on its input or by `-c` is read by `transfer-lines.ts`. A library that a tool loads and a file of settings that the line does not write are no lines of this kind.
 */

type Runs = {
  /** The options whose value is run */
  readonly options?: readonly string[]
  /** The variables of the environment whose value is run */
  readonly variables?: readonly string[]
  /** Whether a long option may be cut short */
  readonly isCutShort?: boolean
  /** Further values that are run, where they do not stand as the whole value of an option */
  readonly settings?: (words: readonly string[]) => readonly string[]
}

/** The values of an option: in the next word, behind a `=`, or behind its letter. A letter may stand in a word with switches in front of it, digits too. */
export function valuesOf(words: readonly string[], option: string, isCutShort = false): readonly string[] {
  const isLetter = /^-[A-Za-z]$/.test(option)
  return words.flatMap((word, at) => {
    const next = words[at + 1] ?? ''
    if (isLetter) {
      const found = /^-[A-Za-z0-9]/.test(word) ? word.indexOf(option[1] as string, 1) : -1
      return found === -1 ? [] : [word.slice(found + 1) || next]
    }
    const [, name = '', isSet = '', joined = ''] = /^(--[^=]*)(=?)(.*)$/s.exec(word) ?? []
    const isIt = name === option || (isCutShort && name.length > 4 && option.startsWith(name))
    return !isIt ? [] : [isSet === '' ? next : joined]
  })
}

const unquoted = (text: string): string => text.replace(/"([^"]*)"|'([^']*)'/g, (_, double?: string, single?: string) => double ?? single ?? '')

/** `wget -e use_askpass=program`: the name of a setting is read without its case, `-` and `_`. */
const askpassSettings = (words: readonly string[]): readonly string[] => executedIn(words).flatMap((setting) => {
  const [, name = '', value = ''] = /^\s*([A-Za-z_-]+)\s*=\s*(.*)$/s.exec(setting) ?? []
  return name.replace(/[-_]/g, '').toLowerCase() === 'useaskpass' ? [value] : []
})

/** `aria2c` writes its options as lines `name=value`, so a value that holds the end of a line can give it a command of its own. */
const injectedHooks = (words: readonly string[]): readonly string[] => words.flatMap((word) => word.split('\n').slice(1).flatMap((line) => /^on-(?:bt-)?download-[a-z]+=(.*)$/.exec(line)?.[1] ?? []))

/** The command of `yt-dlp --use-postprocessor "Exec:exec_cmd=line;when=…"`. */
const execPostprocessors = (words: readonly string[]): readonly string[] => valuesOf(words, '--use-postprocessor', true).flatMap((value) => {
  const given = /^(?:Exec|ExecPP|ExecAfterDownload):(.*)$/is.exec(value)?.[1] ?? ''
  return [...given.matchAll(/(?:^|;)exec_cmd=([^;]*)/g)].map(([, line = '']) => line)
})

/** `--downloader-args name:words` hands the words to another program, which has options of this kind too. Without a name they go to whichever is used. */
const downloaderArguments = (words: readonly string[]): readonly string[] => ['--downloader-args', '--external-downloader-args'].flatMap((option) => valuesOf(words, option, true)).flatMap((value) => {
  const [, program = '', behind = value] = /^([A-Za-z0-9_+]+):(.*)$/s.exec(value) ?? []
  return (program === '' || program === 'default' ? ['aria2c', 'wget'] : [program]).map((one) => `${one} ${behind}`)
})

/** The moment in front of a command of `--exec`, as in `after_move:line`, and the protocol or the name of a runtime in front of a program, taken off. */
const afterMoment = (line: string): string => line.replace(/^(?:pre_process|after_filter|video|before_dl|post_process|after_move|after_video|playlist):/, '')

/** The options of `yt-dlp` whose value is run as it stands, and those that name a program behind a `name:`. */
const YT_DLP_OPTIONS = ['--exec', '--exec-before-download', '--netrc-cmd', '--ffmpeg-location']
const YT_DLP_NAMED = ['--downloader', '--external-downloader', '--js-runtimes']

function ytDlpSettings(words: readonly string[]): readonly string[] {
  const named = YT_DLP_NAMED.flatMap((option) => valuesOf(words, option, true)).map((value) => value.replace(/^[A-Za-z0-9_+,]+:(?=.)/, ''))
  return [...named, ...execPostprocessors(words), ...downloaderArguments(words), ...aliasedRuns(words)]
}

/** `--alias name "options"`: the options stand for themselves where the name is given. Where they take a value from the call (`{0}`), any later word may be it. */
function aliasedRuns(words: readonly string[]): readonly string[] {
  return words.flatMap((word, at) => {
    const [, long = '', joined] = /^(--[^=]+)(?:=(.*))?$/s.exec(word) ?? []
    if (long.length < '--ali'.length || !'--alias'.startsWith(long)) return []
    const behind = at + (joined === undefined ? 2 : 1)
    const within = [...(words[behind] ?? '').matchAll(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g)].map(([one]) => unquoted(one))
    const runs = [...YT_DLP_OPTIONS.flatMap((option) => valuesOf(within, option, true)), ...ytDlpSettings(within)]
    return runs.some((run) => /\{\d*\}/.test(run)) ? [...runs, ...words.slice(behind + 1).filter((later) => !later.startsWith('-'))] : runs
  })
}

/** The values that `rclone config create` and `update` give the settings which hold a program: `key value` or `key=value`. */
function configuredRuns(words: readonly string[]): readonly string[] {
  if (!words.includes('config') || !words.some((word) => word === 'create' || word === 'update')) return []
  return words.flatMap((word, at) => {
    const [, key = '', value] = /^(ssh|bearer_token_command)(?:=(.*))?$/s.exec(word) ?? []
    return key === '' ? [] : [value ?? words[at + 1] ?? '']
  })
}

/** The program of `command=` in a transform of names. */
const transformRuns = (value: string): readonly string[] => {
  const program = /(?:^|,)command=(.*)$/s.exec(value)?.[1]
  return program === undefined ? [] : [program]
}

/** A program that `rclone` runs stands also in the name of a remote (`:sftp,ssh=program:path`), and behind `command=` of a transform of names. */
const rcloneSettings = (words: readonly string[]): readonly string[] => [
  ...words.flatMap((word) => [...word.matchAll(/,(?:ssh|bearer_token_command)=("[^"]*"|'[^']*'|[^,:]*)/g)].map(([, value = '']) => unquoted(value))),
  ...valuesOf(words, '--name-transform').flatMap(transformRuns),
  ...configuredRuns(words),
]

/** The words of a value of `opt=` or `--json` of `rclone rc`: the text itself, or each name and value of the object that it writes. */
function remoteOptions(json: string): { readonly command: string; readonly words: readonly string[] } {
  try {
    const { command = '', arg = [], opt = {}, ...rest } = JSON.parse(json) as { command?: string; arg?: readonly string[]; opt?: Record<string, unknown> }
    const options = Object.entries({ ...opt, ...rest }).map(([name, value]) => `--${name}=${String(value)}`)
    return { command, words: [...[arg].flat().map(String), ...options] }
  } catch {
    return { command: '', words: [] }
  }
}

/** `rclone rc core/command` runs `rclone` with the command, the arguments and the options that its words give. */
function remoteCommandLines(words: readonly string[]): readonly string[] {
  if (!words.includes('rc') || !words.includes('core/command')) return []
  const named = (name: string): readonly string[] => words.flatMap((word) => (word.startsWith(`${name}=`) ? [word.slice(name.length + 1)] : []))
  const written = [...named('opt').map((value) => `{"opt":${value}}`), ...valuesOf(words, '--json')].map(remoteOptions)
  const commands = [...named('command'), ...written.map(({ command }) => command)].filter((command) => command !== '')
  const given = [...named('arg'), ...written.flatMap(({ words }) => words)]
  return [['rclone', ...commands.slice(0, 1), ...given].map(quoted).join(' ')]
}

/** `ftp` runs a name of a local file that starts with `|`. */
const piped = (words: readonly string[]): readonly string[] => words.flatMap((word) => /^\|(.+)$/s.exec(word)?.[1] ?? [])

const NOTHING: Runs = {}
const WGET: Runs = { options: ['--use-askpass'], variables: ['WGET_ASKPASS'], isCutShort: true, settings: askpassSettings }
const FTP: Runs = { settings: piped }
/** The settings `-o name=value` of `scp` and `sftp` that hold a command are those of `ssh`. */
const OPENSSH: Runs = { options: ['-S', '-D'], variables: ['SSH_SK_HELPER', 'SSH_PKCS11_HELPER'], settings: settingLines }

export const TOOL_RUNS: ReadonlyMap<string, Runs> = new Map([
  ['aria2c', { options: ['--on-download-complete', '--on-download-start', '--on-download-error', '--on-download-pause', '--on-download-stop', '--on-bt-download-complete'], isCutShort: true, settings: injectedHooks }],
  ['axel', NOTHING],
  ['curl', NOTHING],
  ['gh', { variables: ['GH_PATH'] }],
  ['http', NOTHING],
  ['https', NOTHING],
  ['xh', NOTHING],
  ['xhs', NOTHING],
  ['lwp-download', NOTHING],
  ['wget', WGET],
  ['wget2', WGET],
  ['yt-dlp', { options: YT_DLP_OPTIONS, isCutShort: true, settings: ytDlpSettings }],
  ['rclone', {
    options: ['--password-command', '--metadata-mapper', '--sftp-ssh', '--webdav-bearer-token-command', '--auth-proxy'],
    variables: ['RCLONE_PASSWORD_COMMAND', 'RCLONE_METADATA_MAPPER', 'RCLONE_SFTP_SSH', 'RCLONE_WEBDAV_BEARER_TOKEN_COMMAND', 'RCLONE_AUTH_PROXY'],
    settings: (words) => [...rcloneSettings(words), ...remoteCommandLines(words)],
  }],
  ['rsync', { options: ['-e', '--rsh', '--rsync-path'], variables: ['RSYNC_RSH', 'RSYNC_CONNECT_PROG', 'RSYNC_SHELL', 'RSYNC_PANIC_ACTION'] }],
  ['scp', OPENSSH],
  ['sftp', OPENSSH],
  ['ftp', FTP],
  ['tnftp', FTP],
  ['lftp', NOTHING],
  ['smbclient', NOTHING],
  ['tftp', NOTHING],
])

const VARIABLES: ReadonlySet<string> = new Set([...TOOL_RUNS.values()].flatMap((runs) => runs.variables ?? []))

/** The programs that run what they are told through the shell that `SHELL` names, and the commands that set it for the commands behind them. */
const THROUGH_THE_SHELL: ReadonlySet<string> = new Set(['ssh', 'scp', 'sftp', 'ftp', 'tnftp', 'lftp'])
const SETS_FOR_LATER: ReadonlySet<string> = new Set(['export', 'declare', 'typeset', 'readonly', ''])

/** Whether a line names one of those programs, in a string for another shell too. Without one, what `SHELL` is set to for later is not run by the line. */
export const usesTheShell = (source: string): boolean => new RegExp(`(?<![\\w.-])(?:${[...THROUGH_THE_SHELL].join('|')})(?![\\w.-])`).test(source)

/** The variables that set a program for one remote of `rclone`. */
const OF_A_REMOTE = /^RCLONE_CONFIG_\w+_(?:SSH|BEARER_TOKEN_COMMAND)$/

/** A shell that is installed on the machine, by its name, its path or the words that look it up: what `SHELL` is set to in ordinary lines. */
const OF_THE_MACHINE = /^(?:(?:\/(?:usr\/(?:local\/)?)?bin\/|\/opt\/homebrew\/bin\/)?(?:sh|bash|zsh|dash|ksh|fish|tcsh|csh)|\$\{?SHELL\}?|\$\((?:which|command -v) (?:sh|bash|zsh|dash|ksh|fish)\))$/

/** The values that the words of a command set in such variables, in front of a tool or for a later one. */
const assignedRuns = (tool: string, words: readonly string[], isShellUsed: boolean): readonly string[] => words.flatMap((word) => {
  const [, variable = '', value = ''] = /^([A-Za-z_]\w*)\+?=(.*)$/s.exec(word) ?? []
  const isShell = variable === 'SHELL' && (THROUGH_THE_SHELL.has(tool) || (isShellUsed && SETS_FOR_LATER.has(tool))) && !OF_THE_MACHINE.test(value)
  if (variable === 'RCLONE_NAME_TRANSFORM') return transformRuns(value)
  return isShell || VARIABLES.has(variable) || OF_A_REMOTE.test(variable) ? [value] : []
})

/** The lines that the words of a command give a tool to run. */
export function toolRunLines(name: string, arguments_: readonly string[], words: readonly string[], isShellUsed = false): readonly string[] {
  const runs = TOOL_RUNS.get(toolOf(name))
  const values = (runs?.options ?? []).flatMap((option) => valuesOf(arguments_, option, runs?.isCutShort === true))
  return [...values, ...(runs?.settings?.(arguments_) ?? []), ...assignedRuns(toolOf(name), words, isShellUsed)].map(afterMoment).filter((line) => line !== '')
}
