/**
 * What a command of the service account takes from its caller: arguments of a shape the command states, and, for a command that reads one, a bounded JSON value
 * on standard input. No command takes a path or a value of the configuration.
 */
import type { Readable } from 'node:stream'
import { CONTROL_CHARACTER } from './fixed-config.ts'

export type InputLimit = {
  readonly maxBytes: number
  readonly timeoutMs: number
  /** Where given, the input is an object that has no other key than these, each with a text */
  readonly keys?: readonly string[]
}

export type Shape = {
  /** The positional arguments, in order, each with the shape of its value */
  readonly args?: readonly RegExp[]
  /** The flags that are to be there, each given once as `--name value` */
  readonly flags?: Readonly<Record<string, RegExp>>
  /** The flags that may be left out, each given once as `--name value` where it is there */
  readonly optional?: Readonly<Record<string, RegExp>>
  /** The flags with no value, each given once as `--name` where it is there; its value is then the empty text */
  readonly switches?: readonly string[]
}

export type Arguments = { readonly args: readonly string[]; readonly flags: Readonly<Record<string, string>> }

const MOST_VALUE_CHARACTERS = 500

/** A shape holds for the whole value, whether or not it is written with anchors. */
const isAcceptable = (value: string, shape: RegExp | undefined): boolean =>
  value.length <= MOST_VALUE_CHARACTERS && !CONTROL_CHARACTER.test(value) && shape?.exec(value)?.[0] === value

export function parseArguments(shape: Shape, given: readonly string[]): Arguments | { readonly problem: string } {
  const shapes = shape.args ?? []
  const required = shape.flags ?? {}
  const flags = { ...required, ...shape.optional }
  const isSwitch = (name: string): boolean => shape.switches?.includes(name) === true
  const values: string[] = []
  const named = new Map<string, string>()
  for (let at = 0; at < given.length; at += 1) {
    const word = given[at] ?? ''
    if (!word.startsWith('--')) {
      values.push(word)
      continue
    }
    const name = word.slice(2)
    const value = isSwitch(name) ? '' : given[at + 1]
    if (!(isSwitch(name) || Object.hasOwn(flags, name)) || named.has(name) || value === undefined) return { problem: 'the command does not take these arguments' }
    named.set(name, value)
    if (!isSwitch(name)) at += 1
  }
  const isAllThere = values.length === shapes.length && Object.keys(required).every((name) => named.has(name))
  if (!isAllThere) return { problem: 'the command does not take these arguments' }
  const isEach = values.every((value, at) => isAcceptable(value, shapes[at])) && [...named].every(([name, value]) => isSwitch(name) || isAcceptable(value, flags[name]))
  return isEach ? { args: values, flags: Object.fromEntries(named) } : { problem: 'an argument is not acceptable' }
}

/** No key that the command does not state gets in, such as one that names who decided. */
const isTextsOf = (value: unknown, keys: readonly string[]): boolean =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && Object.entries(value).every(([key, text]) => keys.includes(key) && typeof text === 'string')

/** `isCut` where the input did not come to its end, as when the caller was stopped while it wrote. */
export type Input = { readonly input: unknown } | { readonly problem: string; readonly isCut?: true }

export async function readInput(stream: Readable, limit: InputLimit): Promise<Input> {
  let isLate = false
  const late = setTimeout(() => {
    isLate = true
    stream.destroy(new Error('late'))
  }, limit.timeoutMs)
  try {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of stream) {
      const bytes = Buffer.from(chunk as Buffer | string)
      size += bytes.length
      if (size > limit.maxBytes) return { problem: 'the input is too large' }
      chunks.push(bytes)
    }
    const input: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
    return limit.keys === undefined || isTextsOf(input, limit.keys) ? { input } : { problem: 'the input is not what the command takes' }
  } catch {
    return { problem: 'the input is not JSON that was read to its end in time', ...(isLate ? { isCut: true as const } : {}) }
  } finally {
    clearTimeout(late)
  }
}
