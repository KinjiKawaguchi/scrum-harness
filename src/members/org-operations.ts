import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'

/**
 * What the org's definition gave the team to run with (`units[].team.operations`, taken by `loadConfig`) and the configuration file's own sections:
 * M-ORG-OPERATIONS-UNREAD (medium) for a section the definition gives that the harness cannot take (a name it does not know, or a shape its reader refuses), so
 * the team runs without it, and M-ORG-OPERATIONS-DIFF (low) for a section both have with different values, where the definition's is the one in use and the
 * file's is a stale copy. Nothing while the definition gives no operations.
 */
export function lintOrgOperations(config: Config): readonly Finding[] {
  const operations = config.orgOperations
  if (operations === undefined) return []
  if (operations.isUnreadable === true) {
    return [
      makeFinding({
        rule: 'M-ORG-OPERATIONS-FILE',
        subject: 'applied-settings.json',
        severity: 'medium',
        message: "The settings the org's definition gave the team (talk/applied-settings.json) are in the state folder but cannot be read. The team runs with what it had when this process started, or with the sections of config.json when it had none",
        fix: "Ask the node to hand the settings over again (the next `applySettings` writes the file anew), or check that the file is a record the harness's user can read",
      }),
    ]
  }
  const unread = operations.unread.map((name) =>
    makeFinding({
      rule: 'M-ORG-OPERATIONS-UNREAD',
      subject: name,
      severity: 'medium',
      message: `The org's definition (version ${operations.version}) gives the team a section "${name}" under operations that this harness cannot take: it is not a section it reads from the definition, or its shape is not the one the section has. The team runs without it`,
      fix: `Correct "${name}" in the unit's team operations of the definition (the same shape as the section of config.json), or take it out`,
    }),
  )
  const differs = operations.differs.map((name) =>
    makeFinding({
      rule: 'M-ORG-OPERATIONS-DIFF',
      subject: name,
      severity: 'low',
      message: `The "${name}" section of config.json differs from the one the org's definition (version ${operations.version}) gives the team: the definition's is in use, and the file's is a stale copy`,
      fix: `Take "${name}" out of config.json (the definition holds the one source), or write the definition's value there until the definition is the only copy`,
    }),
  )
  return [...unread, ...differs]
}
