import { settingLines } from './option-programs.ts'
import { toolOf } from './tool-names.ts'
import { toolRunLines, valuesOf } from './tool-runs.ts'
import { transferLines } from './transfer-lines.ts'
import { NAMES_SETTINGS, OWN_SETTINGS, settingsFilesOf } from './wget-settings.ts'

/**
 * The files from which a tool takes what it runs: its settings, and the lists of its own commands. Which files the words name, which it reads without being told,
 * and which lines of shell a text of such a file holds. The names of the settings are those that each tool documents.
 * The files of `aria2c` and `yt-dlp` hold options, so `download-settings.ts` reads them and `tool-runs.ts` judges the options.
 */

type RunFiles = {
  readonly files: (words: readonly string[], inputs: readonly string[], all: readonly string[]) => readonly string[]
  readonly own: readonly string[]
  readonly lines: (text: string) => readonly string[]
}

/** The values of the options, joined to them or behind them, also behind switches in one word (`-vF file`). A long one may be cut short where `isCutShort`. */
const valuesAt = (words: readonly string[], options: readonly string[], isCutShort = false): readonly string[] => options.flatMap((option) => valuesOf(words, option, isCutShort)).filter((value) => value !== '')

/** A file that is redirected into the program: a word of its own, not the text of a here-string. */
const redirected = (inputs: readonly string[]): readonly string[] => inputs.filter((input) => input !== '()' && !/\s/.test(input))

const unquoted = (text: string): string => text.trim().replace(/^"(.*)"$|^'(.*)'$/s, (_, double?: string, single?: string) => double ?? single ?? '')

/** The values that the lines of a text give to the names that a pattern finds. */
const valuesSet = (text: string, pattern: RegExp): readonly string[] => [...text.matchAll(pattern)].map(([, value = '']) => unquoted(value)).filter((value) => value !== '')

const SSH_FILES: RunFiles = {
  files: (words) => valuesAt(words, ['-F']),
  own: ['config', 'ssh_config'],
  lines: (text) => [
    ...text.split('\n').flatMap((line) => settingLines(['-o', line.trim()])),
    ...valuesSet(text, /^[^\S\n]*match\b[^\n]*\bexec[^\S\n=]*[= ][^\S\n]*("[^"\n]*"|\S+)/gim),
  ],
}

const RCLONE_FILES: RunFiles = {
  files: (words, _inputs, all) => [...valuesAt(words, ['--config']), ...all.flatMap((word) => (word.startsWith('RCLONE_CONFIG=') ? [word.slice('RCLONE_CONFIG='.length)] : []))],
  own: ['rclone.conf'],
  lines: (text) => valuesSet(text, /^[^\S\n]*(?:ssh|bearer_token_command|password_command|metadata_mapper)[^\S\n]*=(.*)$/gm),
}

const WGET_FILES: RunFiles = {
  files: (words, _inputs, all) => [...settingsFilesOf(words), ...all.flatMap((word) => NAMES_SETTINGS.exec(word)?.[1] ?? [])],
  own: OWN_SETTINGS,
  // The name of a setting is read without its case, `-` and `_`.
  lines: (text) => valuesSet(text, /^[^\S\n]*u[-_]*s[-_]*e[-_]*a[-_]*s[-_]*k[-_]*p[-_]*a[-_]*s[-_]*s[^\S\n]*=(.*)$/gim),
}

/** `rsync` takes programs from the settings of its daemon, and options and programs from `~/.popt`. */
const RSYNC_FILES: RunFiles = {
  files: (words) => valuesAt(words, ['--config']),
  own: ['rsyncd.conf', '.popt'],
  lines: (text) => [
    ...valuesSet(text, /^[^\S\n]*(?:(?:early|pre-xfer|post-xfer)[^\S\n]+exec|name[^\S\n]+converter)[^\S\n]*=(.*)$/gim),
    ...text.split('\n').flatMap((line) => {
      const [, kind = '', rest = ''] = /^\s*rsync\s+(alias|exec)\s+\S+\s+(.*)$/.exec(line) ?? []
      return kind === '' ? [] : [kind === 'alias' ? `rsync ${rest}` : rest]
    }),
  ],
}

/** The programs that take their own commands from a file: a list of commands, a file of settings of them, or the macros of `.netrc`. */
const listsOf = (program: string, files: RunFiles['files'], own: readonly string[]): RunFiles => ({ files, own, lines: (text) => transferLines(program, [text]) })

/** `source file` in the commands of `lftp`. */
const sourced = (words: readonly string[]): readonly string[] => words.flatMap((word) => [...word.matchAll(/(?:^|[;&|])\s*source\s+(?!-e\b)([^\s;&|]+)/g)].map(([, file = '']) => unquoted(file)))

const RUN_FILES: ReadonlyMap<string, RunFiles> = new Map([
  ['ssh', SSH_FILES],
  ['scp', SSH_FILES],
  ['sftp', {
    files: (words, inputs, all) => [...SSH_FILES.files(words, inputs, all), ...valuesAt(words, ['-b']), ...redirected(inputs)],
    own: SSH_FILES.own,
    lines: (text) => [...SSH_FILES.lines(text), ...transferLines('sftp', [text])],
  }],
  ['ftp', listsOf('ftp', (words, inputs) => [...valuesAt(words, ['-N']), ...redirected(inputs)], ['.netrc'])],
  ['tnftp', listsOf('tnftp', (words, inputs) => [...valuesAt(words, ['-N']), ...redirected(inputs)], ['.netrc'])],
  ['lftp', listsOf('lftp', (words, inputs) => [...valuesAt(words, ['-f', '--rcfile'], true), ...sourced(words), ...redirected(inputs)], ['.lftprc', 'lftprc', 'rc'])],
  ['smbclient', listsOf('smbclient', (_words, inputs) => redirected(inputs), [])],
  ['rclone', RCLONE_FILES],
  ['wget', WGET_FILES],
  ['wget2', WGET_FILES],
  ['rsync', RSYNC_FILES],
])

export const hasRunFiles = (word: string): boolean => RUN_FILES.has(toolOf(word))

/** The files that a command names for its tool, those that the tool reads without being told, and how a text of one of them is read. */
export function runFilesOf(words: readonly string[], inputs: readonly string[], all: readonly string[]): { readonly files: readonly string[]; readonly own: readonly string[]; readonly lines: (text: string) => readonly string[] } | null {
  const reader = RUN_FILES.get(toolOf(words[0] ?? ''))
  return reader === undefined ? null : { files: reader.files(words.slice(1), inputs, all), own: reader.own, lines: reader.lines }
}

/** The lines that options from a file of settings give a tool to run, as the same options in the line do. */
export const linesOfOptions = (words: readonly string[], options: readonly string[]): readonly string[] => toolRunLines(words[0] ?? '', options, [])
