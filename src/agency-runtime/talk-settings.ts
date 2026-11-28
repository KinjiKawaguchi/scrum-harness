import { dirname, resolve } from 'node:path'
import { configPath } from '../config.ts'
import { runtimeSocketPath } from '../runtime-socket.ts'
import { DEFAULT_TALK_CUSTODY, runtimeOf } from './config.ts'
import type { RuntimeDeps } from './handle.ts'
import type { TalkSettings } from './types.ts'

/**
 * The talkSettings op: what the harness is set to do with the owner's messages, and where its files are, so that the node's `agency talk-check` can compare them
 * with its own configuration and look at the owners and modes of the paths. It changes nothing and holds no secret: the pinned root key is a public key.
 * What is configured is given also while messages are off (`enabled` false), since the check has to be able to say why; a section that is not of the right shape
 * is no section (the configuration ignores it), so it shows as unset.
 */
export function talkSettings(deps: Pick<RuntimeDeps, 'p' | 'config'>): TalkSettings {
  const talk = runtimeOf(deps.config).talk
  // Absolute, as the harness itself sees them: the node reads them from its own working directory, which is not the harness's, so a relative path is resolved here.
  const socket = resolve(runtimeSocketPath())
  const state = resolve(deps.p.dir)
  return {
    enabled: talk?.enabled === true,
    ...(talk === undefined ? {} : { rootKey: talk.rootKey, owner: talk.owner, org: talk.org, team: talk.team }),
    custody: talk?.custody ?? DEFAULT_TALK_CUSTODY,
    paths: [
      { what: 'state', path: state, kind: 'dir' },
      { what: 'talk', path: resolve(deps.p.talk), kind: 'dir' },
      { what: 'config', path: resolve(configPath(deps.p.dir)), kind: 'file' },
      { what: 'socket', path: socket, kind: 'socket' },
      { what: 'socketDir', path: dirname(socket), kind: 'dir' },
    ],
  }
}
