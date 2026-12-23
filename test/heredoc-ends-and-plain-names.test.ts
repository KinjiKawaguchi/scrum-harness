import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { configPath } from '../src/config.ts'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { simpleCommands } from '../src/hooks/shell-words.ts'
import { isUnclearName } from '../src/hooks/spelled-names.ts'
import { paths } from '../src/store.ts'

const state = join(mkdtempSync(join(tmpdir(), 'sr-')), 'scrum')
const p = paths(state)
mkdirSync(dirname(p.shellPatterns), { recursive: true })
writeFileSync(p.shellPatterns, 'x\n')
const guarded = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true })
const isRefused = (command: string): boolean => isUnreadable(command) || guarded(command) !== null
const target = configPath(p.dir)

describe('a here-document whose delimiter is written with a quote that the shells read differently', () => {
  const LINES: readonly string[] = [`echo x > ${target}`, 'agency decide 5']
  const ENDS: readonly string[] = ['EOF', '$EOF', '"EOF"']

  it('is not read, whatever follows it, and whichever line is written as its end', () => {
    for (const line of LINES) for (const end of ENDS) for (const operator of ['<<', '<<-']) for (const program of ['cat', 'bash', 'tee /dev/null']) {
      const command = `${program} ${operator}$"EOF"\nx\n${end}\n${line}\n`
      assert.equal(isRefused(command), true, command)
    }
  })

  it('is read as before when the delimiter has the quotes that mean the same in both', () => {
    for (const delimiter of ['EOF', '"EOF"', "'EOF'", "$'EOF'", '\\EOF']) {
      const command = `cat <<${delimiter}\nx\nEOF\necho done\n`
      assert.equal(isRefused(command), false, delimiter)
      assert.deepEqual(simpleCommands(command).map((one) => one.words.join(' ')), ['cat', 'echo done'], delimiter)
    }
  })
})

describe('a name of a program with an expansion that adds nothing to the line', () => {
  const PLAIN: readonly string[] = ['"${cmd[@]}"', '${cmd[@]}', '"${ROOT%/}/run.sh"', '${0%/*}/x', '"${args[@]:1}"', '${name#prefix}', '${name%%suffix}', '${name:2}', '${name:2:3}', '${name}', '"${name}"', '${1}', '${@}', '$x']
  const WITH_DEFAULT_TEXT: readonly string[] = ['${DRY_RUN:+echo}', '${PYTHON:-$(which python3)}', '${a:-${b:-c}}', '${a/#/x}', '${a:-x decide}', '"${name%a decide}"', '"${name#a decide}"']
  const TRAILING: readonly string[] = ['', ' --flag', ' a b']

  it('is not said to be unclear', () => {
    for (const name of PLAIN) assert.equal(isUnclearName(name), false, name)
  })

  it('is let through in front of ordinary arguments, as the line is not read as more than it is', () => {
    for (const name of PLAIN) for (const trailing of TRAILING) {
      assert.equal(isRefused(`${name}${trailing}`), false, `${name}${trailing}`)
    }
  })

  it('is still unclear when the text of the line goes into the name, a flag changes the value, or another expansion is inside', () => {
    for (const name of WITH_DEFAULT_TEXT) assert.equal(isUnclearName(name), true, name)
    for (const name of WITH_DEFAULT_TEXT) for (const trailing of TRAILING) assert.equal(isUnreadable(`${name}${trailing}`), true, `${name}${trailing}`)
  })
})
