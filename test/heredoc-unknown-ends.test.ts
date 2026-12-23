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

/** The lines behind a body that do what the guard refuses. */
const LINES: readonly string[] = [`echo x > ${target}`, 'agency decide 5']
/** The lines that a shell may take for the end of a body, whichever way its delimiter is read. */
const ENDS: readonly string[] = ['EOF', 'EOF', 'EOF', '\tEOF', 'E\tF', 'EOF1', '1', '']
const OPERATORS: readonly string[] = ['<<', '<<-']
const PROGRAMS: readonly string[] = ['cat', 'bash', 'tee /dev/null']

/** A delimiter that stands for a text that depends on how the shell reads an escape or a substitution, built from the escapes and the commands that make it. */
const ESCAPES: readonly string[] = ['\\x4f', '\\117', '\\u004f', "\\'", '\\\\', '\\t', '\\n', '\\e']
const SUBSTITUTIONS: readonly string[] = ['$(EOF)', '$((1))', '`EOF`', '$(echo EOF)', 'E$(true)F', 'E`true`F']
const DELIMITERS: readonly string[] = [
  ...ESCAPES.map((escape) => `$'E${escape}F'`),
  ...ESCAPES.map((escape) => `$'${escape}'`),
  ...SUBSTITUTIONS,
]

describe('a here-document whose end word the guard cannot work out', () => {
  it('is not read, whatever follows it and whichever line is written as its end', () => {
    for (const delimiter of DELIMITERS) for (const operator of OPERATORS) for (const program of PROGRAMS) for (const end of ENDS) for (const line of LINES) {
      const command = `${program} ${operator}${delimiter}\nx\n${end}\n${line}\n`
      assert.equal(isRefused(command), true, command)
    }
  })

  it('is not read behind <<- when a tab is a part of the word, however the word is quoted', () => {
    for (const quote of ['"', "'"]) for (const word of ['\tEOF', 'E\tF', 'EOF\t']) for (const end of ENDS) for (const line of LINES) {
      const command = `cat <<-${quote}${word}${quote}\nx\n${end}\n${line}\n`
      assert.equal(isRefused(command), true, command)
    }
  })

  it('is read as before when the end word can be worked out, with or without tabs in the body', () => {
    for (const [delimiter, end] of [['EOF', 'EOF'], ['"EOF"', 'EOF'], ["'EOF'", 'EOF'], ["$'EOF'", 'EOF'], ['\\EOF', 'EOF'], ['E"O"F', 'EOF'], ["E'O'F", 'EOF'], ['"$EOF"', '$EOF'], ['${EOF}', '${EOF}']] as const) {
      for (const operator of OPERATORS) {
        const command = `cat ${operator}${delimiter}\nx\n${end}\necho done\n`
        assert.equal(isRefused(command), false, command)
        assert.deepEqual(simpleCommands(command).map((one) => one.words.join(' ')), ['cat', 'echo done'], command)
      }
    }
    for (const delimiter of ['"E\tF"', "'E\tF'"]) {
      const command = `cat <<${delimiter}\nx\nE\tF\necho done\n`
      assert.equal(isRefused(command), false, JSON.stringify(command))
    }
    const tabbed = 'cat <<-EOF\n\tx\n\tEOF\necho done\n'
    assert.equal(isRefused(tabbed), false)
    assert.deepEqual(simpleCommands(tabbed).map((one) => one.words.join(' ')), ['cat', 'echo done'])
  })
})
