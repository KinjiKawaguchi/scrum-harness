import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { configPath } from '../src/config.ts'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { simpleCommands } from '../src/hooks/shell-words.ts'
import { paths } from '../src/store.ts'

const state = join(mkdtempSync(join(tmpdir(), 'sr-')), 'scrum')
const p = paths(state)
mkdirSync(dirname(p.shellPatterns), { recursive: true })
writeFileSync(p.shellPatterns, 'x\n')
const guarded = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true })
const isRefused = (command: string): boolean => isUnreadable(command) || guarded(command) !== null
const target = configPath(p.dir)

/** The words that stand for a file that a process makes: the process runs a command of its own. */
const SUBSTITUTIONS: readonly string[] = ['<(cat a)', '>(cat)', '=(cat a)', '<(x)', '>(x)']

describe('the words behind a process substitution', () => {
  it('are words of the command that the line runs, as the shells read it', () => {
    for (const substitution of SUBSTITUTIONS) for (const [before, after] of [['', ''], ['a ', ''], ['', ' b'], ['a ', ' b c']] as const) {
      const command = `prog ${before}${substitution}${after}`
      const words = simpleCommands(command).find((one) => one.words[0] === 'prog')?.words
      assert.deepEqual(words, ['prog', ...before.trim().split(' ').filter(Boolean), substitution.startsWith('=') ? '=()' : '()', ...after.trim().split(' ').filter(Boolean)], command)
    }
  })

  it('are judged as part of the command: a file of the harness written behind one is refused, in each way a command writes', () => {
    const WRITES: ReadonlyArray<(substitution: string) => string> = [
      (s) => `tee ${s} ${target}`,
      (s) => `tee ${s} a b ${target}`,
      (s) => `cp ${s} ${target}`,
      (s) => `cp -f ${s} ${target}`,
      (s) => `dd ${s} of=${target}`,
      (s) => `sed -i ${s} ${target}`,
      (s) => `agency --org ${s} decide 5`,
      (s) => `agency ${s} decide 5`,
    ]
    for (const substitution of SUBSTITUTIONS) for (const write of WRITES) {
      assert.equal(isRefused(write(substitution)), true, write(substitution))
    }
  })

  it('are judged the same when a command stands before the line, and when the line is a part of a longer one', () => {
    for (const substitution of SUBSTITUTIONS) for (const frame of [(c: string) => `true && ${c}`, (c: string) => `(${c})`, (c: string) => `x=1 ${c}`, (c: string) => `echo a; ${c}\necho b`]) {
      assert.equal(isRefused(frame(`tee ${substitution} ${target}`)), true, frame(`tee ${substitution}`))
    }
  })

  it('leave ordinary uses allowed', () => {
    for (const command of ['diff <(sort a) <(sort b)', 'paste <(ls) <(ls) > out.txt', 'cat <(echo hi)', 'tee >(cat) out.log', 'cp =(echo a) /work/app/b', 'wc -l <(ls /work/app) /work/app/b']) {
      assert.equal(isRefused(command), false, command)
    }
  })

  it('are words of the command also when nothing is run in them', () => {
    for (const substitution of ['<()', '>()']) {
      assert.deepEqual(simpleCommands(`prog ${substitution} a`).map((one) => one.words), [['prog', '()', 'a']], substitution)
    }
  })

  it('keep the commands inside the substitution read as commands of their own', () => {
    for (const substitution of ['<(%)', '>(%)']) {
      for (const inner of [`tee ${target}`, 'agency decide 5']) {
        assert.equal(isRefused(`cat ${substitution.replace('%', inner)}`), true, inner)
      }
    }
  })
})
