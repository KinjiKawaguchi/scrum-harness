/**
 * The fixed configuration of the service account's entry point. Root writes it, the entry point alone reads it, and nothing a caller says replaces a value of
 * it. A file with a field that is not known, or a value that is not acceptable, is refused as a whole.
 */
import { resolve } from 'node:path'

export type FixedConfig = {
  /** The account that runs the node and owns the harness's state */
  readonly serviceUser: string
  /** The account that may call the entry point */
  readonly sessionUser: string
  /** The node program the entry point runs */
  readonly node: string
  /** The search path of what the entry point starts */
  readonly path: string
  readonly serviceHome: string
  readonly stateDir: string
  /** The folder of the copy that the session account reads, and the group that alone may read it, which is to hold the two accounts alone. Both or neither. */
  readonly viewDir?: string
  readonly viewGroup?: string
}

export type ConfigResult = { readonly config: FixedConfig } | { readonly problem: string }

const ACCOUNT_NAME = /^[a-z_][a-z0-9_-]{0,31}$/
export const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/

const isAccount = (value: string): boolean => ACCOUNT_NAME.test(value) && value !== 'root'
const isAbsolutePath = (value: string): boolean => value.startsWith('/') && !value.split('/').includes('..')
const isSearchPath = (value: string): boolean => value.split(':').every(isAbsolutePath)

type Optional = 'viewDir' | 'viewGroup'

type Checks<Name extends keyof FixedConfig> = Readonly<Record<Name, (value: string) => boolean>>

const FIELDS: Checks<Exclude<keyof FixedConfig, Optional>> = {
  serviceUser: isAccount,
  sessionUser: isAccount,
  node: isAbsolutePath,
  path: isSearchPath,
  serviceHome: isAbsolutePath,
  stateDir: isAbsolutePath,
}

const OPTIONAL_FIELDS: Checks<Optional> = {
  viewDir: isAbsolutePath,
  viewGroup: isAccount,
}

/** Whether `path` is `folder` or under it, as the two are written once `.` and doubled slashes are taken out. */
const isInside = (path: string, folder: string): boolean => `${resolve(path)}/`.startsWith(`${resolve(folder).replace(/\/$/, '')}/`)

const isApart = (one: string, other: string): boolean => !isInside(one, other) && !isInside(other, one)

function copyProblem({ viewDir, viewGroup, stateDir, serviceHome }: FixedConfig): string | null {
  if (viewDir === undefined && viewGroup === undefined) return null
  if (viewDir === undefined || viewGroup === undefined) return '`viewDir` and `viewGroup` go together'
  // The state folder and the service account's home are closed to every other account, and what is in them with them.
  if (!isApart(viewDir, stateDir)) return '`viewDir` and `stateDir` are to be folders apart'
  return isApart(viewDir, serviceHome) ? null : '`viewDir` and `serviceHome` are to be folders apart'
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value)

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export function parseFixedConfig(text: string): ConfigResult {
  const value = parsedJson(text)
  if (!isRecord(value)) return { problem: 'it is not a JSON object' }
  const unknown = Object.keys(value).find((key) => !Object.hasOwn(FIELDS, key) && !Object.hasOwn(OPTIONAL_FIELDS, key))
  if (unknown !== undefined) return { problem: `it has an unknown field: ${JSON.stringify(unknown)}` }
  const given = Object.entries(OPTIONAL_FIELDS).filter(([key]) => Object.hasOwn(value, key))
  for (const [key, isAcceptable] of [...Object.entries(FIELDS), ...given]) {
    const field = value[key]
    if (typeof field !== 'string') return { problem: `\`${key}\` is missing or is not text` }
    if (CONTROL_CHARACTER.test(field) || !isAcceptable(field)) return { problem: `\`${key}\` is not an acceptable value` }
  }
  const config = value as FixedConfig
  if (config.serviceUser === config.sessionUser) return { problem: 'the service account and the session account are the same' }
  const problem = copyProblem(config)
  return problem === null ? { config } : { problem }
}

/** The whole environment of the entry point and of what it starts. */
export const environmentOf = (config: FixedConfig): Readonly<Record<string, string>> => ({
  PATH: config.path,
  HOME: config.serviceHome,
  SCRUM_STATE_DIR: config.stateDir,
})
