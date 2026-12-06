import { existsSync } from 'node:fs'
import { sep } from 'node:path'
import type { Config } from '../config.ts'
import { expandHome } from '../paths.ts'
import type { ProjectTrust } from '../ports/project-trust.ts'

export type ImportTrust = 'approved' | 'no-imports' | 'asks'

const isUnder = (path: string, folder: string): boolean => path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`)

/**
 * Approves the imports of a worktree's instruction files in the session's login, so a session does not stop on the question about them, but only when every file
 * imported from outside the worktree lies under one of the folders the owner listed (`~` already expanded; links in them are followed, and a folder that is not there trusts nothing). One import outside the list leaves the question to be answered by a person.
 */
export function approveTrustedImports(trust: ProjectTrust, trusted: readonly string[], project: string, configDir: string | undefined): ImportTrust {
  const imports = trust.outsideImports(project)
  if (imports.length === 0) return 'no-imports'
  const folders = trusted.flatMap((folder) => trust.realPathOf(folder) ?? [])
  if (!imports.every((path) => folders.some((folder) => isUnder(path, folder)))) return 'asks'
  trust.approveImports(configDir, project)
  return 'approved'
}

/** The folders of `launch.ticket.trustedImports` that are not there (so they trust nothing), as the configuration wrote them. */
export const missingImportFolders = (config: Config, exists: (path: string) => boolean = existsSync): readonly string[] =>
  (config.launch?.ticket?.trustedImports ?? []).filter((folder) => !exists(expandHome(folder)))
