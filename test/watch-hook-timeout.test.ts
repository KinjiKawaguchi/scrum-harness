import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseRuntime } from '../src/agency-runtime/config.ts'
import { claudeCodeSessions } from '../src/adapters/claude-code/sessions.ts'
import { readWatchHookTimeouts } from '../src/adapters/claude-code/watch-hooks.ts'
import { teamNamesOf, type Config } from '../src/config.ts'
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
  const MEMBER = teamNamesOf(on)[0] as string
  const found = (seconds: number | null, sessions: readonly string[] | null = [MEMBER]) => [{ path: '/cfg/settings.json', seconds, sessions }]
  const rules = (config: Config, list: ReturnType<typeof found>) => lintWatchHook(list, config).map((one) => `${one.rule} ${one.severity} ${one.subject}`)

  it('property: raised, medium, when the team takes messages and the timeout is below the watch\'s, whatever it is', () => {
    const needed = watchTimeoutSecondsOf(on)
    assert.equal(needed, LONG)
    for (const seconds of [null, 0, 60, SHORT, needed - 1]) assert.deepEqual(rules(on, found(seconds)), ['M-WATCH-HOOK-SHORT medium /cfg/settings.json'], String(seconds))
    for (const seconds of [needed, needed + 1, 100_000]) assert.deepEqual(rules(on, found(seconds)), [], String(seconds))
  })

  it('is never raised while messages are off, whatever the timeout, and says nothing when no settings file holds a watch hook', () => {
    for (const seconds of [null, 0, SHORT, LONG]) assert.deepEqual(rules(off, found(seconds)), [], String(seconds))
    assert.deepEqual(rules(on, []), [])
  })

  it('looks only at the directories a member of the team runs under: another login\'s short timeout is not the team\'s', () => {
    const list = [
      { path: '/other-login/settings.json', seconds: SHORT, sessions: ['Stranger'] },
      { path: '/team/settings.json', seconds: SHORT, sessions: ['Stranger', MEMBER] },
      { path: '/team-fine/settings.json', seconds: LONG, sessions: [MEMBER] },
    ]
    assert.deepEqual(rules(on, list), ['M-WATCH-HOOK-SHORT medium /team/settings.json'])
    const both = [{ path: '/a/settings.json', seconds: SHORT, sessions: [MEMBER] }, { path: '/b/settings.json', seconds: null, sessions: [MEMBER] }]
    assert.deepEqual(rules(on, both), ['M-WATCH-HOOK-SHORT medium /a/settings.json', 'M-WATCH-HOOK-SHORT medium /b/settings.json'])
  })

  it('says which directory is not known, low, and does not guess, when no member runs under a known directory or the sessions cannot be placed', () => {
    const strangers = [{ path: '/cfg/a/settings.json', seconds: SHORT, sessions: ['Stranger'] }]
    assert.deepEqual(rules(on, strangers), ['M-WATCH-HOOK-UNKNOWN low team'])
    assert.deepEqual(rules(on, found(SHORT, [])), ['M-WATCH-HOOK-UNKNOWN low team'])
    assert.deepEqual(rules(on, found(SHORT, null)), ['M-WATCH-HOOK-UNKNOWN low team'])
    assert.match(lintWatchHook(strangers, on)[0]?.message ?? '', /no live session of a member.*\/cfg\/a/)
    assert.match(lintWatchHook(found(SHORT, null), on)[0]?.message ?? '', /not paired/)
    assert.deepEqual(rules(off, strangers), [])
  })

  it('names the file, both times and the install that fixes it, once for each file', () => {
    const [finding, ...rest] = lintWatchHook([{ path: '/cfg/a/settings.json', seconds: SHORT, sessions: [MEMBER] }, { path: '/cfg/b/settings.json', seconds: LONG, sessions: [MEMBER] }, { path: '/cfg/c/settings.json', seconds: null, sessions: [MEMBER] }], on)
    assert.equal(rest.length, 1)
    assert.match(finding?.message ?? '', new RegExp(`/cfg/a/settings.json, which a member of the team runs under, ends after ${SHORT} s.*${LONG} s`))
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
    assert.deepEqual(readWatchHookTimeouts([two, none, missing, broken, without, foreign]), [{ path: two, seconds: 3100, sessions: null }, { path: without, seconds: null, sessions: null }])
    assert.deepEqual(readWatchHookTimeouts([two, without], (index) => [`s${index}`]).map((one) => one.sessions), [['s0'], ['s1']])
  })

  /** A Claude Code configuration directory with a settings file holding the watch hook at `seconds`, and the record of a live session of each name. */
  const directory = (seconds: number, names: readonly string[]): { readonly sessions: string; readonly settings: string } => {
    const root = mkdtempSync(join(tmpdir(), 'scrum-watch-hook-dir-'))
    mkdirSync(join(root, 'sessions'))
    names.forEach((name, index) => writeFileSync(join(root, 'sessions', `${process.pid}-${index}.json`), JSON.stringify({ pid: process.pid, sessionId: `sid-${name}`, name, status: 'idle', statusUpdatedAt: Date.now() })))
    writeFileSync(join(root, 'settings.json'), JSON.stringify(withHooks({}, BIN, [], seconds)))
    return { sessions: join(root, 'sessions'), settings: join(root, 'settings.json') }
  }

  it('finds the live sessions under each directory through the sessions adapter, and not their pairing when the lists differ', () => {
    const member = teamNamesOf(on)[0] as string
    const a = directory(SHORT, [member])
    const b = directory(SHORT, ['Stranger'])
    // A record whose process is gone does not count as a session that runs there.
    writeFileSync(join(b.sessions, 'dead.json'), JSON.stringify({ pid: 2_147_483_000, sessionId: 'sid-dead', name: member, status: 'idle', statusUpdatedAt: Date.now() }))
    const found = claudeCodeSessions([a.sessions, b.sessions], [], [a.settings, b.settings]).watchHookTimeouts?.()
    assert.deepEqual(found?.map((one) => [one.path, one.sessions]), [[a.settings, [member]], [b.settings, ['Stranger']]])
    const unpaired = claudeCodeSessions([a.sessions], [], [a.settings, b.settings]).watchHookTimeouts?.()
    assert.deepEqual(unpaired?.map((one) => one.sessions), [null, null])
  })

  it('reaches lint from the session port: the directory a member runs under, not another login\'s, and nothing while messages are off', () => {
    const member = teamNamesOf(on)[0] as string
    const team = directory(SHORT, [member])
    const other = directory(SHORT, ['Stranger'])
    const state = paths(mkdtempSync(join(tmpdir(), 'scrum-watch-hook-state-')))
    const sessions = claudeCodeSessions([team.sessions, other.sessions], [], [team.settings, other.settings])
    const find = (config: Config, from = sessions) => lintAll(loadContext(state, config, NOW, from)).active.filter((one) => one.rule.startsWith('M-WATCH-HOOK')).map((one) => `${one.rule} ${one.subject}`)
    assert.deepEqual(find(on), [`M-WATCH-HOOK-SHORT ${team.settings}`])
    assert.deepEqual(find(off), [])
    assert.deepEqual(find(on, fakePorts().sessions), [])
    const onlyOther = claudeCodeSessions([other.sessions], [], [other.settings])
    assert.deepEqual(find(on, onlyOther), ['M-WATCH-HOOK-UNKNOWN team'])
  })
})
