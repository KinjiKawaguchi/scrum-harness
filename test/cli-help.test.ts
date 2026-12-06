import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { asksForHelp } from '../src/cli-commands.ts'

const CLI = join(import.meta.dirname, '..', 'src', 'cli.ts')

describe('a command that is asked for help', () => {
  it('knows --help and -h anywhere among the arguments, and nothing else', () => {
    assert.deepEqual([['--help'], ['-h'], ['member', 'move', '--help'], ['install', '--target', 'x', '-h']].map(asksForHelp), [true, true, true, true])
    assert.deepEqual([[], ['member', 'move'], ['--helpful'], ['help']].map(asksForHelp), [false, false, false, false])
  })

  it('prints the usage and does nothing else, for each command that has an effect', () => {
    const home = mkdtempSync(join(tmpdir(), 'scrum-help-home-'))
    const state = mkdtempSync(join(tmpdir(), 'scrum-help-state-'))
    const env = { PATH: process.env.PATH ?? '', HOME: home, SCRUM_STATE_DIR: state, SCRUM_SHARED_DIR: 'off', CLAUDE_CONFIG_DIR: join(home, '.claude') }
    const commands = [['install'], ['uninstall'], ['member', 'move'], ['member', 'start'], ['ack'], ['dispatch'], ['refresh'], ['checkpoint'], ['runtime-serve'], ['runtime-stop'], ['runtime-socket'], ['init'], ['request', 'add']]
    for (const command of commands) {
      for (const flag of ['--help', '-h']) {
        const run = spawnSync(process.execPath, ['--no-warnings', CLI, ...command, flag], { env, encoding: 'utf8', timeout: 20_000, input: '' })
        const name = `${command.join(' ')} ${flag}`
        assert.equal(run.status, 0, `${name}: ${run.stderr}`)
        assert.match(run.stdout, /^scrum: /, name)
        assert.deepEqual([readdirSync(home), readdirSync(state)], [[], []], `${name} wrote something`)
      }
    }
  })
})
