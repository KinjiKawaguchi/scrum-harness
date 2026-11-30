import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { tmuxHost } from '../src/adapters/tmux/host.ts'
import type { Run } from '../src/adapters/run.ts'
import { type Config } from '../src/config.ts'
import { memberCommand } from '../src/members/command.ts'
import { parseLaunch } from '../src/members/config.ts'
import { finishExit } from '../src/members/lifecycle.ts'
import { formatReport, memberReport } from '../src/members/list.ts'
import type { SessionSignal } from '../src/team/types.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const config: Config = { ...base, launch: parseLaunch({ tmuxSession: 'team', members: {}, ignoreWindows: ['home'] }) }
const live = (name: string, state: SessionSignal['state']): SessionSignal => ({ sessionId: `s-${name}`, name, state, since: NOW.toISOString(), nameSince: null, updatedAt: NOW.toISOString(), isAlive: true })

/** A host with one window per name; `empty` names the windows that hold only a sidebar. Records what is done to a window. */
function host(windows: readonly string[], empty: readonly string[], calls: string[] = [], unreadable: readonly string[] = []) {
  return {
    windows: () => windows,
    holdsMember: (_session: string, name: string) => (windows.includes(name) && !unreadable.includes(name) ? !empty.includes(name) : null),
    start: (_session: string, plan: { readonly name: string }) => void calls.push(`start ${plan.name}`),
    stop: (_session: string, name: string, how: 'graceful' | 'kill') => void calls.push(`${how} ${name}`),
    screen: () => null,
    say: () => undefined,
    press: () => undefined,
  }
}

describe('a window that holds no session of the member it is named for', () => {
  it('is not a running member in `member list`, and is named as a window to close', () => {
    const report = memberReport(config, ['home', 'SWE1', 'SWE2'], [], (name) => name !== 'SWE1')
    assert.deepEqual(report.rows.filter((row) => row.hasWindow).map((row) => [row.name, row.isWindowEmpty, row.isRunning]), [['SWE1', true, false], ['SWE2', false, true]])
    const text = formatReport(report)
    assert.match(text, /a window named SWE1 holds no session the harness started for it .*`scrum member stop SWE1` closes it/)
    assert.doesNotMatch(text, /a window named SWE2/)
  })

  it('is not taken for empty when the host could not read the window\'s panes (it says null), nor when it cannot say at all', () => {
    const unknown = memberReport(config, ['SWE1'], [], () => null)
    assert.deepEqual([unknown.rows[1]?.isWindowEmpty, unknown.rows[1]?.isRunning], [false, true])
    assert.doesNotMatch(formatReport(unknown), /holds no session/)
  })

  it('is taken to hold the member when the host cannot tell', () => {
    const report = memberReport(config, ['SWE1'], [])
    assert.deepEqual([report.rows[1]?.isWindowEmpty, report.rows[1]?.isRunning], [false, true])
  })

  it('is closed by `member stop` at once, and a window that holds the member is still asked to exit', () => {
    const calls: string[] = []
    const ports = fakePorts({ members: host(['home', 'SWE1', 'SWE2'], ['SWE1'], calls) })
    const text = memberCommand(config, ports, ['stop', 'SWE1', 'SWE2'], {})
    assert.match(text, /SWE1: window closed \(it held no session the harness started for it\)/)
    assert.match(text, /SWE2: asked to exit/)
    assert.deepEqual(calls, ['kill SWE1', 'graceful SWE2'])
  })

  it('is not closed by `member stop` when its panes could not be read: the member is asked to exit as before', () => {
    const calls: string[] = []
    const text = memberCommand(config, fakePorts({ members: host(['SWE1'], [], calls, ['SWE1']) }), ['stop', 'SWE1'], {})
    assert.match(text, /SWE1: asked to exit/)
    assert.deepEqual(calls, ['graceful SWE1'])
  })

  it('is not started over: `member start` says to close it first, and starts nothing', () => {
    const calls: string[] = []
    const text = memberCommand(config, fakePorts({ members: host(['SWE1'], ['SWE1'], calls) }), ['start', 'SWE1'], { 'dry-run': true })
    assert.match(text, /SWE1: a window of that name holds no session the harness started for it; close it first \(scrum member stop SWE1\), then start/)
    assert.deepEqual(calls, [])
  })
})

describe('a stop that waits for the member to exit', () => {
  /** A clock that moves by what is slept, so that a wait comes to its end. */
  const deps = (signals: () => readonly SessionSignal[]) => {
    let at = NOW.getTime()
    return { startFailuresPath: '/x', now: () => new Date(at), sleep: (milliseconds: number) => void (at += milliseconds), signals }
  }

  it('closes the window once the member\'s pane is gone, though no end of the session was seen and a sidebar keeps the window open', () => {
    const calls: string[] = []
    const result = finishExit(fakePorts({ members: host(['SWE1'], ['SWE1'], calls) }), 'team', 'SWE1', deps(() => [live('SWE1', 'idle')]))
    assert.deepEqual([result.isExited, calls], [true, ['kill SWE1']])
    assert.match(result.text, /its window was still open and is closed/)
  })

  it('does not close the window when the panes could not be read, and waits as it would without the question', () => {
    const calls: string[] = []
    const unreadable = finishExit(fakePorts({ members: host(['SWE1'], [], calls, ['SWE1']) }), 'team', 'SWE1', deps(() => [live('SWE1', 'idle')]))
    assert.deepEqual([unreadable.isExited, calls], [false, []])
    const { holdsMember: _left, ...hostWithout } = host(['SWE1'], [], calls)
    const without = finishExit(fakePorts({ members: hostWithout }), 'team', 'SWE1', deps(() => [live('SWE1', 'idle')]))
    assert.deepEqual([without.isExited, calls], [false, []])
  })

  it('goes on waiting while the member\'s pane is there', () => {
    const calls: string[] = []
    const result = finishExit(fakePorts({ members: host(['SWE1'], [], calls) }), 'team', 'SWE1', deps(() => [live('SWE1', 'idle')]))
    assert.equal(result.isExited, false)
    assert.deepEqual(calls, [])
  })
})

describe('the tmux host says whether a window holds the member', () => {
  const run = (panes: string): Run => (_command, args) => {
    if (args[0] === 'list-windows') return { status: 0, stdout: '@1 SWE1\\n'.replace('\\n', '\n'), stderr: '' }
    if (args[0] === 'list-panes') return { status: 0, stdout: panes, stderr: '' }
    return { status: 0, stdout: '', stderr: '' }
  }
  it('is null when the panes could not be read (tmux refused, or did not answer), and then types nothing', () => {
    for (const status of [1, null]) {
      const sent: string[][] = []
      const unreadable: Run = (_command, args) => {
        if (args[0] === 'list-windows') return { status: 0, stdout: '@1 SWE1\n', stderr: '' }
        if (args[0] === 'list-panes') return { status, stdout: '', stderr: 'slow' }
        sent.push([...args])
        return { status: 0, stdout: '', stderr: '' }
      }
      const tmux = tmuxHost(unreadable, () => undefined)
      assert.equal(tmux.holdsMember?.('team', 'SWE1'), null)
      assert.throws(() => tmux.say('team', 'SWE1', 'go on'), /could not be read, so nothing was typed/)
      assert.deepEqual(sent, [])
    }
  })

  it('is true with the member\'s live pane, false with a sidebar only, and null with no such window', () => {
    assert.equal(tmuxHost(run('%1\t0\tenv SCRUM_NAME=SWE1 claude\n%2\t0\ttmux-agent-sidebar'), () => undefined).holdsMember?.('team', 'SWE1'), true)
    assert.equal(tmuxHost(run('%2\t0\ttmux-agent-sidebar'), () => undefined).holdsMember?.('team', 'SWE1'), false)
    assert.equal(tmuxHost(run('%1\t1\tenv SCRUM_NAME=SWE1 claude'), () => undefined).holdsMember?.('team', 'SWE1'), false)
    assert.equal(tmuxHost(run(''), () => undefined).holdsMember?.('team', 'Nobody'), null)
  })
})
