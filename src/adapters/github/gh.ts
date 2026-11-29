import { execFileSync } from 'node:child_process'
import type { Guard } from './limit-guard.ts'

/** Calls gh and returns standard output. Throws on failure. Tests pass a fake of the same shape. */
export type GhRun = (args: readonly string[]) => string

/**
 * Standard error is not passed through to the parent but is carried by the exception that is thrown. If it were passed through, gh's failure text would get mixed into the
 * text that the watch process raises (asyncRewake reads stderr as text).
 */
const GH_STDIO: ['ignore', 'pipe', 'pipe'] = ['ignore', 'pipe', 'pipe']

/**
 * The environment a gh call (or a board script that calls gh) runs in. With a host (a GitHub Enterprise host name), GH_HOST points gh at it,
 * for `gh api`, `gh project`, and `-R owner/repo` alike. Without one, gh's own default applies.
 */
export function ghEnv(host: string | undefined, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return host === undefined ? base : { ...base, GH_HOST: host }
}

function runGh(args: readonly string[], timeoutMs: number, host: string | undefined): string {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs, stdio: GH_STDIO, env: ghEnv(host) })
}

/** The gh calls for one host: the usual one, and one with limited time (used where it is called while holding the lock, so that a slow call does not make other people's handovers wait). */
export type GhClient = { readonly run: GhRun; readonly within: (timeoutMs: number) => GhRun }

/** The words of a GraphQL answer's `errors` (their `type` and `message`), which are GitHub's; the data around them is the repository's own text. */
function graphqlErrorWords(stdout: unknown): string[] {
  if (typeof stdout !== 'string' || !stdout.includes('"errors"')) return []
  try {
    const value: unknown = JSON.parse(stdout)
    const pages = Array.isArray(value) ? value : [value]
    return pages.flatMap((page) => {
      const errors = (page as { errors?: unknown } | null)?.errors
      return Array.isArray(errors) ? errors.flatMap((one: { type?: unknown; message?: unknown } | null) => [one?.type, one?.message].filter((part): part is string => typeof part === 'string')) : []
    })
  } catch {
    return []
  }
}

/**
 * What a failed call says in GitHub's own words, for deciding whether GitHub's limit stopped it: gh's words on standard error, and the errors of a GraphQL
 * answer. Nothing else is read: standard output holds the repository's text (a title may hold any words), the exception's message holds the whole command line
 * (a comment or issue body may hold any words), and a call that was killed (its time ran out) stopped for no reason GitHub gave, so it says nothing.
 */
export function limitWords(error: unknown): string {
  const { status, signal, killed, stderr, stdout } = error as { status?: unknown; signal?: unknown; killed?: unknown; stderr?: unknown; stdout?: unknown }
  if (typeof status !== 'number' || (signal !== null && signal !== undefined) || killed === true) return ''
  return [typeof stderr === 'string' ? stderr : '', ...graphqlErrorWords(stdout)].join('\n')
}

/** A call that the guard sees before and after, and refuses while GitHub's limit holds. The failure is the call's own, as it was without the guard. */
export function guarded(call: GhRun, guard: Guard): GhRun {
  return (args) => {
    guard.before(args)
    try {
      const stdout = call(args)
      guard.after(args, { ok: true, stdout })
      return stdout
    } catch (error) {
      guard.after(args, { ok: false, text: limitWords(error) })
      throw error
    }
  }
}

/** `makeGuard` is given the unguarded call and returns what watches the calls; without one, nothing does. */
export function ghFor(host: string | undefined, makeGuard?: (raw: GhRun) => Guard): GhClient {
  const guard = makeGuard?.((args) => runGh(args, 20_000, host))
  const call = (timeoutMs: number): GhRun => (guard === undefined ? (args) => runGh(args, timeoutMs, host) : guarded((args) => runGh(args, timeoutMs, host), guard))
  return { run: call(120_000), within: call }
}

/** Calls gh and returns standard output. Throws on failure. */
export const gh: GhRun = ghFor(undefined).run

/** A gh with limited time. */
export const ghWithin = ghFor(undefined).within
