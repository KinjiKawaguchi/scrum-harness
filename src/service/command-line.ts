/**
 * What a command of the service account takes from its caller: arguments of a shape the command states, and, for a command that reads one, a bounded JSON value
 * on standard input. No command takes a path or a value of the configuration.
 */
import type { Readable } from 'node:stream'
import { CONTROL_CHARACTER } from './fixed-config.ts'

export type InputLimit = { readonly maxBytes: number; readonly timeoutMs: number }

export type Shape = {
  /** The positional arguments, in order, each with the shape of its value */
  readonly args?: readonly RegExp[]
  /** The flags, each given once as `--name value` */
  readonly flags?: Readonly<Record<string, RegExp>>
}

export type Arguments = { readonly args: readonly string[]; readonly flags: Readonly<Record<string, string>> }

const MOST_VALUE_CHARACTERS = 500

/** A shape holds for the whole value, whether or not it is written with anchors. */
const isAcceptable = (value: string, shape: RegExp | undefined): boolean =>
  value.length <= MOST_VALUE_CHARACTERS && !CONTROL_CHARACTER.test(value) && shape?.exec(value)?.[0] === value

export function parseArguments(shape: Shape, given: readonly string[]): Arguments | { readonly problem: string } {
  const shapes = shape.args ?? []
  const flags = shape.flags ?? {}
  const values: string[] = []
  const named = new Map<string, string>()
  for (let at = 0; at < given.length; at += 1) {
    const word = given[at] ?? ''
    if (!word.startsWith('--')) {
      values.push(word)
      continue
    }
    const name = word.slice(2)
    const value = given[at + 1]
    if (!Object.hasOwn(flags, name) || named.has(name) || value === undefined) return { problem: 'the command does not take these arguments' }
    named.set(name, value)
    at += 1
  }
  if (values.length !== shapes.length || named.size !== Object.keys(flags).length) return { problem: 'the command does not take these arguments' }
  const isEach = values.every((value, at) => isAcceptable(value, shapes[at])) && [...named].every(([name, value]) => isAcceptable(value, flags[name]))
  return isEach ? { args: values, flags: Object.fromEntries(named) } : { problem: 'an argument is not acceptable' }
}

export async function readInput(stream: Readable, limit: InputLimit): Promise<{ readonly input: unknown } | { readonly problem: string }> {
  const late = setTimeout(() => stream.destroy(new Error('late')), limit.timeoutMs)
  try {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of stream) {
      const bytes = Buffer.from(chunk as Buffer | string)
      size += bytes.length
      if (size > limit.maxBytes) return { problem: 'the input is too large' }
      chunks.push(bytes)
    }
    return { input: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))) }
  } catch {
    return { problem: 'the input is not JSON that was read to its end in time' }
  } finally {
    clearTimeout(late)
  }
}
