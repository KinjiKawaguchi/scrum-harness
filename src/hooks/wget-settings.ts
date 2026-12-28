/*
 * The options of `wget` and `wget2`: as words of the line, and as the settings that both read from a file or from `--execute` (`init.c`; `options.c` of wget2). A setting becomes the option of the
 * command line that sets the same thing, so the rules for a word judge it, and what the program names its outputs by is read in one way (wget-outputs.ts).
 */

/** The options with a value that name a file or a folder. */
const PLACES = [
  // Read.
  'post-file', 'body-file', 'input-file', 'input-metalink', 'load-cookies', 'ca-certificate', 'ca-directory', 'certificate', 'private-key', 'crl-file', 'egd-file', 'random-file', 'config', 'netrc-file',
  'dns-cache-preload', 'hsts-preload-file', 'gnupg-homedir', 'plugin-dirs', 'local-plugin',
  // Written.
  'output-document', 'output-file', 'append-output', 'directory-prefix', 'save-cookies', 'rejected-log', 'warc-file', 'warc-tempdir', 'warc-dedup', 'hsts-file', 'hpkp-file', 'ocsp-file', 'tls-session-file',
]
/** The options that say how the outputs are named, or whether there are any: with a value, and without one. */
const NAMING_BY_VALUE = ['base', 'cut-dirs', 'default-page', 'execute']
const NAMING = [
  'recursive', 'mirror', 'page-requisites', 'force-directories', 'directories', 'host-directories', 'protocol-directories', 'span-hosts', 'content-disposition', 'trust-server-names', 'metalink-over-http', 'spider',
]
const KNOWN = [...PLACES, ...NAMING_BY_VALUE, ...NAMING]
/** The other options that take the next word as their value. */
const OTHERS_WITH_VALUE = [
  'accept', 'accept-regex', 'bind-address', 'bind-dns-address', 'body-data', 'certificate-type', 'ciphers', 'compression', 'connect-timeout', 'dns-servers', 'dns-timeout', 'domains', 'dot-style',
  'exclude-directories', 'exclude-domains', 'follow-tags', 'ftp-password', 'ftp-user', 'header', 'http-passwd', 'http-password', 'http-user', 'ignore-tags', 'include-directories', 'level', 'limit-rate',
  'local-encoding', 'max-redirect', 'metalink-index', 'method', 'password', 'pinnedpubkey', 'post-data', 'prefer-family', 'preferred-location', 'private-key-type', 'progress', 'proxy-passwd', 'proxy-password',
  'proxy-user', 'quota', 'read-timeout', 'referer', 'regex-type', 'reject', 'reject-regex', 'remote-encoding', 'report-speed', 'restrict-file-names', 'retry-on-http-error', 'secure-protocol', 'start-pos', 'timeout',
  'tries', 'use-askpass', 'user', 'user-agent', 'wait', 'waitretry', 'warc-header', 'warc-max-size',
]
/** The switches whose whole name is the beginning of another option's: written so, it is the switch, and takes no value. */
const WHOLE_SWITCHES = ['dns-cache', 'hpkp', 'hsts', 'hsts-preload', 'netrc', 'ocsp', 'proxy']
/** What stands for a file that `wget` names itself where it is handed on as an option: `wget` has none of this name, so it is not taken for its `--output-document`. */
export const OUTPUT_NAMED = 'output-named'
const WITH_VALUE: ReadonlySet<string> = new Set([...PLACES, ...NAMING_BY_VALUE, ...OTHERS_WITH_VALUE, OUTPUT_NAMED])

/** The letters that take a value, and those of the options that say how the outputs are named. */
const LETTERS_WITH_VALUE = 'aABDeiIlnoOPQRtTUwXY'
const LONG_OF_LETTER: Readonly<Record<string, string>> = {
  B: 'base', e: 'execute', H: 'span-hosts', i: 'input-file', m: 'mirror', O: 'output-document', p: 'page-requisites', P: 'directory-prefix', r: 'recursive', x: 'force-directories',
}
/** What `-n` takes: the letter of an option that is turned off. */
const TURNED_OFF: Readonly<Record<string, string>> = { d: 'directories', H: 'host-directories' }

/** An option: its long name, whether it is turned off, and its value. */
export type Given = { readonly name: string; readonly isOff: boolean; readonly value: string }
const on = (name: string, value = ''): Given => ({ name, isOff: false, value })

/** The option that a long name stands for, whole or cut short as `wget` takes it. Where it may be another one as well, `wget` stops. */
const longName = (written: string): string => (KNOWN.includes(written) || WITH_VALUE.has(written) || WHOLE_SWITCHES.includes(written) || written === '' ? written : [...KNOWN, ...OTHERS_WITH_VALUE].find((one) => one.startsWith(written)) ?? written)

/** The options of a group of letters, and whether the last one takes the next word. */
function ofLetters(word: string, next: string): { readonly given: readonly Given[]; readonly isNextTaken: boolean } {
  const letters = word.slice(1)
  const at = [...letters].findIndex((letter) => LETTERS_WITH_VALUE.includes(letter))
  const plain = [...(at === -1 ? letters : letters.slice(0, at))].map((letter) => on(LONG_OF_LETTER[letter] ?? letter))
  if (at === -1) return { given: plain, isNextTaken: false }
  const letter = letters[at] as string
  const isNextTaken = at === letters.length - 1
  const value = isNextTaken ? next : letters.slice(at + 1)
  const last = letter === 'n' ? [...value].map((one) => ({ name: TURNED_OFF[one] ?? one, isOff: true, value: '' })) : [on(LONG_OF_LETTER[letter] ?? letter, value)]
  return { given: [...plain, ...last], isNextTaken }
}

/** The options and the addresses of the words behind the program. An address never starts with a dash, so what stands behind `--` is read like the rest: the words of the settings may stand there. */
export function readWords(words: readonly string[]): { readonly given: readonly Given[]; readonly addresses: readonly string[] } {
  const given: Given[] = []
  const addresses: string[] = []
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at] as string
    const next = words[at + 1] ?? ''
    if (!word.startsWith('-')) {
      addresses.push(word)
    } else if (word.startsWith('--')) {
      const [, off, written = '', isSet, joined = ''] = /^--(no-)?([^=]*)(=?)(.*)$/s.exec(word) ?? []
      const name = longName(written)
      const isNextTaken = off === undefined && isSet === '' && WITH_VALUE.has(name)
      given.push({ name, isOff: off !== undefined || (!WITH_VALUE.has(name) && isSet !== '' && isTurnedOff(joined)), value: isNextTaken ? next : joined })
      if (isNextTaken) at += 1
    } else {
      const read = ofLetters(word, next)
      given.push(...read.given)
      if (read.isNextTaken) at += 1
    }
  }
  return { given, addresses }
}

/** Whether the value of a switch turns it off: `wget2` takes `n` and an empty one too. */
const isTurnedOff = (value: string): boolean => /^(?:off|no?|0)?$/i.test(value)

/** The names of settings that are not the ones of their option without its dashes. */
const OTHER_NAMES: readonly (readonly [string, string])[] = [['logfile', 'output-file'], ['dirprefix', 'directory-prefix'], ['input', 'input-file'], ['dirstruct', 'directories'], ['addhostdir', 'host-directories'], ['include', 'config'], ['warccdxdedup', 'warc-dedup']]
const OF_SETTING: ReadonlyMap<string, string> = new Map([...KNOWN.map((name) => [name.replaceAll('-', ''), name] as const), ...OTHER_NAMES])

/** A line of the settings: its name, in which case, `-` and `_` do not count, and its value up to the end of the line. `wget2` takes a name without a `=` as well, dashes in front of it, and quotes around the value. */
const LINE = /^[^\S\n]*(?:--)?([A-Za-z0-9_-]+)(?:[^\S\n]*=|[^\S\n]|$)(.*)$/gm

function linesOf(text: string): readonly string[] {
  return [...text.matchAll(LINE)].flatMap(([, written = '', behind = '']) => {
    const value = behind.trim()
    const plain = written.replace(/[-_]/g, '').toLowerCase()
    const name = OF_SETTING.get(plain) ?? OF_SETTING.get(plain.replace(/^no/, ''))
    if (name === undefined) return []
    if (!WITH_VALUE.has(name)) return [(value !== '' && isTurnedOff(value)) || !OF_SETTING.has(plain) ? `--no-${name}` : `--${name}`]
    const quoted = /^(["'])((?:\\.|(?!\1).)*)/s.exec(value)?.[2]?.replace(/\\(.)/gs, '$1')
    return [value, ...(quoted === undefined ? [] : [quoted])].filter((one) => one !== '' || name === 'directory-prefix').flatMap((one) => [`--${name}`, one])
  })
}

/** The values that the lines of a text give a setting, which is named here without `-` and `_`; with the quotes around a value and without them. */
export const valuesOfSetting = (text: string, plainName: string): readonly string[] => [...text.matchAll(LINE)].flatMap(([, written = '', behind = '']) => {
  const value = behind.trim()
  if (written.replace(/[-_]/g, '').toLowerCase() !== plainName) return []
  const bare = /^(["'])(.*)\1$/s.exec(value)?.[2]
  return bare === undefined ? [value] : [value, bare]
})

/** The settings of a text as words of the command: as it is written, with the letters that `printf` and `echo -e` take for the end of a line, and with the lines joined that a backslash joins. */
export function settingsAsWords(text: string): readonly string[] {
  const texts = [text, text.replace(/\\n/g, '\n')]
  return [...new Set([...texts, ...texts.map((one) => one.replace(/\\\n/g, ''))])].flatMap(linesOf)
}

const valuesOf = (words: readonly string[], option: string): readonly string[] => readWords(words).given.flatMap(({ name, value }) => (name === option && value !== '' ? [value] : []))

/** The options that take the outputs of the others away: none is kept, or all go into one file. */
const TAKES_AWAY = new Set(['spider', 'output-document'])
/**
 * The settings without those that take outputs away, and with the folder the line is in beside the ones that they name: what is written where one of these is in a text that the program does not
 * read. The folder that the words behind the program name counts before any setting.
 */
export const withOutputsKept = (settings: readonly string[], words: readonly string[]): readonly string[] => [
  ...readWords(settings).given.flatMap(({ name, isOff, value }) => (TAKES_AWAY.has(name) ? [] : isOff ? [`--no-${name}`] : [`--${name}`, ...(WITH_VALUE.has(name) ? [value] : [])])),
  ...(readWords(words).given.some(({ name }) => name === 'directory-prefix') ? [] : ['--directory-prefix', '.']),
]
/** The words that leave the names open, as the line does not show which of its settings count: a switch given both ways. */
export const OPEN_NAMES: readonly string[] = ['--directories', '--no-directories']

/** The settings that the words give by themselves (`--execute`). */
export const executedIn = (words: readonly string[]): readonly string[] => valuesOf(words, 'execute')

/** The files of settings that the words behind the program name. */
export const settingsFilesOf = (words: readonly string[]): readonly string[] => valuesOf(words, 'config')

/** The files of settings that `wget` and `wget2` read without being told, by their names, and the variables that name another one. */
export const OWN_SETTINGS: readonly string[] = ['.wgetrc', 'wgetrc', '.wget2rc', 'wget2rc']
export const NAMES_SETTINGS = /^(?:SYSTEM_)?WGET2?RC=(.+)$/s
