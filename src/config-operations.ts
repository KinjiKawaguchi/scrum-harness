import type { Config } from './config.ts'
import type { AppliedState } from './settings/applied.ts'
import { canonicalJson } from './talk/canonical.ts'

/**
 * How the team runs, as the org's definition gives it (`units[].team.operations`, kept by `applySettings`): one JSON object for each section of the configuration it
 * takes over. A section the definition has is the one the team runs with, and the configuration file's own is the fallback for a team the definition does not give it to
 * (no `runtime.talk`, or no definition kept yet). The two are compared, and a difference is a finding (M-ORG-OPERATIONS).
 */

/** What the definition gave the configuration: its version, the sections taken, the ones that were not (unknown, or not shaped as the section is), and the ones that differ from the file's. */
export type OrgOperations = {
  /** The version of the definition the settings are of; null when the applied settings could not be read */
  readonly version: number | null
  /** The applied settings are in the folder but cannot be read: the team runs with what it had (a long-lived process) or with the file's own sections */
  readonly isUnreadable?: boolean
  readonly taken: readonly string[]
  readonly unread: readonly string[]
  readonly differs: readonly string[]
}

/** The sections that can be taken from the definition, each with the reader that checks its shape (the one the file's section goes through), undefined for a shape it refuses. */
export type SectionReaders = { readonly sprint: (raw: unknown) => Config['sprint'] }

const isSame = (a: unknown, b: unknown): boolean => {
  try {
    return canonicalJson(a) === canonicalJson(b)
  } catch {
    return JSON.stringify(a) === JSON.stringify(b)
  }
}

/** The configuration the team runs with: `config` with each section the definition gives taken from it. The same configuration when the definition gives none. */
export function withOperations(config: Config, state: AppliedState, readers: SectionReaders): Config {
  if (state.kind === 'unreadable') return { ...config, orgOperations: { version: null, isUnreadable: true, taken: [], unread: [], differs: [] } }
  if (state.kind === 'absent') return config
  const applied = state.record
  const operations = applied.settings.operations
  if (operations === undefined || Object.keys(operations).length === 0) return config
  const taken: string[] = []
  const unread: string[] = []
  const differs: string[] = []
  const sections: { sprint?: Config['sprint'] } = {}
  for (const [name, raw] of Object.entries(operations)) {
    if (name !== 'sprint') {
      unread.push(name)
      continue
    }
    const value = readers.sprint(raw)
    if (value === undefined) {
      unread.push(name)
      continue
    }
    taken.push(name)
    sections.sprint = value
    if (config.sprint !== undefined && !isSame(config.sprint, value)) differs.push(name)
  }
  return { ...config, ...sections, orgOperations: { version: applied.version, taken, unread, differs } }
}
