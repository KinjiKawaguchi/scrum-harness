import { join } from 'node:path'
import { configsOf, settingsOf } from './curl-settings.ts'
import { YT_DLP } from './download-settings.ts'
import { optionsBySettings } from './given-by-input.ts'
import type { SimpleCommand } from './shell-words.ts'
import { settingsFilesOf, valuesOfSetting } from './wget-settings.ts'

/** Where each download tool reads its files of settings, by the documentation of each: the files that the words or the environment name, those that it reads without being told, and those that a file of settings names. */

/** A file that a tool may read. Null: the line names one whose place it does not show. */
export type Named = string | null
/** The values that a variable may have where the command runs: null among them where the line does not show one. */
export type Env = (name: string) => readonly Named[]

export type DiskReader = {
  /** `account` is the home folder that the account has, which is not that of `HOME`; null where the system names none. */
  readonly files: (words: readonly string[], env: Env, account: string | null) => readonly Named[]
  /** The options that the texts of the files give. */
  readonly options: (words: readonly string[], texts: readonly string[], commands: readonly SimpleCommand[]) => readonly (readonly string[])[]
  /** The files that a text of settings names to be read along. */
  readonly included?: (text: string) => readonly string[]
  /** What is added where a file is there and cannot be read: the other side may then give the name of the output. */
  readonly unread?: readonly string[]
}

/** A file below a folder that a variable names, for each value that it may have. */
const below = (env: Env, name: string, ...parts: readonly string[]): readonly Named[] => env(name).flatMap((folder) => (folder === null ? [null] : folder === '' ? [] : [join(folder, ...parts)]))

/** The files in the home folder of the command. */
const atHome = (env: Env, ...paths: readonly string[]): readonly Named[] => paths.flatMap((path) => below(env, 'HOME', path))

/** A file that a variable names. */
const named = (env: Env, variable: string): readonly Named[] => env(variable).filter((file) => file !== '')

/**
 * The values of a long option, which may be cut short down to `least`, and of its letter, which may stand behind others in one word. More words may count than the tool takes for the option:
 * each only adds a place that is looked in.
 */
const valuesGiven = (words: readonly string[], long: string, least: string, letter?: string): readonly string[] => words.flatMap((word, at) => {
  const equals = word.indexOf('=')
  const name = equals === -1 ? word : word.slice(0, equals)
  if (name.startsWith(least) && long.startsWith(name)) return [equals === -1 ? (words[at + 1] ?? '') : word.slice(equals + 1)]
  const stuck = letter === undefined ? undefined : new RegExp(`^-[A-Za-z0-9]*?${letter}(.*)$`, 's').exec(word)?.[1]
  return stuck === undefined ? [] : [stuck === '' ? (words[at + 1] ?? '') : stuck]
})

/** The options that a JSON file of settings of HTTPie and `xh` adds to each call. */
function defaultOptions(text: string): readonly string[] {
  try {
    const { default_options: options } = JSON.parse(text) as { readonly default_options?: unknown }
    return Array.isArray(options) ? options.filter((option): option is string => typeof option === 'string') : []
  } catch {
    return []
  }
}

const jsonReader = (folder: string, variable: string, ...further: readonly string[]): DiskReader => ({
  files: (_words, env) => [...below(env, variable, 'config.json'), ...below(env, 'XDG_CONFIG_HOME', folder, 'config.json'), ...atHome(env, `.config/${folder}/config.json`, ...further)],
  options: (_words, texts) => [texts.flatMap(defaultOptions)],
})

const curl: DiskReader = {
  // `-q` as the first word keeps `curl` from its own file. A file that `-K` names is read either way. `curl` also looks in the home folder of the account, whatever `HOME` is.
  files: (words, env, account) => [
    ...configsOf(words),
    ...(words[0] === '-q' || words[0] === '--disable' ? [] : [
      ...below(env, 'CURL_HOME', '.curlrc'), ...below(env, 'XDG_CONFIG_HOME', 'curlrc'), ...atHome(env, '.curlrc', '.config/curlrc'),
      ...(account === null ? [] : [join(account, '.curlrc'), join(account, '.config/curlrc')]),
    ]),
  ],
  options: (words, texts, commands) => optionsBySettings('curl', words, texts, commands),
  included: (text) => settingsOf(text).flatMap(({ name, value }) => (name === 'config' ? [value] : [])),
  unread: ['--remote-name', '--remote-header-name'],
}

/** `wget` and `wget2` are one tool to the guard, so the files of both are read for either. */
const wget: DiskReader = {
  files: (words, env) => [
    // `wget2` takes several files with commas between them; to `wget` the comma is a part of the name.
    ...settingsFilesOf(words).flatMap((file) => (file.includes(',') ? [file, ...file.split(',')] : [file])),
    ...(words.includes('--no-config') ? [] : [
      ...['WGETRC', 'WGET2RC', 'SYSTEM_WGETRC', 'SYSTEM_WGET2RC'].flatMap((variable) => named(env, variable)),
      ...below(env, 'XDG_CONFIG_HOME', 'wget', 'wget2rc'),
      ...atHome(env, '.wgetrc', '.wget2rc', '.config/wget/wget2rc'),
      '/etc/wgetrc', '/usr/local/etc/wgetrc', '/opt/homebrew/etc/wgetrc', '/etc/wget2rc',
    ]),
  ],
  // A file also names the program that `wget` asks for a password with.
  options: (words, texts, commands) => [...optionsBySettings('wget', words, texts, commands), ...texts.flatMap((text) => valuesOfSetting(text, 'useaskpass')).map((program) => [`--use-askpass=${program}`])],
  included: (text) => [...text.matchAll(/^[^\S\n]*include(?:[^\S\n]*=[^\S\n]*|[^\S\n]+)(?:"([^"\n]+)"|'([^'\n]+)'|([^\s"']+))/gim)].map(([, double, single, bare]) => double ?? single ?? bare ?? ''),
  unread: ['--content-disposition'],
}

const aria2c: DiskReader = {
  files: (words, env) => [...valuesGiven(words, '--conf-path', '--conf'), ...(words.some((word) => word === '--no-conf' || word === '--no-conf=true') ? [] : [...below(env, 'XDG_CONFIG_HOME', 'aria2', 'aria2.conf'), ...atHome(env, '.aria2/aria2.conf', '.config/aria2/aria2.conf')])],
  options: (words, texts, commands) => optionsBySettings('aria2c', words, texts, commands),
}

/** A place that `--config-locations` names is a file, or a folder that holds one. */
const configPlaces = (words: readonly string[]): readonly string[] => valuesGiven(words, '--config-locations', '--conf').flatMap((place) => [place, join(place, 'yt-dlp.conf')])

const ytDlp: DiskReader = {
  files: (words, env) => [
    ...configPlaces(words),
    ...(words.includes('--ignore-config') ? [] : [
      'yt-dlp.conf',
      // The folder that the outputs go to has a file of its own.
      ...valuesGiven(words, '--paths', '--pa', 'P').map((folder) => join(folder.replace(/^home:/, ''), 'yt-dlp.conf')),
      ...below(env, 'XDG_CONFIG_HOME', 'yt-dlp.conf'), ...below(env, 'XDG_CONFIG_HOME', 'yt-dlp', 'config'), ...below(env, 'XDG_CONFIG_HOME', 'yt-dlp', 'config.txt'),
      ...atHome(env, '.config/yt-dlp.conf', '.config/yt-dlp/config', '.config/yt-dlp/config.txt', 'yt-dlp.conf', 'yt-dlp.conf.txt', '.yt-dlp/config', '.yt-dlp/config.txt'),
      '/etc/yt-dlp.conf', '/etc/yt-dlp/config', '/etc/yt-dlp/config.txt',
    ]),
  ],
  options: (words, texts, commands) => optionsBySettings('yt-dlp', words, texts, commands),
  included: (text) => configPlaces(YT_DLP.options([], [text]).flat()),
}

/** `axel` names its output by `default_filename` where the line does not. */
const axel: DiskReader = {
  files: (_words, env) => [...atHome(env, '.axelrc'), '/etc/axelrc', '/usr/local/etc/axelrc'],
  options: (words, texts) => (words.some((word) => /^(?:-o|--output)/.test(word)) ? [] : [texts.flatMap((text) => [...text.matchAll(/^[^\S\n]*default_filename[^\S\n]*=[^\S\n]*(.*)$/gm)].flatMap(([, name = '']) => (name.trim() === '' ? [] : [`--output=${name.trim()}`])))]),
}

const httpie = jsonReader('httpie', 'HTTPIE_CONFIG_DIR', '.httpie/config.json')
const xh = jsonReader('xh', 'XH_CONFIG_DIR')

export const READERS: ReadonlyMap<string, DiskReader> = new Map([
  ['curl', curl],
  ['wget', wget],
  ['aria2c', aria2c],
  ['yt-dlp', ytDlp],
  ['axel', axel],
  ['http', httpie],
  ['https', httpie],
  ['xh', xh],
  ['xhs', xh],
])
