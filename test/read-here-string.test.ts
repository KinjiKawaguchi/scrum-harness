import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'scrum-here-string-')))
const START = join(ROOT, 'dev', 'work')
const KEYS = join(ROOT, 'dev', 'made-up-keys')
for (const dir of [START, KEYS]) mkdirSync(dir, { recursive: true })

const reasonOf = (command: string, refusesUnknownTargets = true): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: START, tool_input: { command } }, paths(join(ROOT, 'state')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets })

/**
 * A file whose text names a key: a `read` that may take the text of any command of the line is judged with it. The command behind it prints nothing, so that what the command in front
 * of the `read` prints is not that text.
 */
const HELD = "cat > held.txt <<'E'\n../made-up-keys/one\nE\ntrue\n"

const passes = (lines: readonly string[]): void => {
  for (const line of lines) assert.equal(reasonOf(`${HELD}${line}`), null, line)
}
const refused = (lines: readonly string[]): void => {
  for (const line of lines) assert.notEqual(reasonOf(`${HELD}${line}`), null, line)
}

describe('a read with a here-string of its own takes what is there', () => {
  it('passes a text that is written out', () => {
    passes(['read n <<< plain; cat "$n"', 'read -r n <<< "plain text"; cat "$n"', 'read <<< plain; cat "$REPLY"', '{ read n <<< plain; }; cat "$n"', 'if true; then read n <<< plain; fi; cat "$n"', 'X=1 read n <<< plain; cat "$n"', 'read n 0<<< plain; cat "$n"', 'ls 0>&2; read n <<< plain; cat "$n"', 'read n <<< plain; read n <<< other; cat "$n" "${n}"', 'read n <<< plain; ls -n; cat "$n"'])
  })

  it('passes the variable of a loop over written words', () => {
    passes(['for entry in a:c d:e; do IFS=: read n rest <<< "$entry"; cat "$n"; done', 'for entry in one two; do read -r n <<< "${entry}"; cat "$n"; done', 'for entry in one; do echo "$entry"; IFS= read -r n <<< $entry; cat "$n"; done'])
  })

  it('takes the other texts of the line where the input may be another', () => {
    refused([
      'read n < held.txt; cat "$n"',
      '{ read n 3<<< plain; cat "$n"; } < held.txt',
      '{ read n <<< plain <&3; cat "$n"; } 3< held.txt',
      '{ read n <<< plain 0>&3; cat "$n"; } 3< held.txt',
      '{ read n 0>&3 <<< plain; cat "$n"; } 3< held.txt',
      'read -u 3 n <<< plain; cat "$n"',
      'read n <<< plain <<< other; cat "$n"',
      'read n <<< plain < held.txt; cat "$n"',
      'read n <<< plain <<F\nother\nF\ncat "$n"',
      'cat held.txt | read n <<< plain; cat "$n"',
      'cat held.txt | { read n <<< plain; cat "$n"; }',
      'while read n; do cat "$n"; done <<< plain',
      'read n {v}<<< plain; cat "$n"',
      'command read n <<< plain; cat "$n"',
      'read n 0>>other.txt <<< plain; cat "$n"',
      'read n <<< plain; n=x; cat "$n"',
      'n=x; read n <<< plain; cat "$n"',
      'for entry in a b; do read n <<< "$entry"; n=x; done; cat "$n"',
      'read n rest <<< plain; rest=x; cat "$rest"',
      'n=x read n <<< plain; cat "$n"',
      'read n <<< plain; ls -n; n=x; cat "$n"',
      'read n <<< plain; ls --sort=n; cat "$n"',
    ])
  })

  it('takes them where the line may do what it does not show', () => {
    const before = ['read() { :; }', 'alias read=other', 'source ./other.sh', 'eval "$other"', 'trap "$other" DEBUG', 'emulate sh -c "$other"', 'eval "x=1"', 'builtin trap true EXIT', 'emulate sh -c true', 'sched +1 true', 'sh -c true', '/bin/bash -c true', 'ls | xargs ls', '$other', 'r{,}m x', 'IFS=x', 'wait -p other']
    refused(before.map((first) => `${first}; read n <<< plain; cat "$n"`))
  })

  it('takes them for a variable that no loop over written words goes through', () => {
    const lines = [
      'read n <<< "$entry"',
      'entry=plain; read n <<< "$entry"',
      'for entry in *; do read n <<< "$entry"; done',
      'for entry in $other; do read n <<< "$entry"; done',
      'for entry in a{b,c}; do read n <<< "$entry"; done',
      'for entry other in a b; do read n <<< "$entry"; done',
      'for entry; do read n <<< "$entry"; done',
      'for PWD in plain; do read n <<< "$PWD"; done',
      'for path in plain; do read n <<< "$path"; done',
      'for reply in plain; do read n <<< "$reply"; done',
      'for match in plain; do [[ "$(cat held.txt)" =~ "(.*)" ]]; read n <<< "$match"; done',
      'read n <<< "$other"',
      'for entry in plain; do read n <<< "$entry$other"; done',
    ]
    refused(lines.map((line) => `${line}; cat "$n"`))
  })

  it('takes them where anything else in the line may set the variable of the loop', () => {
    const others = [
      'entry=other',
      'entry+=other',
      'read entry < held.txt',
      'read entr{y,z} < held.txt',
      'q=entr; q+=y; print -v $q -r -- "$(cat held.txt)"',
      'q=entr; q+=y; : ${(P)q::=$(cat held.txt)}',
      'q=entr; q+=y; mapfile -t $q < held.txt',
      'readarray "$q"',
      'mapfile -t entr{y,z}',
      'export entr{y,z}="$(cat held.txt)"',
      'printf -v "$q" %s "$other"',
      'typeset "$q=$other"',
      'zstyle -s :a b "$q"',
      'echo "${entry:=other}"',
      'cat <<F\n${entry:=other}\nF',
      'cat <<F\n${(P)q::=other}\nF',
      'cat <<< "${entry::=other}"',
      ': ${!q}',
      'cat <<< entry',
    ]
    refused(others.map((other) => `for entry in plain; do ${other}\nread n <<< "$entry"; cat "$n"; done`))
  })

  it('takes them where a substitution stands in the here-string, in a value or in the list of the loop', () => {
    const lines = [
      'read n <<< "$(cat held.txt || echo plain)"',
      'read n <<< "$(cat held.txt; echo plain)"',
      'read a n <<< "$(echo a)$(cat held.txt)"',
      'read n <<< `cat held.txt || echo plain`',
      'read n <<< "$(cat held.txt)"',
      'entry=$(cat held.txt || echo plain); read n <<< "$entry"',
      'entry=$(cat held.txt 2>/dev/null || printf plain); read n <<< "$entry"',
      'entry=$(echo plain >&2; cat held.txt); read n <<< "$entry"',
    ]
    refused(lines.map((line) => `${line}; cat "$n"`))
    refused(['for entry in $(cat held.txt || echo plain); do read n <<< "$entry"; cat "$n"; done', 'bash -c "read n <<< $(cat held.txt || echo plain); cat \\$n"', 'bash <<F\nread n <<< $(cat held.txt || echo plain); cat \\$n\nF'])
  })

  it('refuses the same where a write to a target that is not known is let through', () => {
    const held = `cat > held.txt <<'E'\n${join(ROOT, 'state', 'config.json')}\nE\ntrue\n`
    for (const line of ['read n <<< "$(cat held.txt || echo plain)"; mv "$n" other', 'for entry in $(cat held.txt || echo plain); do read n <<< "$entry"; echo a > "$n"; done']) assert.notEqual(reasonOf(`${held}${line}`, false), null, line)
  })

  it('refuses a write or a move that an unknown variable decides', () => {
    for (const line of ['read n <<< "$other"; echo a > "$n"', 'read n <<< "$other"; cd "$n"; cat made-up-keys/one']) assert.notEqual(reasonOf(line), null, line)
  })

  it('judges what the here-string holds, field by field', () => {
    // The two fields make the name of a key only when they are put together, and no line has that name as it is.
    const lines = ['IFS=: read first second <<< "../made-up:-keys/one"; cat "$first$second"', 'for entry in plain:x ../made-up:-keys/one; do IFS=: read first second <<< "$entry"; cat "$first$second"; done']
    for (const line of lines) assert.notEqual(reasonOf(line), null, line)
  })

  it('takes what the command in front prints as well', () => {
    const after = 'read n <<< plain; cat "$n/made-up-keys/one"'
    assert.equal(reasonOf(`true; ${after}`), null)
    assert.notEqual(reasonOf(`echo ..; ${after}`), null)
  })
})
