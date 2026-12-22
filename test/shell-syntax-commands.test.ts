import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { effective, isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const p = paths(join(mkdtempSync(join(tmpdir(), 'scrum-syntax-')), 'scrum'))
const guarded = (command: string): string | null => selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p)

/** The places in the syntax of the shell where a command can stand: `X` is the command. */
const PLACES: readonly string[] = [
  'X',
  'if true; then X; fi',
  'if X; then :; fi',
  'if ! X; then :; fi',
  'if true; then :; else X; fi',
  'if false; then :; elif X; then :; fi',
  'if true\nthen\n  X\nfi',
  'for i in 1 2; do X; done',
  'while true; do X; done',
  'while X; do break; done',
  'until false; do X; done',
  '{ X; }',
  '{\n  X\n}',
  '! X',
  '(X)',
  'f() { X; }',
  'f() ( X )',
  'function f { X; }',
  'function f() { X; }',
  'coproc X',
  'coproc P { X; }',
  'case a in a) X;; esac',
  'time X',
  'X && :',
  ': || X',
  // zsh: a modifier in front of a command, a repeat, a condition without `then`, a block that always runs, a function with two names.
  'noglob X',
  'nocorrect X',
  'repeat 1 X',
  'repeat 1 { X }',
  'if [[ -n a ]] X',
  'if (false) { : } else { X }',
  '{ : } always { X }',
  'function f g { X }',
  'if [[ -f rm ]] X',
  // A program that runs the command it is given.
  'uv run X',
  'caffeinate X',
  'arch -arm64 X',
]

const COMMANDS: Readonly<Record<string, string>> = {
  'code in the command': `python3 -c "open('/h/talk/applied-settings.json', 'w')"`,
  'code on the input': `python3 - <<'EOF'\nopen('/h/talk/applied-settings.json', 'w')\nEOF`,
  'the runtime command': '\u0073crum runtime',
  'a write by a program': `tee ${p.shellPatterns} < /etc/hostname`,
  'a signing call': 'agency decide x',
  'code in the command, by the path name of its program': `=python3 -c "open('/h/talk/applied-settings.json', 'w')"`,
}

describe('a command in the syntax of the shell', () => {
  it('is judged like the command alone, wherever the syntax puts it', () => {
    for (const [what, command] of Object.entries(COMMANDS)) {
      assert.notEqual(guarded(command), null, `${what} alone`)
      for (const place of PLACES) assert.notEqual(guarded(place.replace('X', command)), null, `${what} in ${JSON.stringify(place)}`)
    }
  })

  it('lets through a read of a guarded file, wherever the syntax puts it', () => {
    const read = `python3 -c "print(open('/h/talk/applied-settings.json').read())"`
    for (const place of PLACES) assert.equal(guarded(place.replace('X', read)), null, JSON.stringify(place))
  })

  it('is judged in the body of a here-document that is expanded, and not in one that is not', () => {
    const write = `tee ${p.shellPatterns} < /etc/hostname`
    for (const command of [`cat <<EOF\n$(${write})\nEOF`, `cat <<EOF\n\`${write}\`\nEOF`, `cat <<EOF | cat\nx $(echo $(${write}))\nEOF`]) assert.notEqual(guarded(command), null, command)
    for (const command of [`cat <<'EOF'\n$(${write})\nEOF`, `cat <<"EOF"\n\`${write}\`\nEOF`, `cat <<\\EOF\n$(${write})\nEOF`, `cat <<EOF\n\\$(${write})\nEOF`]) assert.equal(guarded(command), null, command)
  })

  it('does not refuse ordinary work that names an interpreter or a guarded file', () => {
    for (const command of ['for t in node python3 ruby perl; do command -v $t; done', 'type node python3 ruby perl', 'mise use node python ruby perl', 'brew install node', 'noglob ls config.json', 'repeat 2 echo config.json', 'git commit -m "run python3 on config.json"', 'pip install python3 config.json', 'for f in a b; do python3 check.py config.json; done', 'if [[ -n a ]] python3 check.py config.json'])
      assert.equal(guarded(command), null, command)
    for (const command of ['for t in node python3 ruby perl; do command -v $t; done', 'type node python3 ruby perl', 'mise use node python ruby perl', 'which node python3 ruby perl deno bun'])
      assert.equal(isUnreadable(command), false, command)
  })

  it('takes the command after the words of the syntax that stand in front of it', () => {
    assert.deepEqual(effective(['then', 'make']), ['make'])
    assert.deepEqual(effective(['if', '!', 'make']), ['make'])
    assert.deepEqual(effective(['do', 'sudo', 'make']), ['make'])
    assert.deepEqual(effective(['{', 'make']), ['make'])
    assert.deepEqual(effective(['function', 'f', '{', 'make']), ['make'])
    assert.deepEqual(effective(['coproc', 'P', '{', 'make']), ['make'])
    assert.deepEqual(effective(['coproc', 'make', 'all']), ['make', 'all'])
    assert.deepEqual(effective(['make', 'then']), ['make', 'then'])
  })
})
