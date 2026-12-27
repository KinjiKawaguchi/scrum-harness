import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { withoutEnd, withoutStart, withReplaced } from '../src/hooks/shell-patterns.ts'
import { paths } from '../src/store.ts'

/** The folders below are only names: nothing is made or read in them. */
const HOME = homedir()
const ABOVE = `${HOME}/made-up-folder`
const p = paths(join(ABOVE, 'scrum'))
const judged = (command: string, refusesUnknownTargets = true): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [join(ABOVE, 'agent-keys')], launchers: [] }, refusesUnknownTargets })

/** `F` is the folder above the keys, `K` the rest of the path of one. */
const written = (line: string): string => line.replace(/(?<!I)F(?!ile)|K/g, (one) => (one === 'F' ? ABOVE : 'agent-keys/one.key'))
const areRefused = (lines: readonly string[], refusesUnknownTargets = true): void => {
  for (const line of lines) assert.notEqual(judged(written(line), refusesUnknownTargets), null, line)
}
const areLeftAlone = (lines: readonly string[]): void => {
  for (const line of lines) assert.equal(judged(line), null, line)
}
const names = (count: number, of: (at: number) => string): string => Array.from({ length: count }, (_, at) => of(at)).join(' ')

describe('a path that the line puts together', () => {
  it('is judged with the text of its variables, wherever the line sets them', () => {
    areRefused(['d=F; cat $d/K', 'export d=F; cat ${d}/K', 'd=F/agent-; e=keys; cat $d$e/one.key', 'a=F; b=$a/agent-keys; cat $b/one.key', 'd=F; d+=/agent-keys; cat $d/one.key', 'd=F; cat < $d/K', 'd=F; cat $d/{x,agent-keys}/one.key',
      'd=F sh -c \'cat $d/K\'', 'x="cat F"; $x/K', 'nd=F; cat ~nd/K', 'n=d; d=F; cat ${!n}/K', 'n=d; d=F; cat ${(P)n}/K', 'printf -v d %s F; cat $d/K', 'd=/tmp; d=F; cat $d/K'])
  })
  it('is judged with a text that is made of the one before it', () => {
    areRefused(['x=F; x=$x/agent-keys; cat $x/one.key', 'x=agent-keys/one.key; x="F/${x}"; cat $x', 'x=F; for i in 1; do x=$x/agent-keys; done; cat $x/one.key', `${names(70, (at) => `x=a${at};`)} x=F; x=$x/agent-keys; cat $x/one.key`])
    areLeftAlone(['export PATH=/a/bin:$PATH; export PATH=/b/bin:$PATH; tsc', 'x=a; x=$x:b; x=$x:c; x=$x:d; echo "$x"', `a=; ${names(20, (at) => `a+=" -f${at}";`)} ls $a`, `x=a; ${names(40, () => 'x=$x$x;')} echo $x`])
  })
  it('is judged with a line of an input that has a space in it', () => {
    areRefused(['read -r d <<E\nF/a b/../agent-keys\nE\ncat "$d/one.key"'])
  })
  it('is judged with each text of a list, a loop, an argument or an input', () => {
    areRefused(['a=(x F); cat "${a[1]}/K"', 'declare -A m=([k]=F); cat ${m[k]}/K', 'for d in /tmp F; do cat $d/K; done', 'set -- F; cat $1/K', 'set -- x y F; shift 2; cat $1/K', 'sh -c \'shift; cat $1/K\' x y F', 'sh -c \'cat $1/K\' x F', 'read d <<< F; cat $d/K', 'echo F | while read d; do cat $d/K; done',
      'while read d; do cat $d/K; done <<< F', 'read d <<E\nF\nE\ncat $d/K', 'IFS=: read a b <<< x:F; cat $b/K', 'echo F | xargs -I% cat %/K', 'echo F | xargs -I % cat %/K'])
  })
  it('is judged with a default, and with what an operation leaves', () => {
    areRefused(['cat ${q:-F}/K', 'cat ${q-F}/K', ': ${d:=F}; cat $d/K', 'd=x; cat ${d:+F}/K', 'd=F/x; cat ${d%/*}/K', 'd=F/x/y; cat ${d%/*/*}/K', 'd=FZaZb; cat ${d%%Z*}/K', 'd=xZF; cat ${d#xZ}/K', 'd=xZyZF; cat ${d##*Z}/K', 'd=a/b/agent-keys; cat F/${d##*/}/one.key', 'd=F/Q; cat ${d/Q/agent-keys}/one.key', 'd=F/aQgent-keQys; cat ${d//Q/}/one.key', 'd=F; cat ${d:0}/K', 'd=xF; cat ${d/#x/}/K', 'd=Fx; cat ${d/%x/}/K', 'd=agent-keys/one.key; cat ${d/#/F/}', 'd=x/K; cat ${d/#*x/F}', 'd=xF; cat ${d:1}/K', 'd=xFyy; cat ${d:1:-2}/K', 'd=F/x/y; cat ${d:h:h}/K', 'd=x/one.key; cat F/agent-keys/${d:t}', 'd=(x F); cat ${d[@]:1}/K'])
    areLeftAlone([written('k=F/x/agent-keys; cat notes/${k##*/}/one.md'), written('d=Fx/y; cat ${d%x/y}ish/one.key'), written('d=a/b/agent-keys; cat F/${d#*/}/one.key')])
  })
  it('is judged with a default where zsh leaves out the name, or has another expansion in its place', () => {
    areRefused(['cat ${:-F}/K', 'cat ${x::=F}/K', ': ${d::=F}; cat $d/K', 'cat ${${x}:-F}/K', 'cat ${$x:-F}/K', 'cat ${$():-F}/K', 'echo x > ${:-F/scrum/config.json}', 'cat < ${x::=F}/K', 'cat < ${d:=F}/a; cat $d/K', 'echo x > ${x::=F/scrum/config.json}'], false)
  })
  it('is judged with the text put in the place of a value that the line does not show', () => {
    areRefused(['cat ${HOME/*/F}/K', 'cat ${HOME/#*/F}/K', 'cat ${x//a/F}/K', 'echo x > ${HOME/*/F/scrum/config.json}'], false)
    areLeftAlone([written('cat ${HOME/F/x}/K')])
  })
  it('is judged with nothing in the place of what the line does not show, in front of it or in it', () => {
    areRefused(['cat ${x}F/K', 'cat $x${y:-F}/K', 'cat $(true)F/K', 'cat F/$x/K', 'cat F/${x%y}K', 'cat ${@}F/K', 'echo x > ${x}F/scrum/config.json', 'grep -r x F/$x/'], false)
    // A value that the line does not show may name the key folder: behind a folder that has one below, reading it is refused, and behind a folder with nothing kept below it passes.
    areRefused(['ls F/$x', 'cat ~/$x/one.key'])
    areLeftAlone([written('ls F/made-nothing/$x'), written('cat $HOME/F/K'), 'cat $x/notes/one.md', 'cat ~/made-nothing/$x/one.key'])
  })
  it('is judged as it is written too, where the guard knows more of a value than the line shows', () => {
    areRefused(['cd F; d=agent-keys; cat ${PWD/zz/x}/$d/one.key', 'cd F; d=agent-keys; cat ${PWD/zz}/$d/one.key', 'cd F; cat "${PWD/ /_}"/${q:-agent-keys}/one.key', 'cd F; for d in agent-keys; do cat < ${PWD//zz/x}/$d/one.key; done', 'cd F; d=agent-keys; cat ${PWD:-/x}/$d/one.key', 'cat F/${x/a/b}/K'], false)
  })
  it('is judged with the value of an expansion that stands in the place of a name, and as it is written', () => {
    areRefused(['d=F; cat ${${d}/zz/y}/K', 'd=F/x; cat ${${d}%/x}/K', 'd=F/x; cat ${${d}:h}/K', 'd=F/x; cat ${${d%/x}}/K', 'd=F; cat ${${d}:-x}/K', 'cd F; d=agent-keys; cat ${${PWD}:-x}/$d/one.key'], false)
    areRefused(['cd F/x; d=..; cat ${${d}:-x}/K'])
  })
  it('is judged where a value names itself, or two name each other', () => {
    areLeftAlone(["x='${!x}'; cat ${!x}/a", 'for x in a b; do x=${!x}; echo ${!x}; done', "x='${!y}'; y='${!x}'; cat ${!x}/a", "x='${${y}:-a}'; y='${${x}:-b}'; cat ${${y}:-a}/a"])
  })
  it('is judged with the first part replaced or with each, at its place and only where it is there', () => {
    areRefused(['d=F/#Qgent-keys; cat ${d//#Q/a}/one.key', 'd=a/agent-keys; cat F/${d:t}/one.key'])
    areLeftAlone([written('d=F/QQagent-keys/one.key; cat ${d/Q/}'), written('d=agent-keys/one.key; cat ${d/#zz/F/}')])
  })
  it('is judged with the folder of a path that ends with a slash', () => {
    areRefused(['cat $(dirname F/x/)/K'])
  })
  it('is judged with the text that a substitution prints', () => {
    areRefused(['cat $(echo F)/K', 'cat `echo F`/K', 'cat $(printf %s F)/K', "cat $(printf '%s/%s\\n' F agent-keys)/one.key", 'cat $(printf -- F)/K', 'cat $(echo $(echo F))/K', 'd=$(echo F); cat $d/K', 'cat $(realpath F)/K', 'cat $(dirname F/x)/K', 'cat F/$(basename x/agent-keys)/one.key', 'cat $(cd F && pwd)/K', 'cat $(ls -d F)/K', 'cat $(cat <<E\nF/K\nE\n)', 'curl file://$(echo ~)/made-up-folder/K'])
  })
  it('is refused as a place to write to as well', () => {
    areRefused(['d=F/scrum; echo x > $d/config.json', 'd=F/scrum; cp a $d/talk/x', 'cp a $(echo F/scrum)/config.json', 'for d in x F/scrum; do rm -r $d/talk; done'])
  })
  it('is refused as a place to write to where unknown places are not', () => {
    areRefused(['d=F; echo x > $d/K', 'f=scrum/config.json; echo x > F/$f', 'echo x > F/$(echo scrum)/talk/a', 'for f in x config; do echo x > F/scrum/$f.json; done'], false)
  })
  it('is judged in each folder that a variable may lead to, and in the ones the line goes to from there', () => {
    areRefused(['d=F; d=x; cd $d; cd agent-keys; cat one.key', 'read d <<< "F x"; cd $d; (cd agent-keys; cat one.key)', 'read d <<< "~ x"; cd $d; cd made-up-folder; cd agent-keys; cat one.key', 'for d in ~ made-up-folder agent-keys; do cd $d; done; cat one.key'])
    areLeftAlone([`d=a; ${names(70, (at) => `d=a${at};`)} cd $d; ls`])
  })
  it('is judged in each folder that a loop goes to, and in the ones it goes to from there', () => {
    areRefused(['for d in x F; do (cd $d && cat K); done', 'for d in F agent-keys; do cd $d; done; cat one.key', 'for d in F agent-keys; do cd $d; cat one.key; done'])
  })
})

describe('a path in the code that an interpreter is given', () => {
  it('is judged as one that is written out, in any of them', () => {
    areRefused([`python3 -c 'import os; os.listdir("F/agent-keys")'`, `node -e 'require("fs").readFileSync("F/K")'`, `perl -e 'open X,"<F/K"; print <X>'`, `ruby -e 'puts IO.read("F/K")'`, `awk 'BEGIN{while((getline l < "F/K")>0) print l}'`, `sqlite3 :memory: "select readfile('F/K')"`, `python3 - <<'E'\nimport shutil\nshutil.copytree("F/agent-keys", "x")\nE`,
      `d=F; python3 -c "print(open('$d/K').read())"`])
  })
  it('is judged where the code puts it together from texts', () => {
    areRefused([`python3 -c 'from pathlib import Path; print((Path.home() / "made-up-folder" / "agent-keys" / "one.key").read_text())'`, `python3 -c 'print(open("F/agent-" + "K".replace("K", "")).read())'`.replace(/"K"\.replace\("K", ""\)/, '"keys/one.key"'), `node -e 'require("fs").readFileSync(require("os").homedir() + "/made-up-folder/agent-keys/one.key")'`])
  })
  it('is not one where it is an expression, or names something else', () => {
    areLeftAlone([`python3 -c 'import re; print(re.sub(r"/[a-z]*/x", "", open("a/b.md").read()))'`, `node -e 'require("fs").readFileSync("src/agent-keys.ts")'`, `git commit -m "say where made-up-folder/agent-keys/one.key is"`])
  })
})

describe('a pattern of the shell', () => {
  it('takes the shortest or the longest start or end, and the first longest part, as bash does', () => {
    const longest = [false, true]
    assert.deepEqual(longest.map((is) => withoutStart('a/b/c', '*/', is)), ['b/c', 'c'])
    assert.deepEqual(longest.map((is) => withoutEnd('a/b/c', '/*', is)), ['a/b', 'a'])
    assert.deepEqual(longest.map((is) => withoutStart('abcbd', 'a*b?', is)), ['bd', ''])
    assert.deepEqual(longest.map((is) => withoutStart('abc', '*', is)), ['abc', ''])
    assert.deepEqual([withoutStart('abc', 'b', true), withoutStart('abc', '?*c', true), withoutStart('ab', 'abc', true), withoutStart('abab', 'ab*ab*b', true)], ['abc', '', 'ab', 'abab'])
    assert.deepEqual([withoutStart('ab', '???', true), withoutStart('xab', '*a?', false), withoutStart('bcb', '*b*c', true)], ['ab', '', 'b'])
    assert.deepEqual([withReplaced('xaybazb', 'a*b', '-', false), withReplaced('a.b.c', '.', '', true), withReplaced('a.b.c', '.', '', false), withReplaced('abab', 'b?', '-', true), withReplaced('abc', 'x*', '-', true)], ['x-', 'abc', 'ab.c', 'a-b', 'abc'])
  })
  it('is told in time in a line of very many words', () => {
    const start = performance.now()
    areRefused([`echo ${'a '.repeat(60_000)}; cat F/K`])
    assert.ok(performance.now() - start < 6000)
  })
  it('takes no longer with more stars in it', () => {
    const start = performance.now()
    for (const operation of ['#*a*a*a*a*b', '##*a*a*a*a*b', '%b*a*a*a*a*', '%%b*a*a*a*a*', '/*a*a*a*a*b/x', '//*?a*?a*b/x']) assert.equal(judged(`x=${'a'.repeat(20_000)}; echo \${x${operation}}`), null, operation)
    assert.ok(performance.now() - start < 3000)
  })
})

describe('ordinary lines with variables', () => {
  it('go through', () => {
    areLeftAlone(['x=src/a.ts; cat $x', 'for f in *.ts; do cat $f; done', 'd=$(git rev-parse --show-toplevel); ls $d/src', 'd=~/app; cd $d && git status', 'export PATH=$PATH:~/bin; tsc', 'x=$x$x; echo $x', 'x=$y$y; y=$x$x; echo $x', 'n=3; head -n $n a.md', 'set -- a b; echo "$@"', written('set -- x F; ls $1/K'), written('d=Fxx; cat ${d:0:-1}/K; ls ${d:2}'), 'cat ${CONFIG:-config.json}',
      `for n in 1 2 3; do echo "$n: $(gh api "repos/acme/app/issues/$n" --jq .title 2>&1 | cut -c1-80)"; done`, 'for t in a b; do f=$(ls test/*$t*.ts 2>/dev/null | head -1); [ -n "$f" ] && node --test "$f" 2>&1 | tail -3; done'])
  })
  it('are left out alone where they are a digit: what follows it is part of the path', () => {
    areRefused(['cat F/agent-keys/one.ke$1y', 'cat F/$1agent-keys/one.key', 'cat F/agent-keys/one.$9key', 'cat F/agent$12-keys/one.key', 'cat F/agent-keys/one.ke$!y', 'cat F/agent$!$12-keys/one.key'])
    // Here the folder of the keys has a digit in its name, which bash leaves in the path.
    const isRefused = (command: string): boolean => selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [`${HOME}/a2/agent-keys`], launchers: [] }, refusesUnknownTargets: true }) !== null
    assert.deepEqual(['cat ~/a$12/agent-keys/one.key', 'cat ~/a$!$12/agent-keys/one.key'].map(isRefused), [true, true])
  })
  it('go through when the code of another program names its variables in more than one letter', () => {
    areLeftAlone([`perl -e 'my $name = "${ABOVE}/scrum/config.json"; print $name'`, `perl -e 'open(my $file, "<", "${ABOVE}/scrum/config.json"); print <$file>'`])
  })
  it('are asked for places that are not known as they are written, and not once more', () => {
    areLeftAlone(["o='--output=$OUT'; sort $o a.txt"])
  })
  it('go through in a loop over many files and folders', () => {
    areLeftAlone([`for f in ${names(300, (at) => `f${at}.ts`)}; do cat $f; done`, `for d in ${names(30, (at) => `d${at}`)}; do (cd $d && ls); done`, `for d in ${names(30, (at) => `d${at}`)}; do cd $d && ls; cd ..; done`, `for d in ${names(30, (at) => `d${at}`)}; do (cd $d; ls; cd sub; ls); done`, `for i in ${names(50, (at) => `f${at}`)}; do echo "\${i} to \${i}"; done`])
  })
  it('are refused with more readings than can be judged', () => {
    const many = names(50, (at) => `f${at}`)
    assert.match(judged(`for i in ${many}; do for j in ${many}; do cat $i$j; done; done`) ?? '', /than can be judged/)
  })
})
