import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmuxHost } from '../src/adapters/tmux/host.ts'
import { runOrThrow } from '../src/adapters/run.ts'
import { shortError } from '../src/error-text.ts'
import type { LaunchPlan } from '../src/ports/index.ts'

const hasTmux = spawnSync('tmux', ['-V'], { encoding: 'utf8' }).status === 0
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

describe('a first prompt too long for the tmux command line', () => {
  const prompt = `You are SWE1; it's long: ${'issue text with a \'quote\' and $VAR `tick` '.repeat(900)}\nsecond line`
  const plan: LaunchPlan = { name: 'SWE1', dir: '/work/swe1', env: { SCRUM_STATE_DIR: '/state', SCRUM_NAME: 'SWE1' }, argv: ['claude', '-n', 'SWE1', prompt] }

  it('goes to the window through a script file, with the environment still on the command line', () => {
    const calls: string[][] = []
    tmuxHost((command, args) => (calls.push([command, ...args]), { status: 0, stdout: '', stderr: '' })).start('team', plan)
    const rest = (calls[1] ?? []).slice(9)
    assert.deepEqual(calls.map((call) => call[1]), ['has-session', 'new-window'])
    assert.deepEqual(rest.slice(0, 3), ['env', 'SCRUM_STATE_DIR=/state', 'SCRUM_NAME=SWE1'])
    assert.equal(rest[3], 'sh')
    assert.equal(rest.length, 5, 'the prompt is not a word of the command')
    assert.ok(calls[1]!.join(' ').length < 8100, 'the command stays short')
    const script = rest[4]!
    assert.equal(statSync(script).mode & 0o777, 0o600)
    assert.match(readFileSync(script, 'utf8'), /^rm -f "\$0"; rmdir "\$\(dirname "\$0"\)" 2>\/dev\/null\nexec claude -n SWE1 '/)
  })

  it('removes the script again when tmux refuses the window, and keeps tmux\'s own words', () => {
    let script = ''
    const host = tmuxHost((_command, args) => {
      if (args[0] !== 'new-window') return { status: 0, stdout: '', stderr: '' }
      script = args.at(-1) ?? ''
      return { status: 1, stdout: '', stderr: 'create window failed: index in use' }
    })
    assert.throws(() => host.start('team', plan), (error: Error) => /index in use$/.test(shortError(error)))
    assert.notEqual(script, '')
    assert.equal(existsSync(script), false)
  })

  it('keeps the prompt out of the message that tmux refused, so its own words are not cut', () => {
    const failing = (): void => {
      runOrThrow(() => ({ status: 1, stdout: '', stderr: 'command too long' }), 'tmux', ['new-window', '-n', 'SWE1', prompt])
    }
    assert.throws(failing, /^Error: tmux new-window -n SWE1 You are SWE1.*\.\.\. failed: command too long$/s)
    assert.throws(failing, (error: Error) => error.message.length < 300)
  })

  it('keeps the start and the end of a long error', () => {
    assert.equal(shortError(new Error('short')), 'short')
    const cut = shortError(new Error(`${'a'.repeat(500)}END`), 100)
    assert.equal(cut.length, 100 + 5)
    assert.match(cut, /^a{33} \.\.\. a+END$/)
  })
})

describe('a long first prompt in a real tmux window', { skip: !hasTmux }, () => {
  const dir = mkdtempSync(join('/tmp', 'sl-'))
  const tmuxDir = join(dir, 'tmux')
  mkdirSync(tmuxDir)
  const saved = { TMUX_TMPDIR: process.env.TMUX_TMPDIR, TMUX: process.env.TMUX }
  process.env.TMUX_TMPDIR = tmuxDir
  delete process.env.TMUX
  after(() => {
    spawnSync('tmux', ['kill-server'], { encoding: 'utf8' })
    if (saved.TMUX_TMPDIR === undefined) delete process.env.TMUX_TMPDIR
    else process.env.TMUX_TMPDIR = saved.TMUX_TMPDIR
    if (saved.TMUX !== undefined) process.env.TMUX = saved.TMUX
  })

  it('reaches the program whole, and the script is gone after it started', async () => {
    const prompt = `${'0123456789abcdef \'q\' "d" $x\n'.repeat(1500)}end`
    const out = join(dir, 'out.txt')
    const scratch = join(dir, 'scratch')
    mkdirSync(scratch)
    writeFileSync(join(scratch, 'theme.1.lock'), '')
    const savedTmp = process.env.TMPDIR
    process.env.TMPDIR = scratch
    const plan: LaunchPlan = { name: 'SWE1', dir, env: { SCRUM_NAME: 'SWE1' }, argv: ['sh', '-c', 'printf %s "$1" > "$2" && touch "$2.done"', 'sh', prompt, out] }
    assert.ok(prompt.length > 30_000)
    try {
      tmuxHost().start('scrum-long-test', plan)
    } finally {
      if (savedTmp === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = savedTmp
    }
    for (let tries = 0; tries < 150 && !existsSync(`${out}.done`); tries += 1) await wait(100)
    assert.equal(readFileSync(out, 'utf8'), prompt)
    // The window's shell is the user's own, and a prompt theme may write its own files into the TMPDIR it inherited: only what the launcher made is looked at.
    assert.deepEqual(readdirSync(scratch).filter((name) => name.startsWith('scrum-start-')), [], 'the script and its folder are removed once the window runs it')
  })
})
