import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { allCommands } from '../src/hooks/command-reach.ts'
import { isOnlySet, keepLineWords, maySetAKind } from '../src/hooks/only-set.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'scrum-braced-')))
const START = join(ROOT, 'dev', 'work')
const KEYS = join(ROOT, 'dev', 'made-up-keys')
for (const dir of [START, KEYS]) mkdirSync(dir, { recursive: true })

const reasonOf = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: START, tool_input: { command } }, paths(join(ROOT, 'state')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: true })

/** A file that is written with a move in its text, which counts only where the line may run a value. */
const WRITTEN = "cat > notes.sh <<'E'\ncd web && ls\nE\n"
/** A name that reaches the keys only from a folder above the one of the session. */
const AFTER = '\ncat made-up-keys/one'

const passes = (lines: readonly string[]): void => {
  for (const line of lines) assert.equal(reasonOf(`${WRITTEN}${line}${AFTER}`), null, line)
}
const refused = (lines: readonly string[]): void => {
  for (const line of lines) assert.notEqual(reasonOf(`${WRITTEN}${line}${AFTER}`), null, line)
}

/** Whether the value of the word `name=...` in the brace group of the line is taken for one that is only set. The line is read and not judged. */
const isTaken = (line: string, name = 'FIRST'): boolean => {
  const group = keepLineWords(allCommands(line), line).find(({ words }) => words[0] === '{' && words[1]?.startsWith(`${name}=`) === true)
  assert.notEqual(group, undefined, line)
  return isOnlySet(group?.words ?? [], 1)
}
const notTaken = (lines: readonly string[]): void => {
  for (const line of lines) assert.equal(isTaken(line), false, line)
}

describe('a word behind a brace that only gives a variable a value runs nothing', () => {
  it('passes a group that sets one variable or more before its command', () => {
    passes(['{ FIRST=$1 ls; }', '{ FIRST=$1 SECOND=$2 ls; }', '{ { FIRST=$1 ls; }; }', '{ FIRST+=$1 ls; }', 'FIRST=$1 ls'])
  })

  it('takes a part of a path for no command', () => {
    passes(['ls /private/tmp/export.d; { FIRST=$1 ls; }', 'ls ./local-notes lib/declare.sh; { FIRST=$1 ls; }', 'ls /opt/export; { FIRST=$1 ls; }', 'ls local/notes; { FIRST=$1 ls; }'])
  })

  it('counts a value that is run, wherever it stands', () => {
    refused(['{ $cmd; }', '{ FIRST=a $cmd; }', '{ FIRST=$a $cmd; }', 'eval FIRST=$cmd', '{ eval FIRST=$1; }', '{ command FIRST=$1; }', '{ builtin FIRST=$1; }'])
  })

  it('counts a word with a quote or a backslash, which is the name of a command', () => {
    refused(['{ "FIRST"=$1; }', "{ FIRST'='$1; }", '{ \\FIRST=$1; }', '{ FIRST="$1"; }', '{ $name=b; }', '{ FIRST[$i]=1; }'])
  })

  it('counts a word that is not written in the line itself', () => {
    refused(["trap '{ FIRST=$1; }' EXIT", "emulate sh -c '{ FIRST=$1; }'", "sh_text='{ FIRST=$1; }'; eval $sh_text"])
  })

  it('tells a line that can give a name a kind', () => {
    const kinds = ['declare -i FIRST', 'typeset -i FIRST', 'local -i FIRST', 'integer FIRST', 'readonly OTHER=1', 'export OTHER=1', 'float FIRST', 'let FIRST=1', 'eval "typeset -i FIRST"']
    for (const kind of kinds) assert.equal(maySetAKind(allCommands(`${kind}; { FIRST=$1; }`)), true, kind)
    assert.equal(maySetAKind(allCommands('{ FIRST=$1; }')), false)
  })

  it('counts the word in such a line', () => {
    refused(['readonly OTHER=1; { FIRST=$1; }'])
  })

  it('takes no word for one that is only set where the line works out a sum', () => {
    const sums = [
      '(( FIRST = 1 ))', 'echo $((FIRST = 1))', 'cat <<E\n$((FIRST = 1))\nE', 'echo $[FIRST = 1]',
      "(( FIRST = 1 )); cat <<'E'\n(\nE", "echo $[FIRST = 1]; cat <<'E'\n[\nE", "cat <<'E'\n((\nE\n(( FIRST = 1 ))", '(\\\n( FIRST = 1 ))', 'echo $(\\\n(FIRST = 1))',
      '[[ FIRST=1 -eq 1 ]]', '[ FIRST=1 -eq 1 ]', 'test FIRST=1 -eq 1', 'if test FIRST=1 -eq 1; then :; fi', ': ${PATH:FIRST=1}', 'other[FIRST=1]=2', ': $argv[FIRST=1]',
      'repeat FIRST=1 true', 'printf %d FIRST=1', '{ printf %d FIRST=1; }', 'print -f %d FIRST=1', 'shift FIRST=1', 'return FIRST=1', 'exit FIRST=1', 'break FIRST=1', 'continue FIRST=1',
      'logout FIRST=1', 'read -t FIRST=1 other', 'read -rt FIRST=1 other', 'IFS= read -r -t FIRST=1 other',
      'cat <<F\n${PATH:FIRST=1}\nF', 'cat <<F\n$argv[FIRST=1]\nF',
      ': ${(l.FIRST=1.)PWD}', ': *([FIRST=1])', 'exec {FIRST}</dev/null', 'cat <<F\n${(l.FIRST=1.)PWD}\nF',
    ]
    notTaken(sums.map((sum) => `${sum}\n{ FIRST=$1; }`))
  })

  it('takes a word that only stands as an argument for no sum', () => {
    passes(['npm test; timeout 5 npx playwright test -c zz; { FIRST=$1 ls; }', 'grep printf notes.txt; { FIRST=$1 ls; }', 'read -r other <<< plain; { FIRST=$1 ls; }'])
  })

  it('takes a value of plain characters and names', () => {
    passes(['{ FIRST=$1 SECOND=${other} THIRD=$2 ls; }', '{ FIRST=${2} ls; }', '{ FIRST=a/$other ls; }'])
  })

  it('takes no value that works something out, or that has something behind a name, for one that is only set', () => {
    assert.equal(isTaken('{ FIRST=$other; }'), true)
    const values = ['${x@P}', '$(cat n.txt)', '`cat n.txt`', '${!x}', '${x/a/b}', '${x#a}', '${b:$x}', '${b[$x]}', '${b:0:$x}', '${b:x}', '$b:h', '$1:h', '$other:e', '${other}$1:h', '$b[x]', '~$x']
    notTaken(values.map((value) => `{ FIRST=${value}; }`))
    notTaken(['{ FIRST=$(cat n.txt) SECOND=$1; }'])
  })

  it('takes double parentheses in the text of a here-document for that text', () => {
    passes(["cat > page.js <<'E'\nf(() => ((1)))\nlist[0] = '${name}'\nE\n{ FIRST=$1; }", "cat <<'A' <<'B'\n((\nA\n((\nB\n{ FIRST=$1; }", "cat > page.js <<'E'\nconst name = `${process.env.SHOT}-x`\nE\n{ FIRST=$1; }"])
  })

  it('takes no name that a shell or a program reads by itself for one that is only set', () => {
    const names = ['PATH', 'path', 'BASH_ENV', 'ENV', 'IFS', 'HOME', 'CDPATH', 'RANDOM', 'SECONDS', 'OPTIND', 'HISTSIZE', 'PROMPT_COMMAND', 'PS4', 'NODE_OPTIONS', 'precmd_functions']
    for (const name of names) assert.equal(isTaken(`{ ${name}=$1; }`, name), false, name)
  })
})
