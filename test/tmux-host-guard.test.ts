import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { tmuxHost } from '../src/adapters/tmux/host.ts'
import type { Run } from '../src/adapters/run.ts'

type FakeWindow = { readonly id: string; readonly name: string; readonly dead?: boolean; readonly command: string }

/** A tmux that holds the windows it is given, and records every key sent. */
function fakeTmux(windows: readonly FakeWindow[]): { readonly run: Run; readonly sent: string[][] } {
  const sent: string[][] = []
  const run: Run = (_command, args) => {
    const ok = (stdout: string) => ({ status: 0, stdout, stderr: '' })
    if (args[0] === 'list-windows') return ok(windows.map((one) => `${one.id} ${one.name}`).join('\n'))
    if (args[0] === 'display-message') {
      const one = windows.find((window) => window.id === args[args.indexOf('-t') + 1])
      return one === undefined ? { status: 1, stdout: '', stderr: 'no such window' } : ok(`${one.dead === true ? 1 : 0}\t${one.command}\n`)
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

describe('the harness types only into a window it started for the member', () => {
  const member: FakeWindow = { id: '@1', name: 'SWE1', command: 'env SCRUM_NAME=SWE1 SCRUM_STATE_DIR=/s claude --model x' }

  it('types the text and Enter into the member\'s window', () => {
    const { host: tmux, sent } = host([member])
    tmux.say('s', 'SWE1', 'go on')
    assert.deepEqual(keysSent(sent), [['send-keys', '-t', '@1', '-l', 'go on'], ['send-keys', '-t', '@1', 'Enter']])
  })

  it('takes a name that tmux quotes in the start command (a name with a space)', () => {
    const { host: tmux, sent } = host([{ id: '@2', name: 'SWE 2', command: 'env "SCRUM_NAME=SWE 2" claude' }])
    tmux.press('s', 'SWE 2', 'Enter')
    assert.equal(keysSent(sent).length, 1)
  })

  it('types nothing into a shell, a program the harness did not start, another member\'s window, or a dead pane, and says why', () => {
    const others: readonly FakeWindow[] = [
      { id: '@3', name: 'SWE1', command: '' },
      { id: '@4', name: 'SWE1', command: 'sidebar --open' },
      { id: '@5', name: 'SWE1', command: 'env SCRUM_NAME=SWE10 claude' },
      { id: '@6', name: 'SWE1', command: 'env SCRUM_NAME=SWE1 claude', dead: true },
    ]
    for (const window of others) {
      const { host: tmux, sent } = host([window])
      assert.throws(() => tmux.say('s', 'SWE1', 'hello'), /holds no session the harness started for SWE1, so nothing was typed/, window.command)
      assert.throws(() => tmux.press('s', 'SWE1', 'Enter'), /nothing was typed/)
      assert.throws(() => tmux.stop('s', 'SWE1', 'graceful'), /nothing was typed/)
      assert.deepEqual(keysSent(sent), [], window.command)
    }
  })

  it('still closes a window that is not a member\'s when it is told to kill it (that types nothing), and says when a window is gone', () => {
    const { host: tmux, sent } = host([{ id: '@7', name: 'SWE1', command: '' }])
    tmux.stop('s', 'SWE1', 'kill')
    assert.deepEqual(sent, [['kill-window', '-t', '@7']])
    assert.throws(() => host([]).host.say('s', 'SWE1', 'x'), /there is no window named SWE1/)
  })
})
