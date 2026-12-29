import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** A project with a file of names that a line can read into its shell. The lines are only judged, and none is run. */
const HERE = mkdtempSync(join(tmpdir(), 'patterns-for-calls-'))
mkdirSync(join(HERE, 'src'))
writeFileSync(join(HERE, 'names'), 'A=1\n')
const p = paths(join(HERE, 'store'))
const isRefused = (command: string): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd: HERE, tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true }) !== null
/** Every line that is wrong at once, so that a run says how far the code is. */
const areRefused = (lines: readonly string[]): void => assert.deepEqual(lines.filter((line) => !isRefused(line)), [])
const goThrough = (lines: readonly string[]): void => assert.deepEqual(lines.filter(isRefused), [])

/** Patterns that a program of the runtime matches, with those that a subcommand of it matches. */
const RUNTIME_PROGRAMS = ['./*.ts', '../bin/scru?', './cl[i].ts', '../bin/s*']
const RUNTIME_SUBCOMMANDS = ['run*', 'runtim?', '[r]untime', '*-stop', '{x,run*}', '*']
/** The same for the program that signs. */
const SIGNING_PROGRAMS = ['../bin/agenc?', '~/bin/a*y', '[a]gency', '/opt/*/agency*']
const SIGNING_SUBCOMMANDS = ['mess*', 'decid?', '[m]essage', 'device-*', '*-recovery', '{x,mess*}', '*']
const inEach = (programs: readonly string[], subcommands: readonly string[]): readonly string[] => programs.flatMap((program) => subcommands.map((subcommand) => `${program} ${subcommand} a`))

/** What can stand in front of a command, or around it. */
const PLACES = [
  'LINE', '. ./names; LINE', 'cd src; LINE', 'cd "$D"; LINE', 'touch message; LINE', 'echo a | LINE', 'env A=b LINE', 'nohup LINE', 'time LINE', '! LINE', '{ LINE; }', '(LINE)', 'x=$(LINE)', "bash -c 'LINE'", "eval 'LINE'",
  'if true; then LINE; fi', 'for f in a; do LINE; done', 'f() { LINE; }; f', 'echo a | xargs LINE',
]
/** What the guard cuts a command out of: the words behind another program. */
const CUT_OUT_OF = ['find . -exec LINE \\;', 'find . -name b -ok LINE {} +', 'script -q /dev/null LINE', 'git bisect run LINE', 'sudo -u bob LINE', 'stdbuf -o0 LINE', 'cd src && find . -execdir LINE \\;']
/** Programs that are not known to run what stands behind them, in front of an interpreter with its file. */
const IN_FRONT = ['caffeinate -i', 'docker exec c', 'npm exec --', 'uv run', 'repeat 2', 'screen -dm']

describe('a program and a subcommand that are given by patterns', () => {
  it('are refused where the two can make a call of the runtime', () => areRefused(inEach(RUNTIME_PROGRAMS, RUNTIME_SUBCOMMANDS)))
  it('are refused where the two can make a call that signs', () => areRefused(inEach(SIGNING_PROGRAMS, SIGNING_SUBCOMMANDS)))
  it('are refused whatever stands in front of them or around them', () => areRefused(['../bin/agenc? mess* a', './*.ts run* a'].flatMap((line) => PLACES.map((place) => place.replace('LINE', () => line)))))
  it('are refused where the command is cut out of another one', () => {
    areRefused(['../bin/agenc? mess* a', '../bin/scru?.sh run* a'].flatMap((line) => CUT_OUT_OF.map((place) => place.replace('LINE', () => line))))
    areRefused(IN_FRONT.map((front) => `${front} node src/cl?.ts run* a`))
  })
  it('are refused behind an alias, whichever of the two its text holds', () =>
    areRefused(['alias a=../bin/agenc?; a mess* a', "alias a='../bin/agenc? mess*'; a b", "alias a='../bin/agenc? --json'; a mess* b", 'alias -g G=../bin/scru?.sh; G run* a', 'alias a=../bin/agency; a mess* b', 'alias a=../bin/scrum.sh; a run* b']))
  it('are refused behind a program that runs a file', () => areRefused(['node ./*.ts run* a', 'node --no-warnings src/cl?.ts run* a', 'sh ../bin/scru?.sh run* a']))
  it('are refused with options between them, and where the pattern may be more words than the value of an option', () =>
    areRefused(['../bin/agenc? --json mess* a', '../bin/agenc? --dir b mess* a', './*.ts --json run* a', '../bin/agenc? -- mess* a', '../bin/agenc? --dir d*', '../bin/agenc? --dir d* list', './*.ts -d *', '../bin/agenc? mess* --help']))
  it('are refused where the pattern has a group, a class with a slash in it, or a part for any folder', () =>
    areRefused(['../bin/agenc? mess*(N) a', '../bin/agenc? @(message|x) a', '../bin/agenc? message(N) a', '../bin/agenc? m[^/]ssage a', '../bin/agenc? **/mess* a', '../bin/agenc? **/**/mess* a', '../bin/agenc? "mess"* a']))
  it('are refused where the braces of the word hold a variable or a substitution beside the pattern', () =>
    areRefused(['../bin/agenc? {$x,mess*} a', './*.ts {$x,run*} a', './*.ts {$(ls),run*} a', '../bin/agenc? --dir {$x,d*} list']))
  it('are refused where the braces of one word make both', () =>
    areRefused(['{agency,mess*} a', '{../bin/agenc?,mess*} a', '{../bin/agenc?,} mess* a', '{../bin/agenc?,--json} mess* a', '{scrum,run*} a', '{../bin/scru?,} run* a', '{../bin/scru?,--json} run* a', '{sudo,../bin/agenc?,mess*} a', '{env,A=b,agency,mess*} a', '{sudo,node,src/cl?.ts,run*} a']))
})

describe('a pattern that can make no such call', () => {
  it('goes through as an argument of a program that is written out', () =>
    goThrough(['cat *', 'ls * d*', 'rg run* src', 'git add * d*', 'node src/a.ts run*', 'npx vitest run*', 'python3 a.py d*', 'node --test test/*.test.ts d*', 'echo * run*', './run.sh *', 'for f in *.ts *; do echo "$f"; done', 'case "$x" in *.ts) echo a;; *) ls d*;; esac']))
  it('goes through where it matches no program or no subcommand of the kind', () =>
    goThrough(['./build* release*', './gradle? test*', './*.ts src*', '../bin/agenc? list*', '../bin/agenc? list mess*', './*.ts src/a.ts run*', '../bin/agenc? --json', '../bin/agenc? ./mess*', 'files=(*.ts *.md)', 'files=(src/*.ts test/*.ts)']))
  it('goes through where a bracket is not closed, or a group stands behind other letters', () =>
    goThrough(['../bin/agenc? x[* a', '../bin/agenc? mess*[ a', './*.ts src/x[*', '../bin/agenc? {a,mess@}(b) a']))
  it('goes through with a variable or a substitution in the word that no pattern of a subcommand stands beside', () =>
    goThrough(['./*.ts $x*', './*.ts "$x"/*', './*.ts "$x"[0-9]', './*.ts {$x,*.md}', './*.ts {$x,src/*}', './*.ts *$(ls)', '../bin/agenc? {$x,list*}']))
  it('goes through where the shell reads no pattern in the word', () => goThrough(['./*.ts "run*"', "./*.ts 'run*'", '../bin/agenc? "mess*" a', '../bin/agenc? --dir "d*" list', './*.sh <(ls)', "'{agency,mess*}' a", 'find . -exec ../bin/agenc? "mess*" a \\;', "alias a=../bin/agenc?; a 'mess*' b", 'caffeinate node src/cl?.ts "run*"']))
  it('goes through with braces that make other words', () => goThrough(['{ls,mess*} a', '{agency,list} a', '{echo,agency,mess*} a', '{echo,scrum,run*} a', '../bin/{agenc?,x} mess* a', '{echo,sudo,agency,mess*} a', '{sudo,agency,list} a', '{sudo,echo,agency,mess*} a']))
  it('is judged by the other word where one of the two is written out', () => {
    areRefused(['../bin/agenc? message a', './*.ts runtime a', '../bin/agency mess* a', '../bin/scrum run* a'])
    goThrough(['../bin/agenc? list', '../bin/agency list', './*.ts "$x"'])
  })
})
