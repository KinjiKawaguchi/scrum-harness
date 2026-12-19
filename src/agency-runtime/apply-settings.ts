import { talkOf } from './config.ts'
import type { RuntimeDeps } from './handle.ts'
import type { ApplySettingsRequest, RuntimeError } from './types.ts'
import { readApplied, writeAppliedLocked } from '../settings/applied.ts'
import { checkSettings } from '../settings/check.ts'
import { verifiedDefinition } from '../talk/definition.ts'
import { raiseHighestVersionLocked, readDefinitions, readHighestVersion, withStoreLock, writeDefinitionLocked } from '../talk/store.ts'

type Answer = { readonly result: { readonly applied: number } } | { readonly error: RuntimeError }

const refusal = (status: number, message: string): { readonly error: RuntimeError } => ({ error: { status, message } })

/**
 * The `applySettings` op: the settings the node worked out from the org's definition, and that definition. The harness checks the definition under the root key
 * it pins and takes the settings from it, never from the node's word: settings that differ from it, or for a team the definition does not describe, are
 * refused (400) and change nothing. A version older than the highest it has verified is refused too, even when it verifies, so that a node that hands an old
 * version, or a replay of one, brings back nothing a newer version took away; the same version again is applied again. Only a team whose messages are pinned
 * (`runtime.talk`) has a root key to check under, and any other is told this runtime takes no settings.
 *
 * The check, the definition kept, the highest version raised and the settings kept are one step under the store's lock, with the highest version read again inside
 * it. The answer is the version kept; a store that is busy answers 503 and has kept nothing, so no answer names a version the harness does not hold.
 */
export function applySettings(request: ApplySettingsRequest, deps: RuntimeDeps): Answer {
  const talk = talkOf(deps.config)
  if (talk === null) return refusal(404, 'this runtime takes no settings')
  if (request.org !== talk.org || request.team !== talk.team) return refusal(404, 'this runtime is not that org and team')
  const dir = deps.p.talk
  let answer: Answer = refusal(503, 'the settings store is busy; ask again')
  const hasLock = withStoreLock(dir, () => {
    const definition = verifiedDefinition(request.definition, talk.rootKey, readHighestVersion(dir), readDefinitions(dir))
    if (definition === null || definition.org !== talk.org) {
      answer = refusal(400, 'settings refused: the definition is not one this harness takes')
      return
    }
    const checked = checkSettings(request.settings, definition, talk.team)
    if (!checked.ok) {
      answer = refusal(400, `settings refused: they differ from the definition (${checked.reason})`)
      return
    }
    // The highest version is normally at least the one applied, but a lost or rolled-back `definition-version` can leave it behind: no version goes back, and a
    // refused call writes nothing, so this is judged before the first write.
    if ((readApplied(dir)?.version ?? 0) > definition.version) {
      answer = refusal(400, 'settings refused: the definition is older than the settings applied')
      return
    }
    writeDefinitionLocked(dir, definition.version, request.definition)
    raiseHighestVersionLocked(dir, definition.version)
    writeAppliedLocked(dir, { version: definition.version, settings: checked.settings })
    answer = { result: { applied: definition.version } }
  })
  return hasLock ? answer : refusal(503, 'the settings store is busy; ask again')
}
