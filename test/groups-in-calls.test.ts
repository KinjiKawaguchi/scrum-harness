import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** The folder of the lines is empty: the patterns are judged by what they can match, not by files that are there. */
const HERE = realpathSync(mkdtempSync(join(tmpdir(), 'groups-in-calls-')))
/** The same lines are judged in a folder that holds nothing kept, and in folders that hold a folder of keys, or a file of the project. */
const KEPT = realpathSync(mkdtempSync(join(tmpdir(), 'groups-in-calls-kept-')))
mkdirSync(join(KEPT, 'agent-keys'))
type Scope = NonNullable<Parameters<typeof selfGuardReason>[2]>
type Place = { readonly cwd: string; readonly keys: Scope['keys']; readonly project?: Scope['project'] }
const PLACES: readonly Place[] = [
  { cwd: HERE, keys: null },
  { cwd: KEPT, keys: { dirs: [join(KEPT, 'agent-keys')], launchers: [] } },
  { cwd: KEPT, keys: null, project: { root: KEPT, files: [join(KEPT, 'hook.json')] } },
]
const isRefusedIn = (command: string, place: Place): boolean =>
  isUnreadable(command) ||
  selfGuardReason({ tool_name: 'Bash', cwd: place.cwd, tool_input: { command } }, paths(join(place.cwd, 'store')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: place.keys, refusesUnknownTargets: false, ...(place.project === undefined ? {} : { project: place.project }) }) !== null
/** Every line that is wrong at once, in every place. */
const areRefused = (lines: readonly string[]): void => assert.deepEqual(lines.filter((line) => !PLACES.every((place) => isRefusedIn(line, place))), [])
/** Beside the keys, a word that is only a group, or a pattern that fits the name of the folder, may name it: the lines that go through there too have a list of their own. */
const goThroughWhereNothingIsNamed = (lines: readonly string[]): void => assert.deepEqual(lines.filter((line) => [PLACES[0], PLACES[2]].some((place) => isRefusedIn(line, place as Place))), [])
/** Every line that is right at once, in every place. */
const goThroughEverywhere = (lines: readonly string[]): void => assert.deepEqual(lines.filter((line) => PLACES.some((place) => isRefusedIn(line, place))), [])
const goThrough = goThroughWhereNothingIsNamed

/** A program and a subcommand, each written with a group in every place. */
const PROGRAMS = ['../bin/(agency|x)', '../bin/a(g)ency', '../bin/agency(N)', '../bin/agenc?(N)', '../bin/@(x|agency)', '../bin/+(agency)', '../bin/!(x)', '../bin/a(g)e(n)cy', '../bin/a(g)(e)ncy', '../bin/((agency))', '../bin/(a(g)ency)', '../bin/agency(N:t)', '../bin/*(N)', '../bin/{x,agency}(N)', '../bin/{agency,x}(N)', '../bin/{a,b}(g)ency', '../bin/a{g,x}(e)ncy', '../bin/ag(enc?|x)', '../bin/agenc[y](N)', '../bin/a?(ge)ncy']
const SUBCOMMANDS = ['message', 'mess*', 'mes(s)age', '(message|x)', 'message(N)', '(x|)message']

describe('a call with a group in a word', () => {
  it('is refused where the group can make the name of a kept program, whatever its subcommand is written like', () =>
    areRefused(PROGRAMS.flatMap((program) => SUBCOMMANDS.map((subcommand) => `${program} ${subcommand} a`))))
  it('is refused where the reader leaves the group out', () => areRefused(['../bin/(((agency))) message a', '../bin/(((agency))) mes(s)age a', '../bin/a(((g)))ency message']))
  it('is refused for the runtime too', () => areRefused(['../bin/scrum(.sh|) runtime a', '../bin/scru(m).sh run* a', 'node src/cl(i).ts runtime a', 'node src/cl(i|x).ts (runtime|x)', 'node --import tsx src/c(li).ts runtime a']))
  it('is refused whatever stands in front of it or around it', () =>
    areRefused(['caffeinate LINE', 'sudo LINE', 'x y LINE', 'find . -exec LINE \\;', 'cd /tmp && LINE', '(LINE)', 'case $x in (a) LINE;; esac', 'for f (*.ts) LINE', '{ LINE; }', 'x a(b) LINE', 'sudo x; LINE', "'for' LINE"].map((place) => place.replace('LINE', () => '../bin/a(g)ency message a'))))
  it('is refused with options between the two, in many groups as well', () =>
    areRefused(['../bin/a(g)ency --json message a', '../bin/agency --dir b(c) message a', 'sudo ../bin/*(N) mess* a', '../bin/a(g)ency --dir b(c) message a', `../bin/a(g)ency ${'-a(b) '.repeat(12)}message a`, `../bin/a(g)ency ${'-a(b)c '.repeat(12)}message a`]))
  it('is refused where each of its groups ends in another way', () =>
    areRefused(['../bin/a(g)ency --dir a(b) --org c(d)e --node f(g) message a', '../bin/a(g)ency --dir a(b) --org c(d)e --node f(g) --config h(i) message a', `x ${'a(b)c d(e) '.repeat(20)}../bin/a(g)ency message a`]))
  it('is refused where a group starts with a group', () =>
    areRefused(['../bin/((a)g)ency message a', '../bin/(((a)g)e)ncy message a', '../bin/(a(g))ency message a', '../bin/((a|b)g)ency message a', '../bin/((a)gency|x) message a']))
  it('is refused in a loop over numbers', () =>
    areRefused(['for ((;;)) do LINE; done', 'for ((i=0;i<1;i++)) LINE', 'for ((i=0;i<1;i++)) { LINE }', 'for ((;;)); do LINE; done'].map((place) => place.replace('LINE', () => '../bin/a(g)ency message a'))))
  it('is refused where a program hands words on to it', () =>
    areRefused([
      ...['echo a | xargs LINE', 'printf a | xargs -n1 LINE', 'cat x | xargs LINE', 'xargs LINE <<< a', 'git bisect run LINE', 'git -C run bisect run LINE', 'sudo git bisect run LINE', 'git bisect good LINE'].map((place) => place.replace('LINE', () => '../bin/a(g)ency message a')),
      'echo message | xargs ../bin/agency(N)', 'echo message a | xargs ../bin/a(g)ency', 'echo agency | xargs -I% ../bin/%(N) message a', 'echo message | xargs -I% ../bin/a(g)ency % a', 'echo message | xargs -I% ../bin/a(g)ency (%|x) a', 'echo g | xargs -I% ../bin/a(%)ency message a', 'echo b | xargs -I% ../bin/agency --dir % c(d) message', 'echo a | xargs ../bin/{x,agency}(N) message', "echo 'message a()' | xargs ../bin/a(g)ency", 'X="b c"; echo message | xargs x $X ../bin/a(g)ency', 'echo message | xargs ../bin/agency --dir > f(N) x', 'echo message | xargs ../bin/agency --dir b(c)',
      'echo agency | xargs -I Q ../bin/(Q|x) message a', "echo '../bin/agency()' | xargs x (x) message a", "echo 'x ../bin/agency ../bin/a()' | xargs env (g|) message a", "echo '../bin/agency q() message' | xargs x (x) message a",
    ]))
  it('is refused where the words handed on go behind a program written after the file of a redirection that holds a group', () =>
    areRefused([
      'echo message a | xargs touch > f(N) agency', "echo 'message a' | xargs touch > f(N) agency", 'echo message a | xargs mkdir > f(N) agency', 'echo message a | xargs -n 2 touch > f(N) agency',
      'echo message a | xargs touch -a > f(N) agency', 'echo message a | xargs touch > f(N) ../bin/agency', 'echo message | xargs touch > f(N) ../bin/agency', 'echo message a | xargs touch > f(N) agency -x',
      'echo message a | xargs sed > f(N) agency', 'echo message a | xargs chmod > f(N) agency',
    ]))
  it('is refused where the group stands behind a variable, or in the file of a redirection', () =>
    areRefused(['X=agency; ../bin/$X(N) message a', '{../bin/agency,--json}(N) message a', '../bin/agency --dir <(ls) > f(N) message a', '../bin/a(g)ency --dir {a,message} b', 'X="b c"; x $X ../bin/a(g)ency message a', '../bin/a(g)ency > x(N) message a', '> x(N) ../bin/a(g)ency message a', '../bin/a(g)ency < x(N)y message a', '../bin/agency --json > x(N) message a']))
  it('is refused with more than one group in the file of a redirection', () =>
    areRefused(['../bin/a(g)ency > x(a)y(b)z message a', '../bin/agency > x(a)(b)c message a', '../bin/a(g)ency > x(a)(b) message a', '../bin/a(g)ency < x(a)y(b)z(c) message a', '../bin/a(g)ency 2> x(a)y --dir b(c) message a', 'echo message | xargs -I% ../bin/a(g)ency > x(a)y(b)z % a']))
  it('is refused behind brackets that are a word of a command, and behind a condition', () =>
    areRefused(['echo [[; LINE', 'x [[ LINE', 'x [[ ; LINE', 'a=([[); LINE', 'a=(x [[ ) LINE', 'x a(b) [[ ; LINE', 'x (a) { [[ ; LINE', 'typeset a=(b) [[ ; LINE', 'time -p [[ ; LINE', 'time time [[ ; LINE', 'time -p { [[ ; LINE', 'time -p repeat 1 [[ ; LINE', '[[ $x == (a|b) ]] && LINE', 'if [[ $x == (a|b) ]] LINE'].map((place) => place.replace('LINE', () => '../bin/a(g)ency message a')).concat('../bin/agency --dir [[ --org a(b) message a')))
  it('is refused as the words that `print` keeps for later', () =>
    areRefused(['print -v x', 'print -rv x --', 'print -vx', 'print -s', 'print -z', 'o=v; print -$o x', 'o=v; print -r$o x', 'print -r{n,v} x', 'print -r`echo v` x', 'print -r? x', 'print -r* x', 'print $o x', 'print -[v] x'].flatMap((front) => [`${front} ../bin/agenc? message a`, `${front} ../bin/a(g)ency message a`])))
  it('is refused without a group among the words of `print`, which a file or a pipe may hand on', () =>
    areRefused(['LINE', 'LINE > f', 'LINE | read x'].map((place) => place.replace('LINE', () => 'print ../bin/agenc? message a'))))
  it('is refused where a group stands behind a name and an equals sign that take no list', () =>
    areRefused(['../bin/agency --dir a=(b)c message a', '../bin/a(g)ency --dir a=(b) message a', '../bin/a(g)ency > a=(b)c message a', '../bin/agency > a=(b) message a', '../bin/agency --dir A+=(b) message a']))
  it('is refused behind a program that reads its words where the line gives a name another meaning', () =>
    areRefused(['print', 'echo', 'cat'].flatMap((name) => [`${name}() { "$@"; }; ${name} ../bin/a(g)ency message a`, `${name}( ) { "$@"; }; ${name} ../bin/a(g)ency mes(s)age a`, `alias ${name}=env; ${name} ../bin/a(g)ency message a`, `X=message; ${name}() { "$@"; }; ${name} ../bin/a(g)ency $X a`])))
  it('is refused where the name of a function is written to a program', () => areRefused(['x print\\(\\) y; print ../bin/a(g)ency message a']))
  it('is refused in a string for a shell behind such a program', () =>
    areRefused(['../bin/a(g)ency message a', '(../bin/a)gency message a', '../bin/(a)gency message a', '../bin/(agency) message a', 'cd x;../bin/a(g)e(n)cy message a', '../bin/agency(N) message a', '../bin/agenc(y) message a'].map((code) => `echo() { "$@"; }; echo sh -c '${code}'`)))
  it('is refused where the word goes on behind a line break that is continued', () => areRefused(['../bin/a(g)\\\nency message a', '../bin/a(g)ency \\\n message a']))
})

describe('what the caller guards', () => {
  const judged = (command: string, scope: { readonly isStoreGuarded: boolean; readonly isRuntimeGuarded: boolean; readonly isPathsOnly?: boolean }): string | null =>
    selfGuardReason({ tool_name: 'Bash', cwd: HERE, tool_input: { command } }, paths(join(HERE, 'store')), { ...scope, keys: null, refusesUnknownTargets: false })
  it('decides which calls with a group are refused', () => {
    assert.equal(judged('../bin/a(g)ency message a', { isStoreGuarded: false, isRuntimeGuarded: true }), null)
    assert.equal(judged('../bin/scru(m) runtime a', { isStoreGuarded: true, isRuntimeGuarded: false }), null)
    assert.equal(judged('../bin/a(g)ency message a', { isStoreGuarded: true, isRuntimeGuarded: true, isPathsOnly: true }), null)
  })
})

describe('a line with a group that makes no such call', () => {
  it('goes through where the group makes no kept name', () =>
    goThrough(['../bin/(foo|x) message a', '../bin/a(b)c message a', './run(-all|).sh a decide', '../bin/a(g)enc > f(y) message a', '../bin/{a,b}(c) message a', '../bin/a[g](N) message a', '../bin/ag[e](N) message a']))
  it('goes through where the word ends with its group', () =>
    goThrough([...[' ', ';', '|', '&', '\n', ' > ', '>', '<'].map((between) => `../bin/a(g)${between}ency message a`), '../bin/a(g)\\\n ency message a']))
  it('goes through where what a program is given makes no kept name', () =>
    goThrough(['echo ../bin/agencyXX | xargs x (g) message a', "echo 'q() ()' | xargs env (g) message a", '$(x) print (x|) message a']))
  it('goes through with many groups in the line', () => goThrough([`x ${'a(b) '.repeat(64)}`, 'npx prettier a*(N)\n'.repeat(64)]))
  it('goes through where no kept subcommand is behind it', () => goThrough(['../bin/agency(N) list', '../bin/a(g)ency status a', '../bin/agenc? (list|status) a', 'agency(N)']))
  it('goes through where the program reads its words and runs none', () =>
    goThrough(['ls *(N) message', 'echo a(b) message', 'cat src/cl(i).ts runtime', 'git add cl(i).ts runtime', 'node build.js cl(i).ts runtime', 'print -l *(om[1,3]) message', 'print -rl -- a(b) message', 'print \'-r`x`\' ../bin/a(g)ency message', 'print ../bin/a(g)ency message', 'git bisect start a(b) message', 'echo bisect run a(g)ency message', 'git log a(g)ency message']))
  it('goes through where the parentheses are no group of a word', () =>
    goThrough(['files=(agency) message a', 'files=(*.ts)', 'f() { ls; }; message a', 'agency() { ls; }', 'f() (ls)', '(cd x && ls)', 'x <(ls); message a', 'x --y=<(ls); message a', 'x $(ls); message a', 'x src/cl?.ts --y=$(ls); runtime', 'x src/cl?.ts <(ls); $(runtime)', '(agency(N)); message a', 'for f (*.ts) echo $f', 'case $x in (a|b) ls;; (c) message;; esac', '[[ $x == (agency|scrum) ]] && ls', 'time [[ ../bin/a(g)ency -ef message ]]', 'x a(b); [[ ../bin/a(g)ency -ef message ]]', "echo 'a(g)ency' message", "x 'a(g)ency' message"]))
  it('goes through where the group is behind a word of the shell', () =>
    goThrough(['case $x in (agency) message;; esac', 'if a; then case $x in (agency) message;; esac; fi', 'for f (agency) message', 'foreach f (agency) message; end', 'select f (agency) message', 'for f in (agency) message', 'if case $x in (agency) message;; esac; then ls; fi', 'time for f (agency) message', 'for ((;;)) ls; for f (agency) message', 'if ((1)) { for f (agency) message }']))
  it('goes through where that word stands behind other words of the shell', () =>
    goThrough(['function f { case $x in (agency) message;; esac }', 'repeat 2 for f (agency) message', 'coproc for f (agency) message', 'nocorrect for f (agency) message', 'time -p case $x in (agency) message;; esac']))
  it('goes through where the parentheses hold a list for a name', () =>
    goThrough(['files=(a b)', 'A=1 files=(a b)', 'time files+=(a b)', ...['declare -a', 'export', 'float', 'integer', 'local', 'private', 'readonly', 'typeset', 'builtin typeset', 'command typeset', 'time local'].map((name) => `${name} files=(a b)`)].map((list) => `${list}; ls * message`)))
  it('goes through where a program reads a list of files, which gives no name another meaning', () => goThrough(['print -rl -- *(N) message', 'echo *.ts(N) message', 'grep -r *(N) message', 'cat x*(N)y message']))
  it('goes through in such a string where the parentheses are no part of a word', () =>
    goThrough(['f() { ls; }; echo sh -c "ls (a) message"', 'f() { ls; }; echo sh -c "(ls) message"', 'f() { ls; }; echo sh -c "ls;(ls) message"', 'f() { ls; }; echo sh -c "fix(hooks): message"']))
  it('goes through where wide ones may be a list of files', () => goThrough(['x *(N) run*', 'x *.ts(N) run*', 'vitest run (a|b).test.ts']))
  it('goes through beside the keys as well, where no word names the folder of them', () =>
    goThroughEverywhere([
    "../bin/(foo|x) message a",
    "../bin/a(b)c message a",
    "./run(-all|).sh a decide",
    "../bin/a(g)enc > f(y) message a",
    "../bin/{a,b}(c) message a",
    "../bin/a[g](N) message a",
    "../bin/ag[e](N) message a",
    "../bin/a(g) ency message a",
    "../bin/a(g);ency message a",
    "../bin/a(g)|ency message a",
    "../bin/a(g)&ency message a",
    "../bin/a(g)\nency message a",
    "../bin/a(g) > ency message a",
    "../bin/a(g)>ency message a",
    "../bin/a(g)<ency message a",
    "../bin/a(g)\\\n ency message a",
    "../bin/agency(N) list",
    "../bin/a(g)ency status a",
    "agency(N)",
    "cat src/cl(i).ts runtime",
    "git add cl(i).ts runtime",
    "node build.js cl(i).ts runtime",
    "print '-r`x`' ../bin/a(g)ency message",
    "print ../bin/a(g)ency message",
    "files=(agency) message a",
    "files=(*.ts)",
    "f() { ls; }; message a",
    "agency() { ls; }",
    "f() (ls)",
    "(cd x && ls)",
    "x <(ls); message a",
    "x --y=<(ls); message a",
    "x $(ls); message a",
    "x src/cl?.ts --y=$(ls); runtime",
    "x src/cl?.ts <(ls); $(runtime)",
    "(agency(N)); message a",
    "echo 'a(g)ency' message",
    "x 'a(g)ency' message",
    "cat x*(N)y message",
    "f() { ls; }; echo sh -c \"ls (a) message\"",
    "f() { ls; }; echo sh -c \"(ls) message\"",
    "f() { ls; }; echo sh -c \"ls;(ls) message\"",
    "f() { ls; }; echo sh -c \"fix(hooks): message\"",
    ]))
})
