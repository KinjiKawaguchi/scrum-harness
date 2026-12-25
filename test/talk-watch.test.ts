import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseRuntime } from '../src/agency-runtime/config.ts'
import { writeShellPatterns } from '../src/cli-commands.ts'
import { configPath, parseConfig, type Config } from '../src/config.ts'
import { withHooks } from '../src/install.ts'
import { createMessage, readMessage } from '../src/talk/store.ts'
import { inboxFor } from '../src/talk/wait.ts'
import { runMessageWatch } from '../src/talk/watch.ts'
import { TALK_WATCH_MAX_MS, waitLooking, watchMaxMsOf, watchTimeoutSecondsOf, WATCH_MAX_MS } from '../src/talk/wait.ts'
import { paths, type Paths } from '../src/store.ts'
import { watchFor } from '../src/watch-role.ts'
import { bashActionReader } from '../src/adapters/github/action-reader.ts'
import { fakePorts } from './fake-ports.ts'
import { config as baseConfig } from './helpers.ts'
import { ed25519Signer, queue, stored, talkConfig, world, type World } from './talk-fixture.ts'

const ID = '00112233445566778899aabbccddeeff'
const options = { maxMs: 3000, intervalMs: 20, sessionId: 'sid-1' }

/** Seeds are signed now, relative to the real clock the watch reads. */
const fresh = (): string => new Date(Date.now() - 60_000).toISOString().replace(/\.\d+Z$/, 'Z')

describe('the watch that looks at the inbox', () => {
  let p: Paths
  let w: World
  let on: Config
  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-talk-watch-')))
    w = world()
    on = { ...talkConfig(baseConfig, w), dispatch: undefined } as Config
  })

  it('wakes a member that takes messages, with no dispatch, as soon as it starts when a message waits', async () => {
    queue(w, p.talk, [{ at: fresh() }])
    const text = await watchFor(p, on, 'SWE1', options, fakePorts())
    assert.match(text ?? '', new RegExp(`^\\[Agency message ${ID}\\]`))
    assert.deepEqual([readMessage(p.talk, ID)?.state, readMessage(p.talk, ID)?.sessionId], ['delivered', 'sid-1'])
  })

  it('wakes it with a message that arrives while it waits, within the 2 seconds of its look', async () => {
    const waiting = watchFor(p, on, 'SWE1', options, fakePorts())
    queue(w, p.talk, [])
    setTimeout(() => createMessage(p.talk, stored(w, { at: fresh() })), 200)
    const startedAt = Date.now()
    assert.match((await waiting) ?? '', new RegExp(ID))
    assert.ok(Date.now() - startedAt < 3000)
  })

  it('wakes the TechLead with a message before it does any board work', async () => {
    queue(w, p.talk, [{ to: 'TechLead', at: fresh() }])
    assert.match((await watchFor(p, on, 'TechLead', options, fakePorts())) ?? '', new RegExp(ID))
  })

  it('waits for nothing for a member of no messages, a session it does not know, a name outside the team, and while messages are off', async () => {
    queue(w, p.talk, [{ at: fresh() }])
    assert.equal(await watchFor(p, on, 'SWE1', { maxMs: 100, intervalMs: 20 }, fakePorts()), null)
    assert.equal(await watchFor(p, on, 'someone', options, fakePorts()), null)
    assert.equal(await watchFor(p, { ...on, runtime: parseRuntime({}) } as Config, 'SWE1', { ...options, maxMs: 100 }, fakePorts()), null)
    assert.equal(readMessage(p.talk, ID)?.state, 'queued')
  })

  it('does not wake for a message of another member, and does not take it', async () => {
    queue(w, p.talk, [{ to: 'SWE2', at: fresh() }])
    assert.equal(await watchFor(p, on, 'SWE1', { ...options, maxMs: 150 }, fakePorts()), null)
    assert.equal(readMessage(p.talk, ID)?.state, 'queued')
  })

  it('lets one message watch run for a member: while another process holds the lock a second returns at once and looks at nothing, and a dead owner\'s lock is taken over', async () => {
    // The lock is the pid lock the dispatch watch uses: a live process other than this one owns it.
    mkdirSync(join(p.dir, 'cache'), { recursive: true })
    writeFileSync(p.memberWatchLock('SWE1'), String(process.ppid))
    let looks = 0
    const startedAt = Date.now()
    assert.equal(await runMessageWatch(p, 'SWE1', { maxMs: 600, intervalMs: 50, inbox: () => (looks += 1, null) }), null)
    assert.ok(Date.now() - startedAt < 200, 'it returned at once')
    assert.equal(looks, 0)
    assert.equal(readFileSync(p.memberWatchLock('SWE1'), 'utf8'), String(process.ppid), 'the owner\'s lock was left alone')
    // A lock whose owner is gone is taken over, and let go when the watch ends.
    writeFileSync(p.memberWatchLock('SWE1'), '2147483646')
    await runMessageWatch(p, 'SWE1', { maxMs: 100, intervalMs: 50, inbox: () => (looks += 1, null) })
    assert.ok(looks > 0)
    assert.equal(existsSync(p.memberWatchLock('SWE1')), false)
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
  const on = talkConfig(baseConfig, world())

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
    writeShellPatterns(p, off, { actions: bashActionReader(off) })
    assert.equal(readFileSync(p.shellPatterns, 'utf8').split('\n')[2], '0')
    const messages = { ...off, runtime: on.runtime } as Config
    writeShellPatterns(p, messages, { actions: bashActionReader(messages) })
    assert.equal(readFileSync(p.shellPatterns, 'utf8').split('\n')[2], '1')
  })
})

describe('a watch that lives while the configuration changes', () => {
  const talkWith = (w: World, custody: readonly string[]) => ({ ...baseConfig, runtime: { talk: { enabled: true, rootKey: w.root.publicKey, owner: 'owner', org: 'acme', team: 'app', custody } } })

  it('checks the next message against the custody written since it started, and not the one it started with', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-talk-config-')))
    const w = world({ custody: 'browser' })
    const write = (custody: readonly string[]): Config => {
      writeFileSync(configPath(p.dir), JSON.stringify(talkWith(w, custody)))
      return parseConfig(JSON.parse(readFileSync(configPath(p.dir), 'utf8'))) as Config
    }
    const started = write(['hardware'])
    const inbox = inboxFor(p, started, 'SWE1', 'sid-1', null)
    assert.ok(inbox !== undefined)
    queue(w, p.talk, [{ at: fresh() }])
    assert.equal(inbox(), null)
    assert.deepEqual([readMessage(p.talk, ID)?.state, readMessage(p.talk, ID)?.refusedBecause], ['refused', 'custody'])

    const later = '00112233445566778899aabbccddee01'
    write(['hardware', 'browser'])
    // The file's time moves on by the clock of the filesystem; make sure the write counts as a change.
    const future = new Date(Date.now() + 5000)
    utimesSync(configPath(p.dir), future, future)
    createMessage(p.talk, stored(w, { id: later, at: fresh() }))
    assert.match(inbox() ?? '', new RegExp(later))
    assert.equal(readMessage(p.talk, later)?.state, 'delivered')
  })

  it('goes on with the last good configuration while the file cannot be read', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-talk-config-')))
    const w = world()
    writeFileSync(configPath(p.dir), JSON.stringify(talkWith(w, ['hardware'])))
    const started = parseConfig(JSON.parse(readFileSync(configPath(p.dir), 'utf8'))) as Config
    const inbox = inboxFor(p, started, 'SWE1', 'sid-1', null)
    writeFileSync(configPath(p.dir), '{ not json')
    const future = new Date(Date.now() + 5000)
    utimesSync(configPath(p.dir), future, future)
    queue(w, p.talk, [{ at: fresh() }])
    assert.match(inbox?.() ?? '', new RegExp(ID))
  })
})
