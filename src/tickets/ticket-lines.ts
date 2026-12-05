/**
 * What a ticket's body says about where its work goes and runs. Each is one line of the body, `Base: <branch>` and `Runs on: <machine>`; the first such line
 * counts, and the comments are not read (a comment is not the ticket's own words).
 */

/** The value of the first line of the body that starts with `label:`, or null. */
function lineValue(body: string, label: string): string | null {
  const match = new RegExp(`^[ \\t]*${label}[ \\t]*:[ \\t]*(.*?)[ \\t]*$`, 'im').exec(body)
  return match === null ? null : (match[1] ?? '')
}

/** A branch name that is safe to hand to git as an argument and to use in a path: no leading dash or slash, no `..`, no trailing slash, dot or `.lock`. */
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/
export const isSafeBranch = (name: string): boolean => BRANCH.test(name) && !name.includes('..') && !name.includes('//') && !/[/.]$/.test(name) && !name.endsWith('.lock')

export type Base = { readonly branch: string } | { readonly problem: string }

/** The branch the ticket's work builds on: its `Base:` line, or `defaultBranch` when it has none. A line that is not a branch name is a problem, not a default. */
export function baseOf(body: string, defaultBranch: string): Base {
  const value = lineValue(body, 'Base')
  if (value === null) return { branch: defaultBranch }
  return isSafeBranch(value) ? { branch: value } : { problem: `the Base line of the ticket is not a branch name: '${value.slice(0, 80)}'` }
}

/** The machine the ticket says its work must run on (its `Runs on:` line), or null. */
export function runsOn(body: string): string | null {
  const value = lineValue(body, 'Runs on')
  return value === null || value === '' ? null : value
}
