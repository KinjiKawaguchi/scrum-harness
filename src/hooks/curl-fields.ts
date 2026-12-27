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
/** A variable put into a value, with the functions that are applied to it; behind a backslash the letters stay. */
const USE = /(\\?)\{\{([A-Za-z0-9_]+)((?::(?:trim|json|url|b64|64dec))*)\}\}/g
const FUNCTIONS: Readonly<Record<string, (value: string) => string>> = {
  trim: (value) => value.trim(), json: (value) => JSON.stringify(value).slice(1, -1), url: encodeURIComponent,
  b64: (value) => Buffer.from(value).toString('base64'), '64dec': (value) => Buffer.from(value, 'base64').toString(),
}
/** A definition of a variable: `%` for one of the environment, the name, the bytes that are taken of it, and its content behind `=` or a file behind `@`. */
const DEFINITION = /^(%?)([A-Za-z0-9_]+)(?:\[(\d+)-(\d*)\])?(?:=([\s\S]*)|@[\s\S]*)?$/
/** The most texts of one value that are read, where its variables have more than one. */
const MOST_OF_A_VALUE = 16

type Option = { readonly isVariable: boolean; readonly isExpanded: boolean; readonly value: string }
/** What each variable of `curl` may stand for; null where the line does not show it. */
type Variables = ReadonlyMap<string, readonly (string | null)[]>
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

const optionsOfWords = (words: readonly string[]): readonly Option[] =>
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

/** The texts that the line gives the variable `name` of the environment, as it is written. */
function setInLine(name: string, line: string): readonly string[] {
  const assigned = new RegExp(`(?<![A-Za-z0-9_$%])${name}=(?:'([^']*)'|"((?:\\\\.|[^"\\\\])*)"|([^\\s;&|()<>'"]*))`, 'g')
  return [...line.matchAll(assigned)].map((found) => found[1] ?? found[2]?.replace(/\\(["\\$`])/g, '$1') ?? (found[3] as string))
}

/** The value with its variables put in, in each way that the line shows: one that it does not show stays as it is written. */
function expanded(text: string, variables: Variables): readonly string[] {
  let readings: readonly string[] = ['']
  let from = 0
  for (const found of text.matchAll(USE)) {
    checkTime()
    const [whole, backslash, name, functions] = found as unknown as [string, string, string, string]
    const values = backslash !== '' ? [whole.slice(1)] : (variables.get(name) ?? [null]).map((value) => (value === null ? whole : functions.split(':').slice(1).reduce((one, call) => (FUNCTIONS[call] as (value: string) => string)(one), value)))
    const front = text.slice(from, found.index)
    readings = readings.flatMap((one) => values.map((value) => `${one}${front}${value}`)).slice(0, MOST_OF_A_VALUE)
    from = found.index + whole.length
  }
  return readings.map((one) => `${one}${text.slice(from)}`)
}

/** The variables that the options define, each with every content that the line shows for it. */
function variablesOf(options: readonly Option[], line: string): Variables {
  const variables = new Map<string, readonly (string | null)[]>()
  for (const { isVariable, isExpanded, value } of options) {
    const [, imported, name, start, end, content] = (isVariable ? DEFINITION.exec(value) : null) ?? []
    if (name === undefined) continue
    checkTime()
    const written = content === undefined ? [] : isExpanded ? expanded(content, variables) : [content]
    const shown = [...(imported === '%' ? setInLine(name, line) : []), ...written]
    const taken = start === undefined ? shown : shown.map((one) => one.slice(Number(start), end === '' ? undefined : Number(end) + 1))
    variables.set(name, [...new Set([...(variables.get(name) ?? []), ...(taken.length === 0 ? [null] : taken)])].slice(-MOST_OF_A_VALUE))
  }
  return variables
}

/** A variable that is left in a name: a value that the name does not show, as a variable of the shell is one. */
const asValue = (file: string): string => file.replace(/\{\{[^{}]*\}\}/g, '$value')

/**
 * The files that `curl` is made to read for a form: by the words that are its own options, and by the texts that may be its settings. `line` is the whole line, in which a variable that
 * `curl` takes from the environment may be set.
 */
export function formFiles(words: readonly string[], settings: readonly string[], line = ''): readonly string[] {
  const options = [...optionsOfWords(words), ...settings.flatMap(optionsOfSettings)]
  const variables = variablesOf(options, line)
  const fields = options.filter((option) => !option.isVariable).flatMap(({ isExpanded, value }) => (isExpanded ? expanded(value, variables) : [value]))
  return [...new Set(fields.flatMap(filesOfField))].filter((file) => file !== '' && file !== '-').map(asValue)
}
