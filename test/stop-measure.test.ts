import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Config } from '../src/config.ts'
import { handleHook, type HookDeps } from '../src/hooks/handlers.ts'
import { noteStopMeasure, stopMeasurePath, type StopMeasure } from '../src/hooks/stop-measure.ts'
import { paths, type Paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as baseConfig } from './helpers.ts'
import { NOW, queue, talkConfig, world, type World } from './talk-fixture.ts'

type Reader = (session: { readonly since?: Date }) => string | null

describe('the measurement at a real member\'s first Stop after a delivered message', () => {
  let p: Paths
  let w: World
  let config: Config
  let reads: number
  const deps = (name: string, lastReply: Reader | undefined, extra: Partial<HookDeps> = {}): HookDeps => ({
    p, config, now: NOW, identity: { sessionId: `sid-${name}`, name, pid: null },
    ports: { actions: fakePorts().actions, code: fakePorts().code, sessions: fakePorts().sessions, ...(lastReply === undefined ? {} : { transcripts: { ...fakePorts().transcripts, lastReply: (session: { readonly since?: Date }) => (reads += 1, lastReply(session)) } }) },
    spawnRefresh: () => undefined, spawnMoveRefused: () => undefined, spawnCheckpoint: () => undefined, ...extra,
  })
  const measured = (member = 'SWE1'): StopMeasure => JSON.parse(readFileSync(stopMeasurePath(p.talk, member), 'utf8')) as StopMeasure
  const deliver = (member = 'SWE1') => handleHook('UserPromptSubmit', {}, deps(member, undefined))
  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-stop-measure-')))
    w = world()
    config = talkConfig(baseConfig, w)
    reads = 0
    queue(w, p.talk)
  })

  it('records that the payload has the field, which keys it has, and that the transcript was there at once', () => {
    deliver()
    handleHook('Stop', { session_id: 'sid-SWE1', last_assistant_message: 'From the payload.', stop_hook_active: false }, deps('SWE1', () => 'From the transcript.'))
    assert.deepEqual(measured(), { member: 'SWE1', product: 'claude-code', measuredAt: NOW.toISOString(), payloadHasLastMessage: true, payloadKeys: ['session_id', 'last_assistant_message', 'stop_hook_active'], transcriptReadyAfterMs: 0, waitedMs: 0 })
  })

  it('records that the payload has no field, and that the transcript was there at once', () => {
    deliver()
    handleHook('Stop', { session_id: 'sid-SWE1' }, deps('SWE1', () => 'The page is done.'))
    const note = measured()
    assert.deepEqual([note.payloadHasLastMessage, note.payloadKeys, note.transcriptReadyAfterMs], [false, ['session_id'], 0])
  })

  it('records how long the transcript took when its last line was not written at the start of the hook', () => {
    deliver()
    handleHook('Stop', {}, deps('SWE1', () => (reads >= 2 ? 'Written by now.' : null)))
    assert.deepEqual([measured().transcriptReadyAfterMs, measured().waitedMs], [400, 400])
  })

  it('records that it was not written within the wait, which is the case that needs a longer wait', () => {
    deliver()
    handleHook('Stop', {}, deps('SWE1', () => null))
    assert.deepEqual([measured().transcriptReadyAfterMs, measured().waitedMs], [null, 2000])
  })

  it('names the product of a Codex member', () => {
    config = { ...config, launch: { tmuxSession: 't', defaults: {}, members: { SWE1: { product: 'codex' } }, ignoreWindows: [] } }
    deliver()
    handleHook('Stop', {}, deps('SWE1', () => 'Done.'))
    assert.equal(measured().product, 'codex')
  })

  it('is made once for a member, and after it a payload with the field no longer reads the transcript', () => {
    deliver()
    handleHook('Stop', { last_assistant_message: 'One.' }, deps('SWE1', () => 'x'))
    const first = measured()
    queue(w, p.talk, [{ id: '00112233445566778899aabbccddee02' }])
    deliver()
    reads = 0
    handleHook('Stop', {}, deps('SWE1', () => null, { now: new Date(NOW.getTime() + 60_000) }))
    assert.deepEqual(measured(), first)
    queue(w, p.talk, [{ id: '00112233445566778899aabbccddee03' }])
    deliver()
    reads = 0
    handleHook('Stop', { last_assistant_message: 'Two.' }, deps('SWE1', () => 'x'))
    assert.equal(reads, 0)
  })

  it('is claimed by the first of two Stop hooks of a member that both found no file: the later one does not replace it', () => {
    deliver()
    // The first hook is reading the transcript when the second finishes: its reader writes the note of the other process before this hook writes its own.
    const other = { member: 'SWE1', product: 'codex' as const, measuredAt: '2026-11-29T11:59:59.000Z', payloadHasLastMessage: false, payloadKeys: ['other'], transcriptReadyAfterMs: 400, waitedMs: 400 }
    handleHook('Stop', { session_id: 'sid-SWE1' }, deps('SWE1', () => {
      if (!existsSync(stopMeasurePath(p.talk, 'SWE1'))) noteStopMeasure(p.talk, other)
      return 'The page is done.'
    }))
    assert.deepEqual(measured(), other)
    assert.deepEqual(readdirSync(p.talk).filter((name) => name.startsWith('stop-measure')), ['stop-measure-SWE1.json'])
  })

  it('writes a whole file once, and leaves no file aside, whoever asks again', () => {
    const first = { member: 'SWE1', product: 'claude-code' as const, measuredAt: NOW.toISOString(), payloadHasLastMessage: true, payloadKeys: ['a'], transcriptReadyAfterMs: 0, waitedMs: 0 }
    noteStopMeasure(p.talk, first)
    noteStopMeasure(p.talk, { ...first, payloadHasLastMessage: false, payloadKeys: ['b'] })
    assert.deepEqual(measured(), first)
    assert.deepEqual(readdirSync(p.talk).filter((name) => name.startsWith('stop-measure')), ['stop-measure-SWE1.json'])
  })

  it('holds no text: not the reply, not the payload\'s values', () => {
    deliver()
    handleHook('Stop', { last_assistant_message: 'SECRET-REPLY-TEXT', cwd: '/secret/place' }, deps('SWE1', () => 'SECRET-TRANSCRIPT-TEXT'))
    const text = readFileSync(stopMeasurePath(p.talk, 'SWE1'), 'utf8')
    for (const value of ['SECRET-REPLY-TEXT', 'SECRET-TRANSCRIPT-TEXT', '/secret/place']) assert.equal(text.includes(value), false, value)
    assert.deepEqual(measured().payloadKeys, ['last_assistant_message', 'cwd'])
  })

  it('is not made at a Stop that no message started, for a member that has no reader, or at the lead\'s check of its chat', () => {
    handleHook('Stop', { last_assistant_message: 'unprompted' }, deps('SWE1', () => 'x'))
    assert.equal(existsSync(stopMeasurePath(p.talk, 'SWE1')), false)
    deliver()
    handleHook('Stop', {}, deps('SWE1', undefined))
    assert.equal(existsSync(stopMeasurePath(p.talk, 'SWE1')), false)
    const lead = baseConfig.techlead
    handleHook('Stop', { last_assistant_message: 'Please decide between A and B.' }, deps(lead, () => 'x'))
    assert.deepEqual(readdirSync(p.talk).filter((name) => name.startsWith('stop-measure')), [])
  })
})
