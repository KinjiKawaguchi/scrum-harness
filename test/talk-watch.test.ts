import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseRuntime } from '../src/agency-runtime/config.ts'
import { writeShellPatterns } from '../src/cli-commands.ts'
import type { Config } from '../src/config.ts'
import { withHooks } from '../src/install.ts'
import { createMessage, readMessage, type StoredMessage } from '../src/talk/store.ts'
import { TALK_WATCH_MAX_MS, waitLooking, watchMaxMsOf, watchTimeoutSecondsOf, WATCH_MAX_MS } from '../src/talk/wait.ts'
import { paths, type Paths } from '../src/store.ts'
import { watchFor } from '../src/watch-role.ts'
import { bashActionReader } from '../src/adapters/github/action-reader.ts'
import { fakePorts } from './fake-ports.ts'
import { config as baseConfig } from './helpers.ts'
import { ed25519Signer } from './talk-fixture.ts'

const ID = '00112233445566778899aabbccddeeff'
const options = { maxMs: 3000, intervalMs: 20, sessionId: 'sid-1' }

const message = (changes: Partial<StoredMessage> = {}): StoredMessage => {
  const now = Date.now()
  return {
    id: ID, to: 'SWE1', participant: 'SWE1', team: 'app', text: 'Where are we?', at: new Date(now - 60_000).toISOString().replace(/\.\d+Z$/, 'Z'), expiresAt: new Date(now + 3_000_000).toISOString(),
    by: 'owner', byLabel: 'Alice', deviceId: 'phone', inReplyTo: null, definitionVersion: 3, state: 'queued', ...changes,
  }
}

describe('the watch that looks at the inbox', () => {
  let p: Paths
  let on: Config
  const key = ed25519Signer().publicKey
  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-talk-watch-')))
    on = { ...baseConfig, dispatch: undefined, runtime: parseRuntime({ talk: { enabled: true, rootKey: key, owner: 'owner' } }) } as Config
  })

  it('wakes a member that takes messages, with no dispatch, as soon as it starts when a message waits', async () => {
    createMessage(p.talk, message())
    const text = await watchFor(p, on, 'SWE1', options, fakePorts())
    assert.match(text ?? '', new RegExp(`^\\[Agency message ${ID}\\]`))
    assert.deepEqual([readMessage(p.talk, ID)?.state, readMessage(p.talk, ID)?.sessionId], ['delivered', 'sid-1'])
  })

  it('wakes it with a message that arrives while it waits, within the 2 seconds of its look', async () => {
    const waiting = watchFor(p, on, 'SWE1', options, fakePorts())
    setTimeout(() => createMessage(p.talk, message()), 200)
    const startedAt = Date.now()
    assert.match((await waiting) ?? '', new RegExp(ID))
    assert.ok(Date.now() - startedAt < 3000)
  })

  it('wakes the TechLead with a message before it does any board work', async () => {
    createMessage(p.talk, message({ participant: 'TechLead', to: 'TechLead' }))
    assert.match((await watchFor(p, on, 'TechLead', options, fakePorts())) ?? '', new RegExp(ID))
  })

  it('waits for nothing for a member of no messages, a session it does not know, a name outside the team, and while messages are off', async () => {
    createMessage(p.talk, message())
    assert.equal(await watchFor(p, on, 'SWE1', { maxMs: 100, intervalMs: 20 }, fakePorts()), null)
    assert.equal(await watchFor(p, on, 'someone', options, fakePorts()), null)
    assert.equal(await watchFor(p, { ...on, runtime: parseRuntime({}) } as Config, 'SWE1', { ...options, maxMs: 100 }, fakePorts()), null)
    assert.equal(readMessage(p.talk, ID)?.state, 'queued')
  })

  it('does not wake for a message of another member, and does not take it', async () => {
    createMessage(p.talk, message({ participant: 'SWE2', to: 'SWE2' }))
    assert.equal(await watchFor(p, on, 'SWE1', { ...options, maxMs: 150 }, fakePorts()), null)
    assert.equal(readMessage(p.talk, ID)?.state, 'queued')
  })

  it('looks every poll for as long as it waits, and returns what the inbox gives', async () => {
    let looks = 0
    const taken = await waitLooking(1000, () => (++looks === 3 ? 'text' : null), 10)
    assert.deepEqual([taken, looks], ['text', 3])
    assert.equal(await waitLooking(50, () => null, 10), null)
    assert.equal(await waitLooking(20, undefined), null)
  })
})

describe('how long a watch lives while messages are on', () => {
  const on = { ...baseConfig, runtime: parseRuntime({ talk: { enabled: true, rootKey: ed25519Signer().publicKey, owner: 'owner' } }) } as Config

  it('is 50 minutes as before, and hours with messages, and the hook timeout outlasts it', () => {
    assert.equal(watchMaxMsOf(baseConfig), WATCH_MAX_MS)
    assert.equal(watchMaxMsOf(on), TALK_WATCH_MAX_MS)
    assert.equal(watchTimeoutSecondsOf(baseConfig), 3100)
    assert.ok(watchTimeoutSecondsOf(on) * 1000 > TALK_WATCH_MAX_MS)
  })

  it('is written to the watch hooks of install and no other hook', () => {
    const settings = withHooks({}, '/bin/scrum', [], 28_900).hooks ?? {}
    const timeouts = Object.entries(settings).flatMap(([event, groups]) => groups.flatMap((group) => group.hooks.filter((hook) => hook.asyncRewake === true).map((hook) => [event, hook.timeout])))
    assert.deepEqual(timeouts, [['SessionStart', 28_900], ['Stop', 28_900]])
    assert.equal(settings.PostToolUse?.[0]?.hooks[0]?.timeout, 30)
  })

  it('starts a member\'s watch from the shell when messages are on, even with dispatch off', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-patterns-')))
    const off = { ...baseConfig, dispatch: undefined } as Config
    writeShellPatterns(p, off, bashActionReader(off))
    assert.equal(readFileSync(p.shellPatterns, 'utf8').split('\n')[2], '0')
    const messages = { ...off, runtime: on.runtime } as Config
    writeShellPatterns(p, messages, bashActionReader(messages))
    assert.equal(readFileSync(p.shellPatterns, 'utf8').split('\n')[2], '1')
  })
})
