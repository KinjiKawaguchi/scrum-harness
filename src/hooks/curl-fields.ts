import { asValue, expanded, NOTHING_SHOWN, TooMany, variablesOf, type Option, type ShownText } from './curl-variables.ts'
import { checkTime } from './judging-time.ts'

/*
 * The files that `curl` reads for a field of a form, whose marks its own parser reads (`tool_formparse.c`): `name=@file,file` and `name=<file`, a name in quotes, and `;headers=@file` or
 * `;headers=<file` behind a field of any kind. A field is given by an option of the line, or by a line of the settings that `curl` reads (`-K`, `tool_parsecfg.c`), and it may be put together
 * with variables of `curl` itself (`var.c`). Where its versions read a sign differently, both readings are taken.
 */

/** The options that give a field or a variable: `-F`, alone, behind other letters or with its value stuck to it, `--form` and `--variable`, with their values expanded or not. */
const OPTION = /^(?:--(expand-)?(form|variable)$|-[^-F]*F(.*)$)/s
/** A line of the settings that does: the option, without dashes, with them or short, and the value, in quotes or up to a space. Any number of spaces and signs stands between them. */
const SETTING = /^[^\S\n]*(?:((?:expand-)?(?:form|variable))(?:[^\S\n]|[=:])+|(--(?:expand-)?(?:form|variable))[^\S\n]+|-[^-F\s]*F[^\S\n]*)(?:"((?:\\.|[^"\\\n])*)"?|(\S+))/gm
/** A name in quotes, in which a backslash takes a quote or a backslash as it is. */
const QUOTED = /"((?:\\[\\"]|\\(?![\\"])|[^"\\])*)"/y
/** What a backslash and a letter stand for in the quotes of the settings; another letter stands for itself. */
const ESCAPES: Readonly<Record<string, string>> = { t: '\t', n: '\n', r: '\r', v: '\v' }
/** The type of a content as curl 8.7 takes it: up to the first `/`, a `;`, a `,` and a quote are part of it. Newer ones end it at any of those, which the reading to the next `;` takes in. */
const TYPE = /[^/ ]{1,127}\/[^;, \n]{1,127}/y

/** A part of a value: the word that is read, and where the sign that ends it stands. */
type Word = { readonly word: string; readonly end: number }
type Part = { readonly word: string; readonly headers: readonly string[]; readonly end: number }

const behindSpaces = (value: string, from: number): number => {
  const space = /\s*/y
  space.lastIndex = from
  space.exec(value)
  return space.lastIndex
}

const endOf = (value: string, from: number, ends: string): number => {
  let at = from
  while (at < value.length && !ends.includes(value[at] as string)) at += 1
  return at
}

/** A word as far as one of `ends`: in quotes where it starts with a quote that is closed, and then what stands behind the quotes is skipped. */
function wordAt(value: string, from: number, ends: string): Word {
  QUOTED.lastIndex = from
  const quoted = QUOTED.exec(value)
  if (quoted !== null) return { word: (quoted[1] as string).replace(/\\([\\"])/g, '$1'), end: endOf(value, QUOTED.lastIndex, ends) }
  const end = endOf(value, from, ends)
  return { word: value.slice(from, end).trimEnd(), end }
}

/** Where the part of a type ends that starts at `from`: behind the type itself, where it is taken as curl 8.7 takes it. */
function typeEnd(value: string, from: number, ends: string, isToSlash: boolean): number {
  TYPE.lastIndex = from
  return endOf(value, isToSlash && TYPE.exec(value) !== null ? TYPE.lastIndex : from, ends)
}

/** The word of a value that starts at `from`, and what the parts behind `;` give: of those, only `headers=` with `@` or `<` names a file. */
function partAt(value: string, from: number, ends: string, isToSlash: boolean): Part {
  const first = wordAt(value, behindSpaces(value, from), ends)
  const headers: string[] = []
  let at = first.end
  let isType = false
  while (value[at] === ';') {
    checkTime()
    at = behindSpaces(value, at + 1)
    const key = /^(?:headers|filename|encoder|type)=/i.exec(value.slice(at, at + 9))?.[0].toLowerCase()
    if (key === 'headers=' && /^[@<]/.test(value[at + key.length] ?? '')) {
      const file = wordAt(value, behindSpaces(value, at + key.length + 1), ends)
      headers.push(file.word)
      at = file.end
      isType = false
    } else if (key === 'type=' && !isType) {
      at = typeEnd(value, behindSpaces(value, at + key.length), ends, isToSlash)
      isType = true
    } else if (isType && (key === undefined || key === 'type=')) {
      // What stands in the type of a content is taken as it is, quotes too.
      at = endOf(value, at, ends)
    } else {
      at = wordAt(value, key === undefined ? at : behindSpaces(value, at + key.length), ends).end
      isType = false
    }
  }
  return { word: first.word, headers, end: at }
}

/** The files that are read for one field, `name=value`, in one of the readings of a type. */
function readField(field: string, isToSlash: boolean): readonly string[] {
  const equals = field.indexOf('=')
  if (equals === -1) return []
  const value = field.slice(equals + 1)
  if (value.startsWith('@')) {
    const files: string[] = []
    for (let from = 1; ; ) {
      checkTime()
      const part = partAt(value, from, ',;', isToSlash)
      files.push(part.word, ...part.headers)
      if (part.end >= value.length) return files
      from = part.end + 1
    }
  }
  const isFile = value.startsWith('<')
  const part = partAt(value, isFile ? 1 : 0, ';', isToSlash)
  return isFile ? [part.word, ...part.headers] : part.headers
}

const filesOfField = (field: string): readonly string[] => [...readField(field, true), ...(/;\s*type=/i.test(field) ? readField(field, false) : [])]

export const optionsOfWords = (words: readonly string[]): readonly Option[] =>
  words.flatMap((word, index) => {
    const found = OPTION.exec(word)
    if (found === null) return []
    const [, expand, name, stuck] = found
    return [{ isVariable: name === 'variable', isExpanded: expand !== undefined, value: stuck === undefined || stuck === '' ? (words[index + 1] ?? '') : stuck }]
  })

const settingsAsWritten = (text: string): readonly Option[] =>
  [...text.matchAll(SETTING)].map((found) => {
    const [, bare, dashed, quoted, plain] = found
    const name = bare ?? dashed ?? ''
    const value = quoted?.replace(/\\(.)/g, (_escape, letter: string) => ESCAPES[letter] ?? letter) ?? (plain as string)
    return { isVariable: name.endsWith('variable'), isExpanded: name.includes('expand-'), value }
  })

/** The options in the lines of a text of settings, as it is written, and with the letters that `printf` and `echo -e` take for the end of a line. */
const optionsOfSettings = (text: string): readonly Option[] => [...settingsAsWritten(text), ...(text.includes('\\n') ? settingsAsWritten(text.replace(/\\n/g, '\n')) : [])]

/**
 * The files that `curl` is made to read for a form: by the words that are its own options, and by the texts that may be its settings. Null where a value has more texts than are read.
 */
export function formFiles(words: readonly string[], settings: readonly string[], shown: ShownText = NOTHING_SHOWN): readonly string[] | null {
  const options = [...optionsOfWords(words), ...settings.flatMap(optionsOfSettings)]
  try {
    const variables = variablesOf(options, shown)
    const fields = options.filter((option) => !option.isVariable).flatMap(({ isExpanded, value }) => (isExpanded ? expanded(value, variables) : [value]))
    return [...new Set(fields.flatMap(filesOfField))].filter((file) => file !== '' && file !== '-').map(asValue)
  } catch (error) {
    if (error instanceof TooMany) return null
    throw error
  }
}
