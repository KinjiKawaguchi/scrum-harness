import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { parseRuntime } from '../src/agency-runtime/config.ts'
import { runRuntime, type RuntimeDeps } from '../src/agency-runtime/handle.ts'
import type { TalkSettings } from '../src/agency-runtime/types.ts'
import { configPath, type Config } from '../src/config.ts'
import { paths, type Paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as baseConfig, NOW } from './helpers.ts'
import { ed25519Signer } from './talk-fixture.ts'

describe('the talkSettings op', () => {
  let p: Paths
  const rootKey = ed25519Signer().publicKey
  const withRuntime = (runtime: unknown): Config => ({ ...baseConfig, runtime: parseRuntime(runtime) }) as Config
  const deps = (config: Config): RuntimeDeps => ({ p, config, now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined })
  const answer = (config: Config, op: string): { result?: unknown; error?: { status: number; message: string } } =>
    JSON.parse(runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op }), deps(config)).stdout)
  const ask = (config: Config): { result?: TalkSettings & Record<string, unknown>; error?: { status: number; message: string } } => answer(config, 'talkSettings') as ReturnType<typeof ask>
  const opsOf = (config: Config): readonly string[] => (answer(config, 'describe').result as { ops: readonly string[] }).ops
  const talk = { enabled: true, rootKey, owner: 'owner', org: 'acme', team: 'app' }

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-talk-settings-')))
  })

  it('is listed in describe whether or not messages are on, so that the check can ask while they are off', () => {
    for (const config of [withRuntime({}), withRuntime({ talk })]) assert.ok(opsOf(config).includes('talkSettings'))
  })

  it('says what is configured while messages are on: enabled, the pin, and the hardware custody that is the default', () => {
    const answer = ask(withRuntime({ talk })).result
    assert.deepEqual([answer?.enabled, answer?.rootKey, answer?.owner, answer?.org, answer?.team, answer?.custody], [true, rootKey, 'owner', 'acme', 'app', ['hardware']])
  })

  it('gives the custody that is configured, as it is', () => {
    assert.deepEqual(ask(withRuntime({ talk: { ...talk, custody: ['hardware', 'browser'] } })).result?.custody, ['hardware', 'browser'])
  })

  it('says that messages are off and still gives the pin that is set, so that the check can say why', () => {
    const answer = ask(withRuntime({ talk: { ...talk, enabled: false } })).result
    assert.deepEqual([answer?.enabled, answer?.rootKey, answer?.team], [false, rootKey, 'app'])
  })

  it('leaves the fields out when nothing is configured, and the same for a section of the wrong shape, which the configuration ignores', () => {
    for (const config of [withRuntime({}), withRuntime({ talk: { enabled: true, rootKey: 'not a key', owner: 'owner', org: 'acme', team: 'app' } }), withRuntime({ talk: { enabled: true, rootKey, owner: 'owner' } })]) {
      const answer = ask(config).result as Record<string, unknown>
      assert.equal(answer.enabled, false)
      for (const key of ['rootKey', 'owner', 'org', 'team']) assert.equal(key in answer, false, key)
      assert.deepEqual(answer.custody, ['hardware'])
    }
  })

  it('gives nothing but the fields it names, so that no secret of the configuration can reach the node', () => {
    const config = { ...withRuntime({ talk, label: 'App' }), ownerUser: '@alice', projectId: 'PVT_secret', scripts: { setStatus: 'set-status' } } as Config
    const answer = ask(config).result as Record<string, unknown>
    assert.deepEqual(Object.keys(answer).toSorted(), ['custody', 'enabled', 'org', 'owner', 'paths', 'rootKey', 'team'])
    const text = JSON.stringify(answer)
    for (const word of ['PVT_secret', '@alice', 'set-status', 'App']) assert.equal(text.includes(word), false, word)
    for (const one of answer.paths as Record<string, unknown>[]) assert.deepEqual(Object.keys(one).toSorted(), ['kind', 'path', 'what'])
  })

  it('gives the absolute paths the harness uses: the state directory, the store, the configuration, the socket and its directory', () => {
    const list = ask(withRuntime({ talk })).result?.paths ?? []
    assert.deepEqual(list.map((one) => [one.what, one.kind]), [['state', 'dir'], ['talk', 'dir'], ['config', 'file'], ['socket', 'socket'], ['socketDir', 'dir']])
    assert.ok(list.every((one) => isAbsolute(one.path)))
    const byWhat = Object.fromEntries(list.map((one) => [one.what, one.path]))
    assert.deepEqual([byWhat.state, byWhat.talk, byWhat.config], [p.dir, join(p.dir, 'talk'), configPath(p.dir)])
    assert.equal(byWhat.socketDir, dirname(byWhat.socket as string))
  })

  it('gives absolute paths even when the state directory or the socket was given relative, resolved against the harness\'s own working directory, not the node\'s', () => {
    const before = process.env.SCRUM_RUNTIME_SOCKET
    process.env.SCRUM_RUNTIME_SOCKET = 'run/rt.sock'
    const relative = paths('rel/state')
    try {
      const list = JSON.parse(runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'talkSettings' }), { ...deps(withRuntime({ talk })), p: relative }).stdout).result.paths as { what: string; path: string }[]
      const byWhat = Object.fromEntries(list.map((one) => [one.what, one.path]))
      assert.deepEqual(byWhat, {
        state: resolve('rel/state'), talk: resolve('rel/state/talk'), config: resolve('rel/state/config.json'), socket: resolve('run/rt.sock'), socketDir: resolve('run'),
      })
      assert.ok(list.every((one) => isAbsolute(one.path)))
    } finally {
      if (before === undefined) delete process.env.SCRUM_RUNTIME_SOCKET
      else process.env.SCRUM_RUNTIME_SOCKET = before
    }
  })

  it('follows SCRUM_RUNTIME_SOCKET for the socket and its directory', () => {
    const before = process.env.SCRUM_RUNTIME_SOCKET
    process.env.SCRUM_RUNTIME_SOCKET = '/run/scrum-test/rt.sock'
    try {
      const list = ask(withRuntime({ talk })).result?.paths ?? []
      assert.deepEqual(list.filter((one) => one.what.startsWith('socket')).map((one) => one.path), ['/run/scrum-test/rt.sock', '/run/scrum-test'])
    } finally {
      if (before === undefined) delete process.env.SCRUM_RUNTIME_SOCKET
      else process.env.SCRUM_RUNTIME_SOCKET = before
    }
  })

  it('does not change anything: asking makes no store and no file', () => {
    const before = readdirSync(p.dir)
    ask(withRuntime({ talk }))
    ask(withRuntime({}))
    assert.deepEqual(readdirSync(p.dir), before)
    assert.equal(existsSync(join(p.dir, 'talk')), false)
  })
})
