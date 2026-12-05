import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { tmuxHost } from '../src/adapters/tmux/host.ts'
import type { Run } from '../src/adapters/run.ts'

type FakePane = { readonly id: string; readonly command: string; readonly dead?: boolean }
type FakeWindow = { readonly id: string; readonly name: string; readonly panes: readonly FakePane[] }

/** A tmux that holds the windows it is given, and records every key sent. */
function fakeTmux(windows: readonly FakeWindow[]): { readonly run: Run; readonly sent: string[][] } {
  const sent: string[][] = []
  const run: Run = (_command, args) => {
    const ok = (stdout: string) => ({ status: 0, stdout, stderr: '' })
    if (args[0] === 'list-windows') return ok(windows.map((one) => `${one.id} ${one.name}`).join('\n'))
    if (args[0] === 'list-panes') {
      const one = windows.find((window) => window.id === args[args.indexOf('-t') + 1])
      return one === undefined ? { status: 1, stdout: '', stderr: 'no such window' } : ok(one.panes.map((pane) => `${pane.id}\t${pane.dead === true ? 1 : 0}\t${pane.command}`).join('\n'))
    }
    sent.push([...args])
    return ok('')
  }
  return { run, sent }
}
const host = (windows: readonly FakeWindow[]) => {
  const tmux = fakeTmux(windows)
  return { host: tmuxHost(tmux.run, () => undefined), sent: tmux.sent }
}
const keysSent = (sent: readonly string[][]): string[][] => sent.filter((args) => args[0] === 'send-keys')
const windowOf = (name: string, ...panes: FakePane[]): FakeWindow => ({ id: '@1', name, panes })

describe('the harness reads the pane of the member, and not whichever pane has the focus', () => {
  const member: FakePane = { id: '%1', command: 'env SCRUM_NAME=SWE1 claude' }
  const sidebar: FakePane = { id: '%2', command: 'tmux-agent-sidebar' }
  /** A tmux whose panes show their own text; a capture of the window itself (by its id) is the pane that has the focus, the sidebar here. */
  const shows = (panes: readonly FakePane[], isReadable = true) => {
    const texts: Record<string, string> = { '%1': 'the member works', '%2': 'the sidebar', '@1': 'the sidebar' }
    const run: Run = (_command, args) => {
      if (args[0] === 'list-windows') return { status: 0, stdout: '@1 SWE1', stderr: '' }
      if (args[0] === 'list-panes') return isReadable ? { status: 0, stdout: panes.map((pane) => `${pane.id}\t0\t${pane.command}`).join('\n'), stderr: '' } : { status: 1, stdout: '', stderr: 'refused' }
      return { status: 0, stdout: texts[args[args.indexOf('-t') + 1] ?? ''] ?? '', stderr: '' }
    }
    return tmuxHost(run, () => undefined)
  }

  it('shows the member\'s pane when the window holds a sidebar next to it, whichever has the focus', () => {
    assert.equal(shows([sidebar, member]).screen('s', 'SWE1'), 'the member works')
    assert.equal(shows([member, sidebar]).screen('s', 'SWE1'), 'the member works')
  })

  it('shows the only pane of a window the harness did not start, and nothing when it holds several and none is the member\'s', () => {
    assert.equal(shows([{ id: '%1', command: 'claude' }]).screen('s', 'SWE1'), 'the member works')
    assert.equal(shows([{ id: '%1', command: 'claude' }, sidebar]).screen('s', 'SWE1'), null)
  })

  it('shows nothing when the panes cannot be read', () => {
    assert.equal(shows([member, sidebar], false).screen('s', 'SWE1'), null)
  })
})

describe('the harness types only into a pane it started for the member', () => {
  const member: FakePane = { id: '%1', command: 'env SCRUM_NAME=SWE1 SCRUM_STATE_DIR=/s claude --model x' }

  it('types the text and Enter into the member\'s pane', () => {
    const { host: tmux, sent } = host([windowOf('SWE1', member)])
    tmux.say('s', 'SWE1', 'go on')
    assert.deepEqual(keysSent(sent), [['send-keys', '-t', '%1', '-l', 'go on'], ['send-keys', '-t', '%1', 'Enter']])
  })

  it('types into the member\'s pane, and not into a sidebar or a shell next to it in the same window', () => {
    const { host: tmux, sent } = host([windowOf('SWE1', { id: '%9', command: 'tmux-agent-sidebar' }, { id: '%10', command: '' }, member)])
    tmux.say('s', 'SWE1', 'go on')
    tmux.press('s', 'SWE1', 'Down')
    assert.deepEqual(keysSent(sent).map((args) => args[2]), ['%1', '%1', '%1'])
  })

  it('takes a name that tmux quotes in the start command (a name with a space)', () => {
    const { host: tmux, sent } = host([windowOf('SWE 2', { id: '%2', command: 'env "SCRUM_NAME=SWE 2" claude' })])
    tmux.press('s', 'SWE 2', 'Enter')
    assert.deepEqual(keysSent(sent), [['send-keys', '-t', '%2', 'Enter']])
  })

  it('types nothing into a shell, a program the harness did not start, another member\'s pane, or a dead pane, and says why', () => {
    const others: readonly FakePane[] = [
      { id: '%3', command: '' },
      { id: '%4', command: 'sidebar --open' },
      { id: '%5', command: 'env SCRUM_NAME=SWE10 claude' },
      { id: '%6', command: 'env SCRUM_NAME=SWE1 claude', dead: true },
    ]
    for (const pane of others) {
      const { host: tmux, sent } = host([windowOf('SWE1', pane)])
      assert.throws(() => tmux.say('s', 'SWE1', 'hello'), /holds no session the harness started for SWE1, so nothing was typed/, pane.command)
      assert.throws(() => tmux.press('s', 'SWE1', 'Enter'), /nothing was typed/)
      assert.throws(() => tmux.stop('s', 'SWE1', 'graceful'), /nothing was typed/)
      assert.deepEqual(keysSent(sent), [], pane.command)
    }
  })

  it('still closes a window that is not a member\'s when it is told to kill it (that types nothing), and says when a window is gone', () => {
    const { host: tmux, sent } = host([windowOf('SWE1', { id: '%7', command: '' })])
    tmux.stop('s', 'SWE1', 'kill')
    assert.deepEqual(sent, [['kill-window', '-t', '@1']])
    assert.throws(() => host([]).host.say('s', 'SWE1', 'x'), /there is no window named SWE1/)
  })
})
