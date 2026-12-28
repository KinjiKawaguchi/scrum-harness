import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { standingHooks } from '../src/hooks-standing.ts'
import { withHooks, withoutHooks } from '../src/install.ts'

const BIN = '/work/a/bin/scrum'
const TOOLS = ['mcp__tracker__.*']

type Entry = { type?: string; command?: string; timeout?: unknown; onFailure?: string; asyncRewake?: boolean; [name: string]: unknown }
type Group = { matcher?: string; hooks: Entry[] }
type Settings = { hooks: Record<string, Group[]>; [name: string]: unknown }

/** What an install writes into the settings, as a copy that a row may change. */
const installed = (before: object = {}, bin = BIN, tools: readonly string[] = TOOLS): Settings => JSON.parse(JSON.stringify(withHooks(before as never, bin, tools))) as Settings
const guardOf = (settings: Settings): Entry => settings.hooks.PreToolUse?.at(-1)?.hooks[0] as Entry
const gapsOf = (settings: unknown): readonly string[] => standingHooks(settings, TOOLS).gaps.map((gap) => `${gap.kind}: ${gap.what}`)
/** The gaps after one change of what an install wrote. */
const after = (change: (settings: Settings) => void): readonly string[] => {
  const settings = installed()
  change(settings)
  return gapsOf(settings)
}

/** A sequence of numbers from a seed, so that a failing case can be run again. */
function numbers(seed: number): (below: number) => number {
  let state = seed
  return (below) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0
    return (state >>> 8) % below
  }
}

const EVENTS = ['SessionStart', 'PreToolUse', 'Stop', 'PreCompact', 'Notification']
const MATCHERS = [undefined, '', 'Bash', 'Edit|Write', '.*', 'mcp__tracker__.*']
const COMMANDS = ['~/.claude/hooks/mine.sh', 'echo done', '/old/bin/scrum hook PreToolUse', '/old/bin/scrum watch', '/x/other watch', '/x/bin/scrum hook Unknown']

/** Settings of a person before an install: hooks of their own and of an earlier install, in any event. */
function anySettings(next: (below: number) => number): object {
  const hook = (): Entry => ({ type: 'command', command: COMMANDS[next(COMMANDS.length)] as string, ...(next(2) === 0 ? {} : { timeout: next(100) }) })
  const group = (): object => {
    const matcher = MATCHERS[next(MATCHERS.length)]
    return { ...(matcher === undefined ? {} : { matcher }), hooks: Array.from({ length: 1 + next(3) }, hook) }
  }
  const hooks = Object.fromEntries(Array.from({ length: next(4) }, () => [EVENTS[next(EVENTS.length)] as string, Array.from({ length: next(3) }, group)]))
  return { ...(next(2) === 0 ? {} : { model: 'opus' }), ...(next(2) === 0 ? {} : { env: { EDITOR: 'vi' } }), ...(next(4) === 0 ? {} : { hooks }) }
}

describe('the hooks that stand in a settings file, compared with what an install writes', () => {
  it('property: what an install writes into any settings has no gap, and runs from the checkout of that install', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const settings = installed(anySettings(numbers(seed)))
      assert.deepEqual(gapsOf(settings), [], `seed ${seed}`)
      assert.equal(standingHooks(settings, TOOLS).bins.includes(BIN), true, `seed ${seed}`)
    }
  })

  it('property: with any one hook of the install taken out or changed, or a deciding name in `env`, there is a gap', () => {
    const changes: readonly ((entry: Entry) => Entry | null)[] = [
      () => null,
      (entry) => ({ ...entry, command: `true ${entry.command}` }),
      (entry) => ({ ...entry, command: `${entry.command} ` }),
      (entry) => ({ ...entry, type: 'prompt' }),
      (entry) => ({ ...entry, async: true }),
      (entry) => ({ ...entry, if: 'Bash(git *)' }),
      (entry) => ({ ...entry, asyncRewake: entry.asyncRewake !== true }),
    ]
    let judged = 0
    for (const [event, groups] of Object.entries(installed().hooks)) {
      for (const [at, group] of groups.entries()) {
        for (const place of group.hooks.keys()) {
          for (const change of changes) {
            const settings = installed()
            const hooks = settings.hooks[event]?.[at]?.hooks as Entry[]
            const next = change(hooks[place] as Entry)
            hooks.splice(place, 1, ...(next === null ? [] : [next]))
            assert.equal(gapsOf(settings).length, 1, `${event} ${place} ${change}`)
            judged += 1
          }
        }
      }
    }
    assert.equal(judged, 10 * changes.length)
    for (const name of ['PATH', 'HOME', 'SHELL', 'ZDOTDIR', 'BASH_ENV', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'CLAUDE_CODE_SHELL', 'CLAUDE_CODE_SHELL_PREFIX', 'NODE_OPTIONS', 'NODE_PATH', 'NODE_ENVIRONMENT', 'SCRUM_STATE_DIR', 'SCRUM_NAME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME']) {
      assert.deepEqual(gapsOf({ ...installed(), env: { EDITOR: 'vi', [name]: 'a value' } }), [`emptied: ${name}`])
    }
  })

  it('tells the deciding names of `env` alone, and never a value', () => {
    assert.deepEqual(gapsOf({ ...installed(), env: { EDITOR: 'vi', MY_PATH: '/x', XNODE_OPTIONS: 'y', NODE_ENV: 'test', NODE_EXTRA_CA_CERTS: '/x.pem', HOMEPAGE: 'z', SHELLS: 'z', OLD_X: 'z', API_KEY: 'secret' } }), [])
    assert.doesNotMatch(JSON.stringify(standingHooks({ ...installed(), env: { PATH: '/secret/place' } }, TOOLS)), /secret/)
  })

  it('passes on no more of a name in the file than a name has', () => {
    assert.deepEqual(gapsOf({ ...installed(), env: { [`SCRUM_${'x'.repeat(60)}`]: '1' } }), [`emptied: SCRUM_${'x'.repeat(34)}`])
    const labelOf = (event: string): string | undefined => standingHooks({ hooks: { [event]: [{ hooks: [{ type: 'command', command: '~/mine.sh' }] }] } }, TOOLS).others[0]?.label
    assert.equal(labelOf('x'.repeat(40)), `a hook of ${'x'.repeat(40)}`)
    for (const event of ['x'.repeat(41), 'Stop now', 'Stop\nrun this', 'Stop1', '']) assert.equal(labelOf(event), 'a hook of an event with no name of that form', event)
  })

  it('names the hook that is gone by its event, and the watch by its own', () => {
    assert.deepEqual(after((settings) => delete settings.hooks.PreToolUse), ['gone: the hook of PreToolUse'])
    assert.deepEqual(after((settings) => settings.hooks.Stop?.[0]?.hooks.pop()), ['gone: the watch of Stop'])
    assert.equal(gapsOf({}).length, 10)
    assert.equal(gapsOf({ hooks: 'none' }).length, 10)
    assert.equal(gapsOf({ hooks: { PreToolUse: [null, { hooks: 'none' }, { hooks: [null] }] } }).length, 10)
  })

  it('takes a hook under another event for no hook', () => {
    assert.deepEqual(after((settings) => { settings.hooks.PostToolUse = [...(settings.hooks.PostToolUse ?? []), ...(settings.hooks.PreToolUse ?? [])]; delete settings.hooks.PreToolUse }), ['gone: the hook of PreToolUse'])
  })

  it('wants the guard to refuse when it fails, and no shorter time for any hook', () => {
    assert.deepEqual(after((settings) => delete guardOf(settings).onFailure), ['gone: the hook of PreToolUse'])
    assert.deepEqual(after((settings) => { guardOf(settings).onFailure = 'continue' }), ['gone: the hook of PreToolUse'])
    for (const timeout of [9, 0, -1, '10', null]) assert.deepEqual(after((settings) => { guardOf(settings).timeout = timeout }), ['gone: the hook of PreToolUse'], String(timeout))
    for (const timeout of [10, 600]) assert.deepEqual(after((settings) => { guardOf(settings).timeout = timeout }), [], String(timeout))
    // With no time of its own a hook has the program's, which is longer than any an install writes but the watch's.
    assert.deepEqual(after((settings) => delete guardOf(settings).timeout), [])
  })

  it('leaves the time of the watch to its own finding', () => {
    assert.deepEqual(after((settings) => { (settings.hooks.Stop?.[0]?.hooks[1] as Entry).timeout = 60 }), [])
  })

  it('wants each tool that the install names, in one group or in several, and takes a matcher of all tools for more', () => {
    const matched = (...matchers: (string | undefined)[]) => after((settings) => { const guard = guardOf(settings); settings.hooks.PreToolUse = matchers.map((matcher) => ({ ...(matcher === undefined ? {} : { matcher }), hooks: [guard] })) })
    const all = installed().hooks.PreToolUse?.[0]?.matcher as string
    assert.deepEqual(matched(all), [])
    for (const tool of all.split('|')) assert.deepEqual(matched(all.split('|').filter((one) => one !== tool).join('|')), ['gone: the hook of PreToolUse'], tool)
    assert.deepEqual(matched('Bash|Edit|Write|MultiEdit', 'NotebookEdit|Read|Grep|Glob|mcp__tracker__.*'), [])
    for (const matcher of [undefined, '', '*', '.*']) assert.deepEqual(matched(matcher), [], String(matcher))
    // With another sign in it a matcher may hold each name and reach none, and so does one that is no pattern as a whole.
    for (const matcher of [`(?!)(|${all}|)`, `${all}|(`, `${all}|[`, `${all}|*x`, `${all}|x**`, `^${all}$`, all.replaceAll('|', ' | '), `${all}|`]) assert.deepEqual(matched(matcher), ['gone: the hook of PreToolUse'], matcher)
    // What is no text names no tool.
    for (const matcher of [null, 0, true, [all], { all }]) assert.deepEqual(matched(matcher as never), ['gone: the hook of PreToolUse'], JSON.stringify(matcher))
    assert.deepEqual(matched(`mcp__other__.*|${all}|Task`), [])
    // A tool that the team configured and another team's install did not write.
    assert.deepEqual(gapsOf(installed({}, BIN, [])), ['gone: the hook of PreToolUse'])
  })

  it('stand for two teams that share the file and give the guard different tools, whichever installs last', () => {
    const [a, b] = [['mcp__tracker__.*'], ['mcp__board__.*', 'mcp__chat__send']]
    const both = installed(installed({}, BIN, a), BIN, b)
    const again = installed(both, BIN, a)
    for (const settings of [both, again]) for (const tools of [a, b]) assert.deepEqual(standingHooks(settings, tools).gaps, [])
    assert.deepEqual((again.hooks.PreToolUse?.[0]?.matcher ?? '').split('|').slice(-3), ['mcp__tracker__.*', 'mcp__board__.*', 'mcp__chat__send'])
    // It goes with an uninstall, after which the next install writes its own.
    const anew = JSON.parse(JSON.stringify(withHooks(withoutHooks(again as never), BIN, b))) as Settings
    assert.deepEqual([standingHooks(anew, a).gaps.length, standingHooks(anew, b).gaps.length], [1, 0])
    // A tool of a person's own hook is none of the guard's, and neither is a piece that is no name.
    const mine = { PreToolUse: [{ matcher: 'Task', hooks: [{ type: 'command', command: '~/mine.sh' }] }, { matcher: '(Bash|*x|Edit)', hooks: [{ type: 'command', command: `${BIN} hook PreToolUse` }] }] }
    assert.equal(installed({ hooks: mine }, BIN, a).hooks.PreToolUse?.at(-1)?.matcher, installed({}, BIN, a).hooks.PreToolUse?.[0]?.matcher)
  })

  it('is mended by an install where a piece of the matcher is no pattern, and keeps the good piece beside it', () => {
    for (const broken of ['x**', 'x.**', '(', '*', '']) {
      const settings = installed({}, BIN, [])
      const [group] = settings.hooks.PreToolUse as Group[]
      settings.hooks.PreToolUse = [{ ...group as Group, matcher: `${group?.matcher}|${broken}|2nd__tool|mcp__board__.*` }]
      assert.deepEqual(standingHooks(settings, []).gaps.length, 1, broken)
      const next = installed(settings, BIN, [])
      assert.equal(next.hooks.PreToolUse?.[0]?.matcher, `${group?.matcher}|2nd__tool|mcp__board__.*`, broken)
      assert.deepEqual(standingHooks(next, ['mcp__board__.*']).gaps, [], broken)
    }
  })

  it('wants no matcher where the install writes none', () => {
    assert.deepEqual(after((settings) => { (settings.hooks.PostToolUse?.[0] as Group).matcher = 'Bash' }), ['gone: the hook of PostToolUse'])
  })

  it('takes a file that switches every hook off for one with a gap, whatever stands in it', () => {
    assert.deepEqual(gapsOf({ ...installed(), disableAllHooks: true }), ['gone: every hook (`disableAllHooks`)'])
    assert.deepEqual(gapsOf({ ...installed(), disableAllHooks: 'yes' }), ['gone: every hook (`disableAllHooks`)'])
    assert.deepEqual(gapsOf({ ...installed(), disableAllHooks: false }), [])
  })

  it('takes what is no settings file for one that is not read', () => {
    for (const settings of [null, undefined, [], 'text', 3]) assert.deepEqual(gapsOf(settings), ['unread: the file'], String(settings))
  })

  it('gives every checkout that the hooks run from', () => {
    const settings = installed()
    guardOf(settings).command = '/work/b/bin/scrum hook PreToolUse'
    assert.deepEqual(standingHooks(settings, TOOLS), { gaps: [], bins: [BIN, '/work/b/bin/scrum'], others: [] })
  })

  it('gives the hooks and the plugins of others, by the event and never by the command', () => {
    const mine = { type: 'command', command: '~/secret/mine.sh' }
    const { others } = standingHooks({ ...installed({ hooks: { Stop: [{ hooks: [mine] }] } }), enabledPlugins: { 'a@market': true, 'b@market': false } }, TOOLS)
    assert.deepEqual(others.map((one) => one.label), ['a hook of Stop', 'a plugin'])
    assert.equal(new Set(others.map((one) => one.text)).size, 2)
    // A command that only ends like one of the harness's is someone else's.
    assert.deepEqual(standingHooks(installed({ hooks: { PreCompact: [{ hooks: [{ type: 'command', command: 'echo /x/bin/scrum watch' }] }] } }), TOOLS).others, [])
    const disguised = installed()
    disguised.hooks.Stop?.push({ hooks: [{ type: 'command', command: 'echo /x/bin/scrum watch' }] })
    assert.deepEqual(standingHooks(disguised, TOOLS).others.map((one) => one.label), ['a hook of Stop'])
  })
})
