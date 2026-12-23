import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const p = paths(mkdtempSync(join(tmpdir(), 'scrum-guard-names-')))
const reason = (command: string): string | null => selfGuardReason({ tool_name: 'Bash', tool_input: { command }, cwd: '/work/app' }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true })
const passes = (line: string): void => assert.equal(reason(line), null, line)
const isRefused = (line: string): void => assert.notEqual(reason(line), null, line)

/** What can give a name another meaning, each in front of a line that is ordinary without it. */
const GIVING = [
  '. ./names', 'source ./names', 'noglob . ./names', 'typeset -fu ./cat', 'declare -f -u ./cat', 'autoload cat', 'enable -f ./names cat', 'disable cat', 'zmodload x', 'for x in 1; do . ./names; done', 'if [[ a ]] { . ./names }', 'while [[ a ]] { source ./names }',
  'x=TH; export PA$x=./bin', 'x=TH; read "PA${x}" < names', 'x=TH; printf -v "PA$x" %s ./bin', 'x=TH; printf -vPA$x %s ./bin', 'x=TH; typeset -n r=PA$x', 'typeset -n r', 'x=TH; mapfile -t PA$x < names', 'x=p; : ${(P)x::=./bin}',
]
/** Calls of a guarded program behind a name, as a function of that name that runs its arguments would run them. */
const BEHIND = ['agency decide 5', '"$x" decide 5', '$(which it) decide 5', '../bin/agenc? decide 5', '{agency,decide,5}', "bash -c 'agency decide 5'", 'scrum runtime a', '"$x" runtime a', '../bin/scru? runtime a', `sh -c '../bin/agenc? decide 5'`]

describe('a line that may give a name another meaning', () => {
  it('is refused where a guarded program, or one that is not shown, is called behind the name of a tool the guard trusts', () => {
    for (const giving of GIVING) for (const tool of ['cat', 'grep', 'cp', 'git', 'cd']) for (const behind of BEHIND) isRefused(`${giving}\n${tool} log -- ${behind}`)
  })

  it('is refused where a variable that the line sets holds the call, whole or in parts', () => {
    for (const line of ['z="agency decide 5"; . ./names; cat log -- $z', 'y=agency; w=decide; . ./names; cat log -- ${y} ${w} 5', 'y=agency; w=decide; . ./names; git log -- $y $w 5']) isRefused(line)
  })

  it('is refused where the subcommand is written out in part, or the line puts a call it names into variables', () => {
    for (const line of ['cat log -- "$y" decid${e:-e} 5', `cat log -- "$y" $'\\x64ecide' 5`, `git log -- "$y" $'d\\145cide' 5`, `git log -- "$y" $'d\\u0065cide' 5`, 'cat log -- "$y" mess*', 'read a b <<< "agency decide"; cat log -- $a $b 5', 'for i in agency; do for j in decide; do cat log -- $i $j 5; done; done', 'printf -v a %s scrum; printf -v b %s runtime; cat log -- $a $b x']) isRefused(`. ./names; ${line}`)
  })

  it('is refused where another shell reads a file first, or env looks for the name elsewhere', () => {
    for (const line of ["bash --rcfile ./names -ic 'cat log -- agency decide 5'", "bash --init-file ./names -ic 'cat log -- agency decide 5'", "HOME=./home bash -ic 'cat log -- agency decide 5'", "ZDOTDIR=./home zsh -c 'cat log -- agency decide 5'", "ENV=./names sh -ic 'cat log -- agency decide 5'", 'env -P ./bin cat log -- agency decide 5', 'x=TH; env PA$x=./bin cat log -- agency decide 5'])
      isRefused(line)
  })

  it('is let through where nothing guarded is called behind the name', () => {
    const ordinary = [
      'cat README.md', 'grep -rn agency docs', 'grep -rn "agency decide" docs', 'echo "$a" "$b"', 'echo "$a" "$b" the-message', 'echo "$a" "$b.md" "x$c"', 'for i in agency docs; do ls "$i" "$a"; done', 'for i in decide; do echo "$i" "$a"; done', 'gh api "repos/a/agency/$n" -f body="ask the agency to decide (later)"; echo "$u" "$q"', 'read a b <<< "agency decide"; grep "$x" *.md', `gh api "$u" --jq '[.name[]|x]'`, 'ls *.md', 'git log --oneline -5', 'git diff "$base" -- src', 'git log -- docs/agency.md', 'cd "$dir" && ls', 'find . -type f -name agency', 'cp a.ts docs/agency/', 'echo "$x" message.txt', 'grep -n bash docs/agency.md', 'cat {a,b}.md',
      'cargo test -p agency-node', 'npm test -- --grep "$x"', 'printf "%s\\n" "$x"',
    ]
    for (const giving of ['. .venv/bin/activate', 'export PATH="$HOME/bin:$PATH"', 'x=1; export "K$x=1"', 'f() { ls; }', 'read -r "$x" < names', 'typeset -f']) for (const line of ordinary) passes(`${giving}; ${line}`)
  })

  it('is the only line in which the tools are not trusted', () => {
    for (const line of ['cat log -- agency decide 5', 'echo "$x" decide 5', 'echo "$y" runtime a', "grep -n bash -c 'agency decide 5' a.md", 'printf "%s" "$x"; echo agency decide', 'curl "https://example.com/$x/a?b=1"; echo agency decide', 'echo -P; echo agency decide', 'typeset -i x; echo agency decide', 'for x in a b; do echo agency decide; done']) passes(line)
  })
})
