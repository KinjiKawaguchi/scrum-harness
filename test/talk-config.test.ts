import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_TALK_CUSTODY, parseRuntime, talkOf } from '../src/agency-runtime/config.ts'
import type { Config } from '../src/config.ts'
import { ed25519Signer, p256Signer } from './talk-fixture.ts'

const withRuntime = (runtime: unknown): Config => ({ runtime: parseRuntime(runtime) }) as unknown as Config

describe('the messages configuration of the runtime', () => {
  const rootKey = ed25519Signer().publicKey

  it('is off when there is no talk section, and when it is not enabled', () => {
    assert.equal(talkOf(withRuntime({})), null)
    assert.equal(talkOf(withRuntime({ talk: { enabled: false, rootKey, owner: 'owner', org: 'acme', team: 'app' } })), null)
  })

  it('is on with the pin, and lists hardware custody only unless the configuration says more', () => {
    assert.deepEqual(talkOf(withRuntime({ talk: { enabled: true, rootKey, owner: 'owner', org: 'acme', team: 'app' } })), { enabled: true, rootKey, owner: 'owner', org: 'acme', team: 'app' })
    assert.deepEqual(DEFAULT_TALK_CUSTODY, ['hardware'])
    assert.deepEqual(talkOf(withRuntime({ talk: { enabled: true, rootKey, owner: 'owner', org: 'acme', team: 'app', custody: ['hardware', 'browser'] } }))?.custody, ['hardware', 'browser'])
  })

  it('stays off without the org or the team, for a pin that is not a root key, an owner, an org or a team that is not an id, or a custody it does not know, so a mistake never turns messages on', () => {
    for (const talk of [
      { enabled: true, owner: 'owner' },
      { enabled: true, rootKey: 'not a key', owner: 'owner' },
      { enabled: true, rootKey: p256Signer().publicKey, owner: 'owner' },
      { enabled: true, rootKey, owner: 'Owner', org: 'acme', team: 'app' },
      { enabled: true, rootKey, owner: 'owner' },
      { enabled: true, rootKey, owner: 'owner', team: 'app' },
      { enabled: true, rootKey, owner: 'owner', org: 'acme' },
      { enabled: true, rootKey, owner: 'owner', org: 'Acme Inc', team: 'app' },
      { enabled: true, rootKey, owner: 'owner', org: 'acme', team: 'App Team' },
      { enabled: true, rootKey, owner: 'owner', org: 'acme', team: 'app', custody: ['file'] },
      { enabled: true, rootKey, owner: 'owner', org: 'acme', team: 'app', custody: [] },
      { enabled: 'yes', rootKey, owner: 'owner', org: 'acme', team: 'app' },
    ])
      assert.equal(talkOf(withRuntime({ talk })), null, JSON.stringify(talk))
  })

  it('does not change what the rest of the runtime section reads', () => {
    assert.deepEqual(parseRuntime({ label: 'App', talk: { enabled: true, rootKey, owner: 'owner', org: 'acme', team: 'app' } }), { label: 'App', talk: { enabled: true, rootKey, owner: 'owner', org: 'acme', team: 'app' } })
  })
})
