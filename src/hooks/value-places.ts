/** The words of a command that name files or folders: its operands, the values of options that take a file, its script or code, and the files that its input is read from. */

import { partsOfFind } from './find-tests.ts'
import type { SimpleCommand } from './shell-words.ts'
import { toolOf } from './tool-names.ts'

/** A word of a command, and the part of it that is the path. */
export type Place = { readonly word: string; readonly path: string; readonly isInput?: true; /** Code, which opens what it names by itself: a written part of it is no folder. */ readonly isCode?: true }

/**
 * A program whose operands are files or folders. `valued`: the options whose value, in the next word, is no file. `isFirstNoFile`: the first operand is no file (a pattern, a script, a mode),
 * unless an option gives it. `set`: an operand that is no file.
 */
type Taking = { readonly valued?: RegExp; readonly isFirstNoFile?: true; readonly set?: RegExp }

const PLAIN: Taking = {}
const SEARCH: Taking = { valued: /^-[A-Za-z]*[emABCdg]$/, isFirstNoFile: true }
const MODE: Taking = { isFirstNoFile: true }
const PART: Taking = { valued: /^(?:-[A-Za-z]*[nc]|--lines|--bytes)$/ }

const OPERANDS: ReadonlyMap<string, Taking> = new Map<string, Taking>([
  ...['cat', 'tac', 'more', 'file', 'comm', 'wc', 'md5sum', 'sha1sum', 'sha224sum', 'sha256sum', 'sha384sum', 'sha512sum', 'cp', 'mv', 'rm', 'rmdir', 'ln', 'tee', 'touch', 'tar', 'zip', 'ditto', 'source', '.'].map((name): [string, Taking] => [name, PLAIN]),
  ['head', PART], ['tail', PART],
  ['ls', { valued: /^-[A-Za-z]*[IwDT]$/ }], ['diff', { valued: /^(?:-[A-Za-z]*[IUCWF]|--label)$/ }], ['cmp', { valued: /^-[A-Za-z]*[ni]$/ }], ['less', { valued: /^-[A-Za-z]*[pxbhjyzt]$/ }],
  ['unzip', { valued: /^-P$/ }], ['scp', { valued: /^-[PolcJ]$/ }], ['rsync', { valued: /^(?:-[A-Za-z]*[ef]|--(?:exclude|include|filter|rsh|bwlimit|timeout|port|chmod|chown))$/ }],
  ['nl', { valued: /^-[wsvibhfn]$/ }], ['od', { valued: /^-[NjwAtS]$/ }], ['base64', { valued: /^(?:-[wb]|--wrap)$/ }], ['strings', { valued: /^-[nte]$/ }],
  ['sort', { valued: /^(?:-[A-Za-z]*[ktS]|--key|--field-separator|--buffer-size|--parallel)$/ }], ['uniq', { valued: /^-[A-Za-z]*[fsw]$/ }],
  ['cut', { valued: /^(?:-[A-Za-z]*[dfcb]|--fields|--delimiter|--characters|--bytes|--output-delimiter)$/ }], ['paste', { valued: /^-[A-Za-z]*d$/ }], ['shasum', { valued: /^-a$/ }],
  ['xxd', { valued: /^-[lsc]$/ }], ['hexdump', { valued: /^-[ns]$/ }], ['stat', { valued: /^(?:-f|-c|--format|--printf)$/ }], ['truncate', { valued: /^-s$/ }],
  ['chmod', MODE], ['chown', MODE], ['chgrp', MODE],
  ['grep', SEARCH], ['egrep', SEARCH], ['fgrep', SEARCH], ['rg', SEARCH], ['ag', SEARCH],
  ['sed', { valued: /^-[A-Za-z]*e$/, isFirstNoFile: true }], ['awk', { valued: /^-[Fve]$/, isFirstNoFile: true, set: /^[A-Za-z_]\w*=/ }],
])

/** Programs that run the file of their first operand, or the code of an option. */
const SHELL = /^(?:ba|z|da|k)?sh$/
const INTERPRETERS = /^(?:python[\d.]*|node|ruby|perl)$/
/** The options whose value, in the next word, is no script. */
const SHELL_VALUED = /^[-+][A-Za-z]*[oO]$/
const PYTHON_VALUED = /^-[A-Za-z]*[WX]$/

const whole = (word: string): Place => ({ word, path: word })
/** The options of `curl` that read a file behind `name=@` and `name=<` too, and `name@` for the last: the others read one only where `@` starts the value. */
const FORM = /^(?:(?:-[A-Za-z]*F|--form=)(?=.)|(?=--data-urlencode=)--data-urlencode=)/
const FORM_OPTION = /^(?:-[A-Za-z]*F|--form|--data-urlencode)$/
/** The options whose value is sent as it stands. */
const AS_IT_STANDS = /^(?:--data-raw|--form-string)$/
/** The path behind a mark of a value: `@file`, `<file`, `name=@file`, `file://file`. Null where the value names no file. */
const marked = (word: string, option: string): Place | null => {
  if (AS_IT_STANDS.test(option)) return null
  const stuck = FORM.exec(word)?.[0]
  const isForm = stuck !== undefined || FORM_OPTION.test(option)
  const value = word.slice(stuck?.length ?? 0)
  const found = (isForm ? /^(?:[^=@<]*=)?[@<](.*)$|^[^=@]*@(.*)$/s.exec(value)?.slice(1).find((one) => one !== undefined) : /^(?:-[A-Za-z]|--[\w-]+=)?@(.*)$/s.exec(value)?.[1]) ?? /^file:(?:\/\/(?:localhost)?)?(.*)$/is.exec(word)?.[1]
  return found === undefined ? null : { word, path: found }
}

function ofOperands(words: readonly string[], taking: Taking): readonly Place[] {
  // An option may give what the first operand gives otherwise (`grep -e`, `sed -f`).
  let isFirstTaken = taking.isFirstNoFile !== true || words.some((word) => /^-[A-Za-z]*[ef]/.test(word))
  return words.filter((word, at) => {
    if (word.startsWith('-') || taking.valued?.test(words[at - 1] ?? '') === true || taking.set?.test(word) === true) return false
    if (isFirstTaken) return true
    isFirstTaken = true
    return false
  }).map(whole)
}

function ofInterpreter(words: readonly string[], name: string): readonly Place[] {
  const isShell = SHELL.test(name)
  const code = words.findIndex((word) => /^-[A-Za-z]*[ce]$/.test(word))
  // Code that holds a value may open what the value names; the code of a shell is judged as its own line.
  if (code !== -1) return isShell ? [] : words.slice(code + 1, code + 2).map((word): Place => ({ word, path: word, isCode: true }))
  const valued = isShell ? SHELL_VALUED : name.startsWith('python') ? PYTHON_VALUED : null
  const script = words.find((word, at) => !word.startsWith('-') && !word.startsWith('+') && valued?.test(words[at - 1] ?? '') !== true)
  return script === undefined ? [] : [whole(script)]
}

function ofCurl(words: readonly string[]): readonly Place[] {
  return words.flatMap((word, at) => {
    if (/^(?:-[A-Za-z]*[TK]|--upload-file|--config)$/.test(words[at - 1] ?? '')) return [whole(word)]
    const found = marked(word, words[at - 1] ?? '')
    return found === null ? [] : [found]
  })
}

/** The files that `git` reads by the words of these subcommands. */
const ofGit = (words: readonly string[]): readonly Place[] => {
  const at = words.findIndex((word, index) => !word.startsWith('-') && words[index - 1] !== '-C' && words[index - 1] !== '-c')
  const sub = words[at] ?? ''
  const rest = words.slice(at + 1)
  return /^(?:add|rm|mv|hash-object)$/.test(sub) || (sub === 'diff' && rest.includes('--no-index')) ? ofOperands(rest, PLAIN) : []
}

function ofWords(words: readonly string[]): readonly Place[] {
  const name = toolOf(words[0] ?? '')
  const rest = words.slice(1)
  if (name === 'find') return partsOfFind(rest).roots.map(whole)
  if (name === 'curl') return ofCurl(rest)
  if (name === 'git') return ofGit(rest)
  if (SHELL.test(name) || INTERPRETERS.test(name)) return ofInterpreter(rest, name)
  const taking = OPERANDS.get(name)
  if (taking === undefined) return []
  // A file of patterns or of a script is read too.
  const scripts = /^(?:e?grep|fgrep|rg|sed|awk)$/.test(name) ? rest.filter((_word, at) => /^-[A-Za-z]*f$|^--file$/.test(rest[at - 1] ?? '')) : []
  return [...ofOperands(rest, taking), ...scripts.map(whole)]
}

/** A single `<` and the blanks behind it. */
const READ_FROM = /(?<![<>])<(?![<&(>])[ \t]*/g

/** Where the words behind each single `<` start: as written, and behind a quote. A word of the line is compared there and is no part of a pattern: it can be of any length. */
const readFrom = (source: string): readonly number[] =>
  [...source.matchAll(READ_FROM)].flatMap(({ 0: mark, index }) => (/["']/.test(source.charAt(index + mark.length)) ? [index + mark.length, index + mark.length + 1] : [index + mark.length]))

/** The files that the input of a command is read from. A here-string stands in the same list, and is a text: only a word behind a single `<` is a file. */
export const redirectedFrom = (command: SimpleCommand, source: string): readonly Place[] => {
  const inputs = command.inputs ?? []
  const starts = inputs.length === 0 ? [] : readFrom(source)
  return inputs.filter((word) => starts.some((at) => source.startsWith(word, at))).map((word) => ({ word, path: word, isInput: true }))
}

export const placesOf = (command: SimpleCommand, words: readonly string[], source: string): readonly Place[] => [...ofWords(words), ...redirectedFrom(command, source)]
