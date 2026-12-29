import { checkTime, OutOfTime } from './judging-time.ts'

/*
 * The variables of `curl` itself (`var.c`): `--variable` defines one, and an option that is given as `--expand-…` has them put into its value.
 */

/** A variable put into a value, with the functions that are applied to it; behind a backslash the letters stay. */
const USE = /(\\?)\{\{([A-Za-z0-9_]+)((?::(?:trim|json|url|b64|64dec))*)\}\}/g
const FUNCTIONS: Readonly<Record<string, (value: string) => string>> = {
  trim: (value) => value.trim(), json: (value) => JSON.stringify(value).slice(1, -1), url: encodeURIComponent,
  b64: (value) => Buffer.from(value).toString('base64'), '64dec': (value) => Buffer.from(value, 'base64').toString(),
}
/** A definition of a variable: `%` for one of the environment, the name, the bytes that are taken of it, and its content behind `=` or a file behind `@`. */
const DEFINITION = /^(%?)([A-Za-z0-9_]+)(?:\[(\d+)-(\d*)\])?(?:=([\s\S]*)|(@)[\s\S]*)?$/
/** The most texts of one value that are read, where its variables have more than one: a line past it cannot be judged. */
const MOST_OF_A_VALUE = 64

/** What the line shows for a variable that `curl` takes from the environment, and the texts that it prints or puts on an input, which a file or the input that `curl` reads may be made of. */
export type ShownText = { readonly textsOf: (name: string) => readonly string[]; readonly onInputs: () => readonly string[] }
export const NOTHING_SHOWN: ShownText = { textsOf: (name) => [`\${${name}}`], onInputs: () => [] }

/** A value that has more texts than are read. */
export class TooMany extends OutOfTime {}

export type Option = { readonly isVariable: boolean; readonly isExpanded: boolean; readonly value: string }
/** What each variable of `curl` may stand for; null where the line does not show it. */
export type Variables = ReadonlyMap<string, readonly (string | null)[]>

/** The value with its variables put in, in each way that the line shows: one that it does not show stays as it is written. A name that nothing defines is empty to `curl`, unless settings that are not in the line define it. */
export function expanded(text: string, variables: Variables): readonly string[] {
  let readings: readonly string[] = ['']
  let from = 0
  for (const found of text.matchAll(USE)) {
    checkTime()
    const [whole, backslash, name, functions] = found as unknown as [string, string, string, string]
    const applied = (value: string): string => functions.split(':').slice(1).reduce((one, call) => (FUNCTIONS[call] as (value: string) => string)(one), value)
    const values = backslash !== '' ? [whole.slice(1)] : (variables.get(name) ?? [null, '']).map((value) => (value === null ? whole : applied(value)))
    const front = text.slice(from, found.index)
    readings = [...new Set(readings.flatMap((one) => values.map((value) => `${one}${front}${value}`)))]
    if (readings.length > MOST_OF_A_VALUE) throw new TooMany()
    from = found.index + whole.length
  }
  return readings.map((one) => `${one}${text.slice(from)}`)
}

/** The variables that the options define, each with every content that the line shows for it. What a file gives is not shown, and may be any text that the line prints or puts on an input. */
export function variablesOf(options: readonly Option[], shown: ShownText): Variables {
  const variables = new Map<string, readonly (string | null)[]>()
  for (const { isVariable, isExpanded, value } of options) {
    const [, imported, name, start, end, content, file] = (isVariable ? DEFINITION.exec(value) : null) ?? []
    if (name === undefined) continue
    checkTime()
    const written = content === undefined ? [] : isExpanded ? expanded(content, variables) : [content]
    const texts = [...(imported === '%' ? shown.textsOf(name) : []), ...written, ...(file === undefined ? [] : shown.onInputs())]
    const taken = start === undefined ? texts : texts.map((one) => one.slice(Number(start), end === '' ? undefined : Number(end) + 1))
    variables.set(name, [...new Set([...(variables.get(name) ?? []), ...(file !== undefined || taken.length === 0 ? [null] : []), ...taken])])
  }
  return variables
}

/** A variable that is left in a name: a value that the name does not show, as a variable of the shell is one. */
export const asValue = (file: string): string => file.replace(/\{\{[^{}]*\}\}/g, () => '${value}')
