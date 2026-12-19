import { talkOf } from './config.ts'
import type { RuntimeDeps } from './handle.ts'
import { keepDefinition } from './talk.ts'
import type { ApplySettingsRequest, RuntimeError } from './types.ts'
import { writeApplied } from '../settings/applied.ts'
import { checkSettings } from '../settings/check.ts'
import { verifiedDefinition } from '../talk/definition.ts'
import { raiseHighestVersion, readDefinitions, readHighestVersion } from '../talk/store.ts'

const refusal = (status: number, message: string): { readonly error: RuntimeError } => ({ error: { status, message } })

/**
 * The `applySettings` op: the settings the node worked out from the org's definition, and that definition. The harness checks the definition under the root key
 * it pins and takes the settings from it, never from the node's word: settings that differ from it are refused (400) and change nothing. A version older than
 * the highest it has verified is refused too, even when it verifies, so that a node that hands an old version, or a replay of one, brings back nothing a
 * newer version took away; the same version again is applied again. The answer is the version applied. Only a team whose messages are pinned (`runtime.talk`)
 * has a root key to check under, and any other is told this runtime takes no settings.
 */
export function applySettings(request: ApplySettingsRequest, deps: RuntimeDeps): { readonly result: { readonly applied: number } } | { readonly error: RuntimeError } {
  const talk = talkOf(deps.config)
  if (talk === null) return refusal(404, 'this runtime takes no settings')
  if (request.org !== talk.org || request.team !== talk.team) return refusal(404, 'this runtime is not that org and team')
  const dir = deps.p.talk
  const definition = verifiedDefinition(request.definition, talk.rootKey, readHighestVersion(dir), readDefinitions(dir))
  if (definition === null || definition.org !== talk.org) return refusal(400, 'settings refused: the definition is not one this harness takes')
  const checked = checkSettings(request.settings, definition, talk.team)
  if (!checked.ok) return refusal(400, `settings refused: they differ from the definition (${checked.reason})`)
  keepDefinition(dir, request.definition, definition.version)
  raiseHighestVersion(dir, definition.version)
  const isKept = writeApplied(dir, { version: definition.version, settings: checked.settings })
  if (!isKept) return refusal(503, 'the settings store is busy; ask again')
  return { result: { applied: definition.version } }
}
