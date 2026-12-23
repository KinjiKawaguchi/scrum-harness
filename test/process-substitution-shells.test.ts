import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { configPath } from '../src/config.ts'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const state = join(mkdtempSync(join(tmpdir(), 'ss-')), 'scrum')
const p = paths(state)
mkdirSync(dirname(p.shellPatterns), { recursive: true })
writeFileSync(p.shellPatterns, 'x\n')
const guarded = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true })
const isRefused = (command: string): boolean => isUnreadable(command) || guarded(command) !== null
const target = configPath(p.dir)

/** Text that a shell would run, written so that no guarded name stands in the line: the name is put together by the printf that the substitution runs. */
const hiddenCode = (name: readonly string[], rest: string): string => `printf '${name.slice(0, -1).join('')}\\${(name.at(-1) as string).charCodeAt(0).toString(8)} ${rest}'`
const CODES: readonly string[] = [hiddenCode(['agenc', 'y'], 'decide 5'), hiddenCode(['ec', 'h', 'o'], `x > ${target}`)]

const OPENERS: readonly string[] = ['<(', '=(']
const RUNNERS: readonly string[] = ['bash', 'sh', 'zsh', 'env bash', 'exec bash', 'command bash', 'bash -x', 'bash --', 'bash -O extglob', 'bash -o errexit', 'bash +e', 'source', '.']
const TRAILING: readonly string[] = ['', ' x', ' --help', ' -c x', ' a b']

describe('a shell that runs what a process substitution writes', () => {
  it('is not read as running a file, whatever words come behind it or in front of it', () => {
    for (const code of CODES) for (const open of OPENERS) for (const runner of RUNNERS) for (const trailing of TRAILING) {
      const line = `${runner} ${open}${code})${trailing}`
      assert.equal(isRefused(line), true, line)
    }
  })

  it('is not read as running a file when the substitution is joined to an empty word or follows a substitution', () => {
    for (const code of CODES) for (const open of OPENERS) for (const front of ['""', "''", '$(:) ', '$(:)']) {
      const line = `bash ${front}${open}${code}) x`
      assert.equal(isRefused(line), true, line)
    }
  })

  it('runs what the substitution writes also from its input', () => {
    for (const code of CODES) for (const runner of ['bash', 'sh', 'zsh']) for (const trailing of ['', ' x', ' -s x']) {
      assert.equal(isRefused(`${runner}${trailing} < <(${code})`), true, `${runner}${trailing}`)
    }
  })
})

describe('a process substitution behind a redirection', () => {
  it('is the file of that redirection, so the words after it are the command', () => {
    const NAME = ['agenc', 'y']
    for (const redirection of ['>&', '>', '>>', '2>', '&>']) for (const command of [`${NAME.join('')} decide 5`, `{${NAME.join('')},decide} 5`, `{${NAME.join('')},decide,5}`]) {
      const line = `${redirection} >(cat) ${command}`
      assert.equal(isRefused(line), true, line)
    }
  })

  it('is read behind a line that is continued between the operator and the parenthesis', () => {
    for (const open of ['<', '>']) {
      const line = `tee ${open}\\\n(echo a) ${target}`
      assert.equal(isRefused(line), true, line)
    }
  })
})

describe('ordinary uses of process substitutions', () => {
  it('stay allowed', () => {
    for (const command of ['diff <(sort a) <(sort b)', 'cat <(echo hi)', 'tee >(cat) out.log', 'grep x <(ls) > out.txt', 'bash run.sh', 'bash -x run.sh', 'sort a > >(cat) ']) {
      assert.equal(isRefused(command), false, command)
    }
  })
})
