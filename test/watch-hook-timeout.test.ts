import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseRuntime } from '../src/agency-runtime/config.ts'
import { readWatchHookTimeouts } from '../src/adapters/claude-code/watch-hooks.ts'
import type { Config } from '../src/config.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { withHooks } from '../src/install.ts'
import { lintWatchHook } from '../src/members/watch-hook.ts'
import { paths } from '../src/store.ts'
import { watchTimeoutSecondsOf } from '../src/talk/wait.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'
import { talkConfig, world } from './talk-fixture.ts'

const SHORT = 3100
const LONG = 28_900
const BIN = '/opt/scrum/bin/scrum'
const on: Config = talkConfig(base, world())
const off: Config = { ...base, runtime: parseRuntime({}) } as Config

/** The timeouts of the `scrum watch` hooks of a settings object. */
const watchTimeouts = (settings: ReturnType<typeof withHooks>): readonly (number | undefined)[] =>
  Object.values(settings.hooks ?? {}).flatMap((groups) => groups.flatMap((group) => group.hooks.filter((hook) => hook.asyncRewake === true).map((hook) => hook.timeout)))

describe('scrum install does not lower the watch timeout another install raised', () => {
  it('property: the timeout written is the larger of the one asked for and the longest there already is', () => {
    for (const had of [undefined, 0, 100, SHORT, LONG, 50_000]) {
      for (const asked of [SHORT, LONG]) {
        const settings = had === undefined ? {} : withHooks({}, BIN, [], had)
        const written = watchTimeouts(withHooks(settings, BIN, [], asked))
        assert.deepEqual(written, [Math.max(asked, had ?? 0), Math.max(asked, had ?? 0)], `had ${had}, asked ${asked}`)
      }
    }
  })

  it('looks at the harness\'s own watch hooks only, from any checkout, and not at another program\'s timeout', () => {
    const others = { hooks: { Stop: [{ hooks: [{ type: 'command', command: '/x/other watch', asyncRewake: true, timeout: 90_000 }, { type: 'command', command: '/y/bin/scrum hook Stop', timeout: 90_000 }] }] } }
    assert.deepEqual(watchTimeouts(withHooks(others, BIN, [], SHORT)).filter((one) => one === SHORT).length, 2)
    const elsewhere = withHooks({}, '/other/checkout/bin/scrum', [], LONG)
    assert.deepEqual(watchTimeouts(withHooks(elsewhere, BIN, [], SHORT)), [LONG, LONG])
  })
})

describe('M-WATCH-HOOK-SHORT', () => {
  const found = (seconds: number | null) => [{ path: '/cfg/settings.json', seconds }]
  const rules = (config: Config, seconds: number | null) => lintWatchHook(found(seconds), config).map((one) => `${one.rule} ${one.severity} ${one.subject}`)

  it('property: raised, medium, when the team takes messages and the timeout is below the watch\'s, whatever it is', () => {
    const needed = watchTimeoutSecondsOf(on)
    assert.equal(needed, LONG)
    for (const seconds of [null, 0, 60, SHORT, needed - 1]) assert.deepEqual(rules(on, seconds), ['M-WATCH-HOOK-SHORT medium /cfg/settings.json'], String(seconds))
    for (const seconds of [needed, needed + 1, 100_000]) assert.deepEqual(rules(on, seconds), [], String(seconds))
  })

  it('is never raised while messages are off, whatever the timeout', () => {
    for (const seconds of [null, 0, SHORT, LONG]) assert.deepEqual(rules(off, seconds), [], String(seconds))
  })

  it('names the file, both times and the install that fixes it, once for each file', () => {
    const [finding, ...rest] = lintWatchHook([{ path: '/cfg/a/settings.json', seconds: SHORT }, { path: '/cfg/b/settings.json', seconds: LONG }, { path: '/cfg/c/settings.json', seconds: null }], on)
    assert.equal(rest.length, 1)
    assert.match(finding?.message ?? '', new RegExp(`/cfg/a/settings.json ends after ${SHORT} s.*${LONG} s`))
    assert.equal(finding?.fix, `Run scrum install --dir /cfg/a (it writes the timeout of ${LONG} s, and never lowers one that is longer)`)
  })
})

describe('reading the settings files, and the finding through lint', () => {
  const settingsAt = (name: string, contents: unknown): string => {
    const dir = mkdtempSync(join(tmpdir(), 'scrum-watch-hook-'))
    mkdirSync(join(dir, name), { recursive: true })
    const path = join(dir, name, 'settings.json')
    writeFileSync(path, typeof contents === 'string' ? contents : JSON.stringify(contents))
    return path
  }

  it('reads the shortest timeout of the watch hooks, null for one without, and leaves out a file that is missing, unreadable or without a watch hook', () => {
    const two = settingsAt('two', { hooks: { SessionStart: [{ hooks: [{ command: `${BIN} watch`, timeout: 5000 }] }], Stop: [{ hooks: [{ command: `${BIN} watch`, timeout: 3100 }] }] } })
    const none = settingsAt('none', { hooks: { Stop: [{ hooks: [{ command: `${BIN} hook Stop`, timeout: 15 }] }] } })
    const missing = settingsAt('missing', '{}').replace('settings.json', 'nothing.json')
    const broken = settingsAt('broken', '{ not json')
    const without = settingsAt('without', { hooks: { Stop: [{ hooks: [{ command: `${BIN} watch` }] }] } })
    const foreign = settingsAt('foreign', { hooks: { Stop: [{ hooks: [{ command: '/x/other watch', timeout: 60 }] }] } })
    assert.deepEqual(readWatchHookTimeouts([two, none, missing, broken, without, foreign]), [{ path: two, seconds: 3100 }, { path: without, seconds: null }])
  })

  it('reaches lint from the session port, for a team that takes messages and not for one that does not', () => {
    const path = settingsAt('lint', withHooks({}, BIN, [], SHORT))
    const state = paths(mkdtempSync(join(tmpdir(), 'scrum-watch-hook-state-')))
    const sessions = { ...fakePorts().sessions, watchHookTimeouts: () => readWatchHookTimeouts([path]) }
    const find = (config: Config) => lintAll(loadContext(state, config, NOW, sessions)).active.filter((one) => one.rule === 'M-WATCH-HOOK-SHORT').map((one) => one.subject)
    assert.deepEqual(find(on), [path])
    assert.deepEqual(find(off), [])
    assert.deepEqual(lintAll(loadContext(state, on, NOW, fakePorts().sessions)).active.filter((one) => one.rule === 'M-WATCH-HOOK-SHORT'), [])
  })
})
