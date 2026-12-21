import { shortRepo } from '../config.ts'
import { isConfigPath } from '../paths.ts'

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** What a ticket session is started with, by repository: `"*"` is for every repository, a repository's own name (as in `launch.ticket.repos`) is for its tickets and wins. */
export type SessionEnv = Readonly<Record<string, Readonly<Record<string, string>>>>

const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
/** The variables the harness sets for the session, or that change what runs or whose account it is: a team's configuration does not set these. */
const RESERVED = /^(?:SCRUM_|CLAUDE|ANTHROPIC|LD_|DYLD_|NODE_OPTIONS$|PATH$|HOME$|SHELL$|USER$)/
const MOST_REPOS = 20
const MOST_VARIABLES = 20
const VALUE_CHARACTERS = 300
const FOLDER = /^(?:~|\/)(?:[^\s{}*?[\]\\]|\{name\})+$/

export const BUILD_WORDS =
  'env (an object of repository name, or "*" for all, to an object of variable names and values; a value may use {name} for the session\'s name and {repo} for its repository; the variables the harness sets, PATH and the like are refused) and scratch (a list of absolute folders, each ending in {name}, that are removed with their -<letters> siblings when the session\'s worktree is removed, such as build caches)'

/** The `env` section as a value of its own type, or null when it is of the wrong shape. */
export function parseSessionEnv(raw: unknown): SessionEnv | null {
  if (!isObject(raw) || Object.keys(raw).length > MOST_REPOS) return null
  const isVariables = (value: unknown): value is Record<string, string> =>
    isObject(value) && Object.keys(value).length <= MOST_VARIABLES && Object.entries(value).every(([name, text]) => NAME.test(name) && !RESERVED.test(name) && typeof text === 'string' && text.length <= VALUE_CHARACTERS && !/[\u0000-\u001f\u007f]/.test(text))
  return Object.values(raw).every(isVariables) ? (raw as SessionEnv) : null
}

/**
 * The `scratch` list as a list of folder patterns, or null when one is not safe to remove: it must be an absolute folder (or one under `~/`) whose last part is
 * `{name}` and that has no other `{`, no `..` and no wildcard, below a parent that is itself at least two folders deep (so `/{name}` and `/tmp/{name}` are refused).
 */
export function parseScratch(raw: unknown): readonly string[] | null {
  if (!Array.isArray(raw) || raw.length > 10) return null
  const isSafe = (path: unknown): path is string => {
    if (!isConfigPath(path) || !FOLDER.test(path) || path.includes('..') || path.includes('//')) return false
    const parts = path.split('/')
    const last = parts.at(-1)
    const parent = parts.slice(0, -1).filter((part) => part !== '' && part !== '~')
    return last === '{name}' && !parent.some((part) => part.includes('{')) && parent.length >= 2
  }
  return raw.every(isSafe) && new Set(raw).size === raw.length ? (raw as readonly string[]) : null
}

const expand = (text: string, name: string, repo: string): string => text.replaceAll('{name}', name).replaceAll('{repo}', repo)

/** The variables a session of `repo` (its full name, or short) named `name` is started with: those for every repository, then the repository's own over them (by its full name, else its short one). `{repo}` is the short name. */
export function envOf(section: SessionEnv | undefined, repo: string, name: string): Readonly<Record<string, string>> {
  const short = shortRepo(repo)
  const merged = { ...(section?.['*'] ?? {}), ...(section?.[short] ?? {}), ...(section?.[repo] ?? {}) }
  return Object.fromEntries(Object.entries(merged).map(([key, value]) => [key, expand(value, name, short)]))
}

/** The folders of a session named `name`, from the patterns. */
export const scratchFolders = (patterns: readonly string[] | undefined, name: string): readonly string[] => (patterns ?? []).map((pattern) => pattern.replaceAll('{name}', name))
