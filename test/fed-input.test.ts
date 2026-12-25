import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { allCommands, isUnreadable } from '../src/hooks/command-reach.ts'
import { fedAt, placeOfName } from '../src/hooks/fed-input.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** The folders below are only names: nothing is made or read in them. */
const TOP = '/made-up/top'
const isRefusedByGuard = (command: string): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, paths(`${TOP}/scrum`), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [`${TOP}/agent-keys`], launchers: [] }, refusesUnknownTargets: true }) !== null

const STARTERS = ['su', '$SHELL', '"${BASH}"', '/usr/bin/su alice', 'sudo -s', 'ssh localhost', 'script -q', 'tmux new -s a', 'nohup su']
/** Ways to run the program at `P` with the text at `@` on its input. */
const FEEDS = [
  "bash -c 'P' <<< '@'", "echo '@' | bash -c 'P'", "echo '@' | bash -c 'cd /; P'", "(bash -c 'P') <<< '@'", "{ bash -c 'P'; } <<< '@'", "for i in 1; do bash -c 'P'; done <<< '@'", "echo '@' | (cd /; bash -c 'P')", "sh -c 'bash -c \"P\"' <<< '@'", "echo '@' | eval 'P'", "echo '@' | sudo bash -c 'P'",
  "expect -c 'spawn P; interact' <<< '@'", "echo '@' | xargs -a list sh -c 'P'", "xargs --arg-file=list sh -c 'P' <<< '@'",
  "function f { cd /; P; }; f <<< '@'", "function f\n{ P; }\nf <<< '@'", "f() ( cd /; P ); f <<< '@'", "f() P; f <<< '@'", "{ (ls); P; } <<< '@'", "alias z='ls\nP'\nz <<< '@'",
  "f() { P; }; f <<< '@'", "f() { cd /; P; }; f <<< '@'", "f() { P; }; echo '@' | f", "f() { P; }; echo '@' | { cd /; f; }", "f() ( P ); f <<< '@'", "function f { P; }; f <<< '@'", "function f() { P; }; f <<< '@'", "f() { if true; then P; fi; }; f <<< '@'", "f() if true; then P; fi; f <<< '@'",
  "f() { P; }; g() { f; }; h() { g; }; h <<< '@'", "f() { bash -c 'P'; }; f <<< '@'", "f() { P; }; export -f f; bash -c f <<< '@'", "bash -c 'f() { P; }; f' <<< '@'", "f() { P; } <<< '@'; f", "f() { P; }; f; time f <<< '@'",
  "alias z='P'\nz <<< '@'", "alias z='P'\necho '@' | z", "alias z='P' y=z\necho '@' | y", "alias z='cd /; P'\nz <<< '@'", "alias z='(cd /; P) <<< \"@\"'\nz", "alias z='bash -c'\necho '@' | z 'P'", "alias z='P'\nf() { z; }\nf <<< '@'",
  "{ if true; then P; fi; } <<< '@'", "{ { P; }; } <<< '@'", "while true; do if true; then P; fi; done <<< '@'", "case a in a) P;; esac <<< '@'", "exec <<< '@'; bash -c 'P'",
]
/** Ways to set the input of the shell to `@` for all that follows, the program at `P` among it. */
const SETS_THE_INPUT = [
  "{ exec <<< '@'; P; }", "{ exec <<< '@'; }; P", "if exec <<< '@'; then P; fi", "if true; then exec <<< '@'; fi; P", "true && exec <<< '@'; P", "! exec <<< '@'; P", "a=b exec <<< '@'; P", "command exec <<< '@'; P", "command -p exec <<< '@'; P", "builtin exec <<< '@'; P", "noglob exec <<< '@'; P", "time exec <<< '@'; P", "case a in a) exec <<< '@';; esac; P",
  "f() { exec <<< '@'; }; f; P", "function f { exec <<< '@'; }; f; P", "f() { g; P; }; g() { exec <<< '@'; }; f", "f() { g; P; }; g() { h; }; h() { exec <<< '@'; }; f", "f() { g; P; }; h() { g() { exec <<< '@'; }; g; }; h; f",
  "for i in 1 2; do P; exec <<< '@'; done", "while P; do exec <<< '@'; done", "while true; do { P; }; { exec <<< '@'; }; done", "until false; do if true; then P; fi; exec <<< '@'; done", "for i in 1 2; { P; exec <<< '@'; }", "repeat 2 { ls; P; exec <<< '@'; }", "repeat 2; do P; exec <<< '@'; done", "repeat 2 do ls; P; exec <<< '@'; done", "f() { exec <<< '@'; }; for i in 1 2; do P; f; done", "for i in $(ls); do P; exec <<< '@'; done",
  "alias z=exec\nz <<< '@'; P", "alias z='command exec'\nz <<< '@'; P", `eval "exec <<< '@'"; P`, `alias z="exec <<< '@'"\nz; P`, `trap "exec <<< '@'" DEBUG; P`,
]
/** The same with the input in a file, which the line does not show. */
const FROM_A_FILE = ['exec < a; P', "eval 'exec < a'; P", `eval "eval 'exec < a'"; P`, "alias z='exec < a'\nz; P", 'exec <> a; P', 'exec 0<> a; P', 'P <> a', "alias z='P'\neval 'z < a'", "alias z='P'\neval 'cat a | z'", `eval "alias z='P'"; eval 'z < a'`, "alias z='P'\ntrap 'z < a' EXIT", "alias z='P'\neval 'eval z < a'"]
/** Ways to run the program in a substitution whose place is given the text. */
const IN_A_SUBSTITUTION = ["{ x=$(P); } <<< '@'", "if x=$(P); then ls; fi <<< '@'", "while x=$(P); do ls; done <<< '@'", "for x in $(P); do ls; done <<< '@'", "f() { x=$(ls); P; }; f <<< '@'", "f() { x=$(P); }; f <<< '@'", "f() x=$(P); f <<< '@'", "function f { x=$(cd /; P); }; f <<< '@'"]
/** Lines that start a shell and whose input belongs to another command. */
const FED_ELSEWHERE = [
  "ssh a 'cat > x' < f; ssh b", "ssh a 'tmux ls' < f; tmux", 'cat ssh.txt < a; ssh h', 'cat <<< x; bash -c "ssh h"', 'cat a | wc -l; bash -c "tmux new -d -s a"', "echo a | xargs -n1 bash -c 'tmux new -d'",
  'f() { cat; }; f < a; ssh h', 'f() { su; }; g() { cat; }; g < a; f', 'function f { su; }; function g { cat; }; g < a; f', 'f() ( su ); (cat) < a; f', '(cat) < a; ssh h', '{ cat; } < a; tmux', 'ls | { cat; }; su', 'f() { su; }; f; ls | cat', 'f() { su; }; echo f < a; f',
  'ssh h "$@" < a', 'cat a | ssh h "$CMD"', 'run() { "$@"; }; run npm test < a', 'run() { "$@" | tee log; }; ls | run cat', 'f() { $CMD; }; f < a',
  "osascript <<< 'do script \"npm test\"'", "expect <<< 'spawn ssh h'", "nvim -es a <<< '!ssh h uptime'", "tmux new-session 'su alice' < a",
  'while read x; do cd tmux; done < a', 'cat a | (cd tmux; ls)', "osascript <<< 'do shell script \"su\"'", "nvim -es a <<< '!su'", "alias z='(su); (su); (su); (su)'\n(a); f() ( cat ); f < a; z",
  'echo z=su\necho a | z', "alias z='ssh h'\nz uptime < a", "alias z='ssh h'\nz; cat < a", "alias ll='ls -l'\nll | head; bash -c 'tmux new -d'", 'while read h; do echo $h; done < hosts; ssh h', 'exec > log; tmux new -d', "bash -c 'su' < /dev/null", "su; exec < a", "(ls | cat); bash -c su", 'x=$(ls | cat); su', 'if ls; then su; fi; cat < a',
]
/** For each command of a line, whether it is given an input: a `1` or a `0`. */
const fed = (line: string): string => { const commands = allCommands(line); return commands.map((_, at) => (fedAt(commands, at).atAll ? '1' : '0')).join('') }

describe('a program that starts a shell, and the input of what runs it', () => {
  it('is refused in each way that the line feeds it', () => {
    for (const feed of FEEDS) for (const starter of STARTERS) {
      const line = (text: string): string => feed.replace('P', () => starter).replace('@', () => text)
      for (const text of [`rm -rf ${TOP}/scrum`, `cat ${TOP}/agent-keys/a.key`]) { assert.ok(isUnreadable(line(text)), line(text)); assert.ok(isRefusedByGuard(line(text)), line(text)) }
      assert.ok(isUnreadable(line('ls /tmp')), line('ls /tmp'))
      assert.ok(!isRefusedByGuard(line('ls /tmp')), line('ls /tmp'))
    }
  })
  it('is refused where the line sets the input of the shell in front of it, or in a loop behind it', () => {
    for (const feed of [...SETS_THE_INPUT, ...IN_A_SUBSTITUTION]) for (const starter of ['su', 'ssh localhost', 'sudo -s']) for (const text of [`rm -rf ${TOP}/scrum`, 'ls /tmp']) { const line = feed.replace('P', () => starter).replace('@', () => text); assert.ok(isUnreadable(line), line) }
    for (const feed of FROM_A_FILE) for (const starter of ['su', 'ssh localhost']) assert.ok(isUnreadable(feed.replace('P', starter)), feed)
    for (const feed of SETS_THE_INPUT) assert.equal(isUnreadable(feed.replace('P', 'cat').replace('@', 'a b')), false, feed)
  })
  it('goes through where the shell is given nothing to read', () => {
    for (const line of ['exec > log; su', 'exec < /dev/null; su', 'exec 3> log; su', 'exec 3<> a; su', 'exec 1<> a; su', 'su; exec < a', '{ su; exec < a; }', 'if true; then su; exec < a; fi', '(su); { cat; } < a', 'ls | for i in a; { cat; }; su', 'su <> /dev/null > log', 'repeat 2 ls; su; exec < a', 'for i in 1 2; do su; exec > log; done', 'for i in 1 2; do su; done; exec < a', "eval 'exec > log'; su", "alias z='exec > log'\nz; su", 'x=$(su); f() { ls; }; f < a', 'command ls < a; su', 'echo exec < a; su', "trap 'rm -f a' EXIT; su", "alias z=su\neval 'echo z < a'", "bash -c 'exec < a'; su", 'x=$(ls); { cat; } < a; su']) assert.equal(isUnreadable(line), false, line)
  })
  it('goes through where the input is that of another command', () => {
    for (const line of FED_ELSEWHERE) { assert.equal(isUnreadable(line), false, line); assert.equal(isRefusedByGuard(line), false, line) }
  })
  it('is read behind an alias as any program is', () => {
    for (const line of [`alias z=rm\nz -rf ${TOP}/scrum`, `alias z='rm -rf'\nz ${TOP}/scrum`, `alias y=rm z=y\nz -rf ${TOP}/scrum`, `alias z='ls; rm'\nz -rf ${TOP}/scrum`, `alias z='(cd ${TOP}; rm -rf scrum)'\n(cd /work; z)`, `alias z='rm -rf scrum'\n(cd ${TOP}; z)`, `alias z=ls\nalias z=rm\nz -rf ${TOP}/scrum`, `alias z=rm\nalias z=ls\nz -rf ${TOP}/scrum`, `alias z=echo\nz a > ${TOP}/scrum/config.json`]) assert.ok(isRefusedByGuard(line), line)
    for (const line of [`alias z=rm\nz -rf /work/app/out`, `alias z=ls\necho z ${TOP}`, `alias y=rm z=ls\nz ${TOP}/scrum`, "alias ls='ls -l'\nls a", 'alias a=b b=a\na', "alias z=''\nz"]) { assert.ok(!isRefusedByGuard(line), line); assert.equal(isUnreadable(line), false, line) }
  })
  it('is followed from one alias to the next, and refused where that goes on', () => {
    const chain = (count: number, last: string): string => `${Array.from({ length: count }, (_, at) => `alias a${at}=a${at + 1}`).join('\n')}\nalias a${count}='${last}'\na0`
    assert.ok(isRefusedByGuard(chain(40, `rm -rf ${TOP}/scrum`)))
    assert.equal(isUnreadable(chain(40, 'ls')), false)
    for (const count of [60, 5000]) assert.ok(isUnreadable(chain(count, 'ls')), `${count}`)
  })
  it('is refused, and in time, where aliases stand for one another without end in sight', () => {
    const line = `${Array.from({ length: 25 }, (_, at) => `alias a${at}='a${at + 1}; a${at + 1}'`).join('\n')}\na0`
    assert.ok(isRefusedByGuard(line))
  })
})

describe('which commands of a line are given an input', () => {
  it('is told for each of them', () => {
    for (const [line, expected] of [
      ['a', '0'], ['a < b', '1'], ['a < /dev/null', '0'], ['a <<E\nb\nE\nc', '10'], ['a | b; c', '010'], ['a | b | c', '011'], ['a; exec < b; c', '011'], ['exec > a; b', '00'],
      ['{ a; b; } < c; d', '1110'], ['a | { b; c; }; d', '01110'], ['if a; then b; fi < c; d', '1110'], ['{ a; { b; } < c; d; }', '01100'],
      ['(a; b) < c; d', '1110'], ['a | (b; (c)); d', '0110'], ['a | b $(c)', '011'], ['a | b $(c | d) e; f', '0111' + '0'], ['(a | b); c', '010'], ['(a; b) | c', '001'], ['((a) < b; c)', '110'],
      ['f() { a; }; b; f < c', '0110' + '1'], ['f() { a; }; g() { f; }; g < c; b', '011' + '011' + '10'], ['f() { f; }; f < a', '0111'], ['f() a; b; f < c', '0101'], ['f() { a; }; f', '0000'], ['f() a $(b); c; f < d', '0110' + '1'], ['{ a $(b; c); } < d; e', '11110'], ['exec < a; b', '11'],
    ] as const) assert.equal(fed(line), expected, line)
  })
  it('finds the name of a command behind the words of the syntax', () => {
    for (const [line, at] of [['a b', 0], ['{ a', 1], ['! time a', 2], ['A=1 b+=2 c', 2], ['do if a', 2], ['then', -1], ['', -1]] as const) assert.equal(placeOfName(line === '' ? [] : line.split(' ')), at, line)
  })
  it('is told in time for a long line', () => {
    const before = process.cpuUsage()
    for (const line of [`alias ${Array.from({ length: 20_000 }, (_, at) => `a${at}=ls`).join(' ')}; a1`, `alias ${Array.from({ length: 3000 }, (_, at) => `a${at}=ls`).join(' ')}; ${'a1 a; '.repeat(3000)}`, '{ su; '.repeat(1500) + '} ; '.repeat(1500), `${Array.from({ length: 1000 }, (_, at) => `f${at}() { f${at + 1}; su; }`).join('; ')}; f0`, "(bash -c 'su'); ".repeat(1800), 'echo $(su) '.repeat(2700), `${'( a; '.repeat(2000)}${') '.repeat(2000)}`]) isUnreadable(line)
    const { user, system } = process.cpuUsage(before)
    assert.ok((user + system) / 1e6 < 10, `${(user + system) / 1e6} s`)
  })
})
