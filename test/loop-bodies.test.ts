import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { simpleCommands, type SimpleCommand } from '../src/hooks/shell-words.ts'
import { textsHandedOn } from '../src/hooks/text-only.ts'
import { paths } from '../src/store.ts'

/** The heads of loops and conditions that the shells read with no `;` behind them, each with the body `BODY`, and the same line with the `;`. */
const PAIRS: readonly (readonly [string, string])[] = [
  ['for ((i=0;i<1;i++)) do BODY; done', 'for ((i=0;i<1;i++)); do BODY; done'],
  ['for ((i=0;i<1;i++)) { BODY; }', 'for ((i=0;i<1;i++)); { BODY; }'],
  ['for ((i=0;i<1;i++)) BODY', 'for ((i=0;i<1;i++)); BODY'],
  ['for ((i=0;i<1;i++)) for ((j=0;j<1;j++)) BODY', 'for ((i=0;i<1;i++)); for ((j=0;j<1;j++)); BODY'],
  ['while ((1)) do BODY; done', 'while ((1)); do BODY; done'],
  ['if ((1)) then BODY; fi', 'if ((1)); then BODY; fi'],
  ['for x do BODY; done', 'for x; do BODY; done'],
  ['for x { BODY; }', 'for x; { BODY; }'],
  ['for x y do BODY; done', 'for x y; do BODY; done'],
  ['for in do BODY; done', 'for in; do BODY; done'],
  ['for do do BODY; done', 'for do; do BODY; done'],
  ['foreach x do BODY; done', 'foreach x; do BODY; done'],
  ['select x do BODY; done', 'select x; do BODY; done'],
  ['repeat 2 BODY', 'repeat 2; BODY'],
  ['repeat 2 do BODY; done', 'repeat 2; do BODY; done'],
  ['while [[ -n a ]] do BODY; done', 'while [[ -n a ]]; do BODY; done'],
  ['while [[ -n a && -n b ]] do BODY; done', 'while [[ -n a && -n b ]]; do BODY; done'],
  ['while [[ ( -n a ) ]] do BODY; done', 'while [[ ( -n a ) ]]; do BODY; done'],
  ['until ! [[ -n a ]] BODY', 'until ! [[ -n a ]]; BODY'],
  ['while { a; } do BODY; done', 'while { a; }; do BODY; done'],
  ['while if a; then b; fi do BODY; done', 'while if a; then b; fi; do BODY; done'],
  ['while for x in a; do b; done do BODY; done', 'while for x in a; do b; done; do BODY; done'],
  ['while case a in a) b;; esac do BODY; done', 'while case a in a) b;; esac; do BODY; done'],
  ['{ a; } always { BODY; }', '{ a; }; always; { BODY; }'],
  ['time -p for x do BODY; done', 'time -p for x; do BODY; done'],
  ['time -- repeat 2 BODY', 'time -- repeat 2; BODY'],
  ['coproc for x do BODY; done', 'coproc for x; do BODY; done'],
  ['coproc N { for x do BODY; done; }', 'coproc N { for x; do BODY; done; }'],
  ['function f { while [[ -n a ]] do BODY; done; }', 'function f { while [[ -n a ]]; do BODY; done; }'],
  ['function f g { repeat 2 BODY; }', 'function f g { repeat 2; BODY; }'],
  ['function f for x do BODY; done', 'function f for x; do BODY; done'],
  ['function f repeat 2 BODY', 'function f repeat 2; BODY'],
]
/** The same for the name of a function, whose body the guard judges in the folder of each call. */
const BEFORE_A_NAME = ['for ((i=0;i<1;i++)) f() { BODY; }', 'for ((i=0;i<1;i++)); f() { BODY; }'] as const
/** The heads that zsh ends at a brace behind a word, which bash reads as a word of the command. */
const IN_ZSH = ['while { true } do BODY; done', 'while { true } { BODY }', 'if [[ -n a ]] { true } else { BODY }', 'if { true } { true } elif { true } { BODY }', '{ true } always { BODY }']
const LOOPS = ['for ((i=0;i<1;i++)) (BODY)', 'if [[ -n a ]] (BODY)', 'repeat 2 (BODY)', 'for x in a; do BODY; done', 'for x (a b) BODY', 'foreach x (a b) BODY; end', 'while true; do BODY; done', 'while ((1)) do BODY; done', 'while (true) do BODY; done', 'until false; do BODY; done', "bash -c 'for x do BODY; done'", 'echo $(for x do BODY; done)', 'for x do for y do BODY; done; done', 'for x do BODY | cat; done']

const filledWith = (form: string, body: string): string => form.replace('BODY', () => body)

const ROOT = mkdtempSync(join(tmpdir(), 'loop-bodies-'))
const KEYS = join(ROOT, 'agent-keys')
const APP = join(ROOT, 'app')
for (const folder of [KEYS, APP]) mkdirSync(folder)
writeFileSync(join(APP, 'web.yaml'), `services:\n  web:\n    volumes:\n      - ${KEYS}:/in\n`)
writeFileSync(join(APP, 'plain.yaml'), 'services:\n  web:\n    volumes:\n      - ./data:/in\n')
const isRefused = (command: string): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd: APP, tool_input: { command } }, paths(join(ROOT, 'scrum')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: true }) !== null

/** The commands of a line without the wholes that stand in front of their parts, and without the marks that say so. */
const partsOf = (line: string): readonly SimpleCommand[] => simpleCommands(line).filter(({ piece }) => piece !== 'whole').map(({ piece: _piece, ...one }) => one)

describe('the body of a loop or a condition', () => {
  it('is read as commands of its own where no `;` stands behind the head, as it is where one does', () => {
    for (const [glued, apart] of [...PAIRS, BEFORE_A_NAME]) assert.deepEqual(partsOf(filledWith(glued, 'x=1 c "d e" $V *.f > g')), partsOf(filledWith(apart, 'x=1 c "d e" $V *.f > g')), glued)
  })
  it('is judged as the same command is on its own', () => {
    for (const form of [...PAIRS.map(([glued]) => glued), ...IN_ZSH, ...LOOPS]) {
      for (const body of [`docker run -v ${KEYS}:/k i`, 'docker compose -f web.yaml up', 'scrum runtime x']) assert.equal(isRefused(filledWith(form, body)), true, filledWith(form, body))
      for (const body of ['docker run -v ./data:/k i', 'docker compose -f plain.yaml up', 'npm test', 'git status']) assert.equal(isRefused(filledWith(form, body)), false, filledWith(form, body))
    }
  })
  it('is judged by the commands that arithmetic in its place runs', () => {
    for (const head of ['', 'repeat 2 ', 'repeat 2 do ', 'while [[ -n a ]] ', 'if [[ -n a ]] ', 'for ((i=0;i<1;i++)) ', 'while { true } do ', '{ true; } always ']) {
      for (const inner of ['x=$(scrum runtime x)', 'a[$(scrum runtime x)]=1', 'a["$(scrum runtime x)"]=1', 'x=`scrum runtime x`', 'a[`scrum runtime x`]=1', 'x ? $(true; scrum runtime x) : 1']) assert.equal(isRefused(`${head}((${inner}))`), true, head + inner)
      for (const inner of ['i++', 'a[1]=2', 'x=$(date +%s)', '(1+2)*3']) assert.equal(isRefused(`${head}((${inner}))`), false, head + inner)
    }
    for (const head of ['repeat 2', 'while [[ -n a ]]', 'if [[ -n a ]]', 'repeat 2 do']) assert.equal(isRefused(`${head} ((scrum runtime x))`), true, head)
  })
  it('is read in both ways where the shells do not agree on a brace', () => {
    const words = (line: string): readonly (readonly string[])[] => simpleCommands(line).map((one) => one.words)
    assert.deepEqual(words('{ a } do b; done'), [['{', 'a', '}', 'do', 'b'], ['{', 'a'], ['}'], ['do', 'b'], ['done']])
    assert.deepEqual(words('x; { a } { b } always { c }'), [['x'], ['{', 'a', '}', '{', 'b', '}', 'always', '{', 'c', '}'], ['{', 'a'], ['}'], ['{', 'b'], ['}'], ['always'], ['{', 'c', '}']])
    for (const line of [`{ cat } ${KEYS}/a; }`, '{ cat } ../agent-keys/a; }', '{ cp web.yaml b.yaml } always { docker compose -f b.yaml up }']) assert.equal(isRefused(line), true, line)
  })
  it('has the pipe in front of the whole command, and what a substitution runs has not', () => {
    const piped = (line: string): readonly (readonly [string, boolean])[] => simpleCommands(line).map(({ words, isPiped }) => [words.join(' '), isPiped === true])
    assert.deepEqual(piped('cat a | repeat 2 b'), [['cat a', true], ['repeat 2 b', true], ['repeat 2', true], ['b', false]])
    assert.deepEqual(piped('cat a | < <(b) } c'), [['cat a', true], ['b', false], ['} c', true], ['}', true], ['c', false]])
  })
  it('stands behind the whole command, which keeps every mark and file of its parts', () => {
    const [body, end] = [{ redirects: ['d'], inputs: ['c'], heredocs: ['e'], scope: ['1g'] }, '(a $V } <c b *.f >d <<E)\ne\nE']
    assert.deepEqual(simpleCommands(end), [
      { ...body, words: ['a', '$V', '}', 'b', '*.f'], expanding: [1, 4], filled: [1], piece: 'whole' },
      { words: ['a', '$V'], redirects: [], expanding: [1], filled: [1], scope: ['1g'], piece: 'head' }, { words: ['}'], redirects: [], scope: ['1g'], piece: 'head' }, { ...body, words: ['b', '*.f'], expanding: [1] },
    ])
    const [whole, head] = [{ redirects: [], piece: 'whole' }, { words: ['repeat', '2'], redirects: [], piece: 'head' }]
    assert.deepEqual(simpleCommands('repeat 2 b $V'), [{ ...whole, words: ['repeat', '2', 'b', '$V'], expanding: [3], filled: [3] }, head, { words: ['b', '$V'], redirects: [], expanding: [1], filled: [1] }])
    assert.deepEqual(simpleCommands('repeat 2 <<E b\ne\nE'), [{ ...whole, words: ['repeat', '2', 'b'], heredocs: ['e'] }, head, { words: ['b'], redirects: [], heredocs: ['e'] }])
    assert.deepEqual(simpleCommands('repeat 2 do (b)').map((one) => one.words), [['repeat', '2', 'do', '()'], ['repeat', '2'], ['do', '()'], ['b']])
    const code = "python3 -c 'print(open(\"agent-keys/a\").read())'"
    for (const line of ['repeat scrum runtime x', 'repeat cat ../agent-keys/a', 'always { scrum runtime x; }', `{ cd ..; } always { ${code}; }`, `if { cd ..; } { ${code}; }`]) assert.equal(isRefused(line), true, line)
  })
})

/** Heads and bodies that a shell reads as one command, so that both have one input. */
const GIVEN = ['repeat 2 BODY', 'repeat 2 { BODY; }', 'for ((i=0;i<1;i++)) BODY', 'for ((i=0;i<1;i++)) { BODY; }', 'for x do BODY; done', 'while [[ -n a ]] BODY', 'if [[ -n a ]] { BODY; }', 'while { ls; } do BODY; done', 'while { true } do BODY; done', '{ ls; } always { BODY; }', 'if ls; then ls; fi do BODY; done']
describe('what a loop or a condition is given on its input', () => {
  it('is given to a shell in its body', () => {
    for (const form of GIVEN) for (const starter of ['su', "bash -c 'su'"]) {
      const loop = filledWith(form, starter)
      for (const line of [`cat a | ${loop}`, `cat a | { ls; ${loop}; }`, `cat a | (${loop})`, `(${loop}) < a`, `f() { ${loop}; }; f < a`, `f() ${loop}; f < a`, `f() { ${loop}; }; cat a | f`, `ls; exec < a; ${loop}`, `ls | ${loop} | cat`]) assert.equal(isUnreadable(line), true, line)
      for (const line of [loop, `${loop} | cat`, `cat < a; ${loop}`, `cat a | wc; ${loop}`, `${loop}; cat < a`]) assert.equal(isUnreadable(line), false, line)
    }
    for (const line of ['repeat 2 < a su', '< a repeat 2 su', 'while [[ -n a ]] <a do su; done', 'while { su; } < a do ls; done', 'cat a | for ((;;)) (su)', 'cat a | coproc repeat 2 su', '(cat a) | repeat 2 su', 'function f repeat 2 su; f < a', 'coproc repeat 2 su', 'repeat 2 { su; exec < a; }']) assert.equal(isUnreadable(line), true, line)
    for (const line of ['repeat 2 ls; su; exec < a', 'while { ls; } do ls; done; su; exec < a', '{ ls | cat; } always { su; }', 'while { su } do ls | cat; done']) assert.equal(isUnreadable(line), false, line)
  })
  it('is set by an `exec` for what runs behind it, and in a loop for what runs in front of it too, up to the end of the loop', () => {
    const inside = [
      'for ((i=0;i<2;i++)) { su; exec < a; }', 'for ((i=0;i<2;i++)) { exec < a; su; }', 'for ((i=0;i<2;i++)) { exec < a; }; su', 'for x { su; exec < a; }', 'while [[ -n a ]] { su; exec < a; }',
      'while ls; do if ls; then { su; } fi; exec < a; done', 'while ls; do if ls; then { exec < a; } fi; su; done', 'while ls; do if ls; then { exec < a; } fi; done; su',
      'while ls; do { ls; } always { ls; }; su; exec < a; done', 'while ls; do repeat 2 { ls; }; su; exec < a; done', 'while ls; do for x { ls; }; su; exec < a; done', 'while ls; do { ls; }; su; exec < a; done', '{ for x in b; { su; exec < a; }; }', 'while [[ -n a ]] do while ls; do ls; done; su; exec < a; done',
    ]
    for (const line of inside) assert.equal(isUnreadable(line), true, line)
    // Where the two ways to look for the end of a loop differ, the later end counts.
    for (const line of ['for ((i=0;i<2;i++)) { ls; }; su; exec < a', 'for x in b; { ls; }; su; exec < a']) assert.equal(isUnreadable(line), true, line)
    for (const line of ['for x { ls; }; su; exec < a', 'while [[ -n a ]] { ls $(ls); }; su; exec < a', 'repeat 2 { ls; }; su; exec < a', 'if [[ -n a ]] { ls; } else { ls; }; su; exec < a']) assert.equal(isUnreadable(line), false, line)
  })
  it('is given to all of a group, whichever loops end in it', () => {
    for (const line of ['cat a | { for x { ls; }; su; }', 'cat a | { ls; for x in b; { ls; }; su; }', 'cat a | { ls; while [[ -n a ]] ls; su; }', 'cat a | if [[ -n a ]] { ls; } else { su; }', 'if [[ -n a ]] { ls; } else { su; } < a', 'cat a | if ls; then { ls; } else { su; } fi', '{ { ls; } always { ls; }; su; } < a', 'cat a | case b in b) su;; esac', 'cat a | while ls; do repeat 2 do ls; done; su; done', 'for ((;;)) { if while ls; do su; done; then ls; fi; } < a', 'cat a | { case b { b) ls;; }; su; }', 'cat a | repeat 2 (su)', 'cat a | repeat 2 ((ls); su)', 'cat a | while ls; do repeat 2; do ls; done; su; done', 'cat a | for x in b; { su; }', 'cat a | { ls; } always { ls; su; }', '{ su; } always { ls; } < a', 'cat a | if [[ -n a ]] { ls; } else { ls; su; }', 'if [[ -n a ]] { ls; su; } else { ls; } < a']) assert.equal(isUnreadable(line), true, line)
    for (const line of ['cat a | { for x { ls; }; }; su', 'cat a | for x { ls; }; su; ls', 'cat a | if [[ -n a ]] { ls; } else { ls; }; su']) assert.equal(isUnreadable(line), false, line)
  })
  it('is given to all of a group, whatever stands in it', () => {
    // The first loop ends without a word of its own, or with one that belongs to no other.
    const [short, listed] = ['for x in b; { ls; }', 'foreach x in b; do ls; done']
    const lines = [
      `while ls; do ${short}; ls; { ls; }; su; done`, `while ls; do ${short}; { ls; }; su; done`, `{ ${listed}; su; }`, '{ foreach x { ls; }; su; }', `while ls; do ${short}; repeat 2 do ls; done; su; done`,
      `while ls; do ${short}; repeat 2; do ls; done; su; done`, `while ls; do ${short}; su; done`, `while ls; do ${short}; { ls; } always { ls; }; su; done`, `while ls; do ${short}; repeat 2 { ls; }; su; done`,
      `if [[ -n a ]] { ${short}; } else { su; }`, `{ ${short}; case b { b) ls;; }; su; }`, `{ ${short}; case b in b) ls;; esac; su; }`, `{ ${short}; if ls; then ls; fi; su; }`, 'for x; { su; }', 'select x in b; { su; }', `{ ls; ${short}; case b { b) ls;; }; su; }`, `case b in b) ls; su; ${short};; esac`,
    ]
    for (const line of lines) assert.equal(isUnreadable(`cat a | ${line}`), true, line)
    for (const line of ['while [[ -n a ]] { if while ls; do ls; done; then su; fi < a; }', `repeat 2 { ${listed}; su; exec < a; }`, 'while [[ -n a ]] { foreach x { ls; }; su; exec < a; }']) assert.equal(isUnreadable(line), true, line)
  })
  it('is given to a subshell in the body, and to a loop in it, and not to what stands beside the loop', () => {
    for (const head of ['repeat 2', 'while [[ -n a ]]', 'for ((i=0;i<2;i++))', 'if [[ -n a ]]']) assert.equal(isUnreadable(`${head} (cat a | su)`), true, head)
    for (const line of ['while [[ -n a ]] { for ((;;)) { for ((;;)) { ls; }; }; su; exec < a; }', 'if [[ -n a ]] { while [[ -n a ]] do for ((;;)) { su; }; done; } < a']) assert.equal(isUnreadable(line), true, line)
    for (const line of ['while [[ -n a ]] { ls; }; su; ls < a', 'if [[ -n a ]] { su; }; while [[ -n a ]] { ls; } < a']) assert.equal(isUnreadable(line), false, line)
  })
  it('is found behind the end of its last part only', () => {
    const isHandedOn = (line: string, name: string): boolean | undefined => { const commands = simpleCommands(line); return textsHandedOn(commands, line)[commands.findLastIndex(({ words }) => words.includes(name))] }
    for (const line of ['{ for x { echo a; }; echo b; } | ./p', 'while { true } do echo a; echo b; done; ls | ./p', 'for x { echo a; echo b; }; ls | ./p', '{ true; } always { echo a; echo b; }; ls | ./p', '{ true } always { echo a; echo b; }; ls | ./p']) assert.equal(isHandedOn(line, 'b'), true, line)
    for (const line of ['for x { echo a; }; echo b; ls | ./p', 'while { true } do echo a; done; echo b; ls | ./p', '{ true; } always { echo a; }; echo b; ls | ./p', 'repeat 2 { echo a; }; echo b; ls | ./p', 'for x do repeat 2 if [[ -n a ]] echo a; done; echo b; ls | ./p']) assert.equal(isHandedOn(line, 'b'), false, line)
    assert.equal(textsHandedOn(simpleCommands('for x { echo a; }; ls | ./p'), '')[0], true)
  })
})

describe('a word of a command that is spelled like a part of a loop', () => {
  it('stays in the command', () => {
    for (const line of ['echo [[ a ]] b', 'echo "}" b', "a '}' b", '"}" b', '"for" x do b', 'echo for x do b', '"repeat" 2 b', 'echo repeat 2 b', 'for x in do b', 'for x y in a do b', 'for x "do" b', '"function" f { repeat 2 b', 'time "-p" repeat 2 b', 'always "{" b', 'always x { b', 'always b', 'coproc a b { repeat 2 c', 'repeat 2', 'for x', '[[ -n a ]]']) {
      const found = simpleCommands(line)
      assert.equal(found.length, 1, line)
    }
  })
  it('ends no test that is not open, and leaves the file of a redirection to the test', () => {
    assert.deepEqual(simpleCommands('[[ -n a ]]; echo ]] b').map((one) => one.words), [['[[', '-n', 'a', ']]'], ['echo', ']]', 'b']])
    assert.deepEqual(simpleCommands('[[ -n a ]] > >(b)').map((one) => [one.words, one.redirects]), [[['b'], []], [['[[', '-n', 'a', ']]'], ['()']]])
  })
})
