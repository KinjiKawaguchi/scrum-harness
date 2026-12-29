import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { READING_PROGRAMS } from '../src/hooks/compose-options.ts'

const BIN = readFileSync(new URL('../bin/scrum', import.meta.url), 'utf8')
const patternOf = (name: string): string => (new RegExp(`^${name}='(.*)'$`, 'm').exec(BIN) as RegExpExecArray)[1] as string
const ASKS_NODE = `${patternOf('RUNS_LINES')}|${patternOf('HANDS_OVER')}`

/** The commands that the pattern of bin/scrum does not find, as the hook is given them: one grep for all of them. */
function notFound(commands: readonly string[]): readonly string[] {
  const { stdout } = spawnSync('grep', ['-Eiv', ASKS_NODE], { input: `${commands.map((command) => JSON.stringify(command).slice(1, -1)).join('\n')}\n`, encoding: 'utf8' })
  return stdout.split('\n').filter((line) => line !== '')
}

describe('the programs whose files of their own the guard reads', () => {
  it('are the programs that bin/scrum asks node about, wherever one stands in a line, by its path, and in capital letters', () => {
    for (const name of ['docker', 'podman', 'podman-remote', 'nerdctl', 'finch', 'docker-compose', 'podman-compose', 'docker-buildx']) assert.ok(READING_PROGRAMS.includes(name), name)
    const lines = READING_PROGRAMS.flatMap((name) => [`${name} x`, `ls; ${name} x`, `ls\n${name}\tx`, `ls|${name}`, `(${name})`, `/usr/bin/${name} x`, `"${name}" x`, `'${name}' x`, `x ${name.toUpperCase()} y`])
    assert.deepEqual(notFound(lines), [])
  })
  it('do not make bin/scrum ask about the lines of other programs', () => {
    assert.deepEqual(notFound(['ls -la', 'pnpm test', 'git status', 'cat compose.yaml']), ['ls -la', 'pnpm test', 'git status', 'cat compose.yaml'])
  })
})
