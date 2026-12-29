/**
 * The `gh` command lines that put a ticket session's work out to the team: the opening of a pull request and the hand-over label put on one, by `gh pr` or by
 * `gh api`. A deterrent like the rest of the guard: a script or the web page reach the same without it.
 */

import { apiArgs, asksOnlyForHelp, ghWords, prCall } from './gh-calls.ts'
import type { SimpleCommand } from './shell-words.ts'

/** The options of `gh api` that take a value, with the words that name them. */
const API_VALUED = new Set(['-X', '--method', '-f', '--raw-field', '-F', '--field', '-H', '--header', '--input', '-q', '--jq', '-t', '--template', '--cache', '--hostname', '-p', '--preview'])
const API_FIELDS = new Set(['-f', '--raw-field', '-F', '--field', '--input'])

/** The value of an option of `gh`, in the forms `--option value`, `--option=value` and, for a short option, `-Xvalue`; the last one wins. */
function optionValue(words: readonly string[], names: readonly string[]): string | null {
  let found: string | null = null
  words.forEach((word, index) => {
    for (const name of names) {
      if (word === name) found = words[index + 1] ?? ''
      else if (word.startsWith(`${name}=`)) found = word.slice(name.length + 1)
      else if (!name.startsWith('--') && word.startsWith(name) && word.length > name.length) found = word.slice(name.length)
    }
  })
  return found
}

/** The endpoint of `gh api`: the first word that is not an option or an option's value, without a leading slash, a query or a trailing slash. */
function endpointOf(words: readonly string[]): string {
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index] as string
    if (API_VALUED.has(word)) index += 1
    else if (!word.startsWith('-')) return word.replace(/^\/+/, '').replace(/[?#].*$/, '').replace(/\/+$/, '')
  }
  return ''
}

/** The HTTP method `gh api` uses: the one it is given, else POST when it has fields to send, else GET. */
function methodOf(words: readonly string[]): string {
  const given = optionValue(words, ['-X', '--method'])
  if (given !== null) return given.toUpperCase()
  return words.some((word) => API_FIELDS.has(word) || /^(--(raw-)?field|--input)=/.test(word) || /^-[fF]./.test(word)) ? 'POST' : 'GET'
}

/** Whether the body `gh api` sends is in a file the line does not show: `--input`, or a typed field (`-F`, `--field`) whose value is `@file`. */
function isBodyUnread(words: readonly string[]): boolean {
  return words.some((word, index) => {
    if (word === '--input' || word.startsWith('--input=')) return true
    if (word.startsWith('--field=')) return /^[^=]*=@/.test(word.slice('--field='.length))
    return (word === '-F' || word === '--field') && /^[^=]*=@/.test(words[index + 1] ?? '')
  })
}

const mentions = (words: readonly string[], text: string): boolean => words.some((word) => word.toLowerCase().includes(text.toLowerCase()))

/** What a `gh api` line does that is held: a pull request created, or the hand-over label put on an issue or a pull request, or a body that cannot be read for it. */
function heldApi(words: readonly string[], handoffLabel: string | undefined): string | null {
  const endpoint = endpointOf(words)
  const method = methodOf(words)
  if (endpoint === 'graphql') return mentions(words, 'createPullRequest') ? 'gh api graphql createPullRequest' : isBodyUnread(words) ? 'gh api graphql with a body that is read from a file' : null
  if (method === 'GET' || method === 'HEAD') return null
  if (method === 'POST' && /(^|\/)pulls$/.test(endpoint)) return 'gh api POST pulls'
  if (handoffLabel === undefined || !/(^|\/)(issues|pulls)\/\d+(\/labels)?$/.test(endpoint)) return null
  return isBodyUnread(words) || mentions(words, handoffLabel) ? `gh api ${method} ${endpoint.replace(/^.*\/((issues|pulls)\/)/, '$1')} with the ${handoffLabel} label` : null
}

/** Whether a value of `--add-label` names the label: gh takes a comma-separated list, and GitHub does not tell upper from lower case in a label's name. */
const namesLabel = (value: string, handoffLabel: string): boolean => value.split(',').some((one) => one.trim().toLowerCase() === handoffLabel.toLowerCase())

/** The held action a command does with `gh`, or null. A call that only asks for help does none. */
export function heldGhAction(command: SimpleCommand, handoffLabel: string | undefined): string | null {
  const words = ghWords(command)
  if (words === null) return null
  const api = apiArgs(words)
  if (api !== null) return asksOnlyForHelp(command, words, api) ? null : heldApi(api, handoffLabel)
  const call = prCall(words)
  if (call === null || asksOnlyForHelp(command, words, call.args)) return null
  if (call.verb === 'create') return `gh pr ${call.name}`
  if (handoffLabel === undefined) return null
  const { args } = call
  const isHandOver = args.some((word, index) => (word.startsWith('--add-label=') && namesLabel(word.slice('--add-label='.length), handoffLabel)) || (args[index - 1] === '--add-label' && namesLabel(word, handoffLabel)))
  return isHandOver ? `gh pr edit --add-label ${handoffLabel}` : null
}
