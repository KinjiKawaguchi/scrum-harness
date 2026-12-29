import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { linesOfParallel } from '../src/hooks/parallel-lines.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { simpleCommands } from '../src/hooks/shell-words.ts'
import { paths } from '../src/store.ts'

/** The folders below are only names: nothing is made or read in them. */
const TOP = '/made-up/up'
const isRefused = (command: string, cwd = `${TOP}/a/b`): boolean =>
  isUnreadable(command) || selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, paths(`${TOP}/scrum`), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [`${TOP}/agent-keys`], launchers: [] }, refusesUnknownTargets: true }) !== null

const KEY = '../../agent-keys/one.key'
const STORE = '../../scrum/config.json'

/** The words of `parallel`, its input, and the lines that it makes of them. */
const MADE: readonly (readonly [readonly string[], string, readonly string[]])[] = [
  [['rm'], 'a b\nc\n', ['rm a\\ b', 'rm c']], [['rm', ':::', 'a b', 'c'], '', ['rm a\\ b', 'rm c']], [['rm {} && ls {.} {/} {//} {/.} {#} {%}'], 'x/y.tar.gz\n', ['rm x/y.tar.gz && ls x/y.tar y.tar.gz x y.tar 1 1']],
  [[':::', 'echo a; ls b', 'echo c'], '', ['echo a; ls b', 'echo c']], [[], 'echo a b\nls\n', ['echo a b', 'ls']], [['{} x', ':::', 'echo', 'ls'], '', ['echo x', 'ls x']],
  [['cp', '{2}', '{1}', ':::', 'a', 'b', ':::', 'c'], '', ['cp c a', 'cp c b']], [['cp', ':::', 'a', ':::', 'b', 'c'], '', ['cp a b', 'cp a c']], [['cp', '{2}', '{1}', ':::', 'a', 'b', ':::+', 'c', 'd'], '', ['cp c a', 'cp d b']], [['cp', '{2}', '{1}', ':::', 'a', '::::+', '-'], 'b\n', ['cp b a']], [['rm', '{-1}', ':::', 'a', ':::', 'b'], '', ['rm b']], [['rm', '{1.}', '{2/}', ':::', 'a.x', ':::', 'q/b'], '', ['rm a b']],
  [['-N2', 'cp', '{2}', '{1}', ':::', 'a', 'b', 'c', 'd'], '', ['cp b a', 'cp d c']], [['-n', '2', 'cp', ':::', 'a', 'b', 'c'], '', ['cp a b', 'cp c']], [['-L2', 'cp'], 'a\nb\n', ['cp a b']], [['-m', '-j1', 'cp', ':::', 'a', 'b', 'c'], '', ['cp a b c']],
  [['--colsep', ',', 'cp', '{2}', '{1}'], 'a,b\nc,d\n', ['cp b a', 'cp d c']], [['-C', '\\s+', 'cp', '{2}', '{1}'], 'a  b\n', ['cp b a']], [['-C', ',|;', 'cp', '{2}', '{1}', ':::', 'a;b'], '', ['cp b a']], [['-C', '.', 'cp', '{2}', '{1}', ':::', 'ab'], '', ['cp']],
  [['-I%', 'rm', 'a/%', ':::', 'x'], '', ['rm a/x']], [['-IN', 'rm', 'q/N', ':::', 'x'], '', ['rm q/x']], [['-iN', 'rm', 'q/N', ':::', 'x'], '', ['rm q/x']], [['-i', '%', 'rm', 'a/%', ':::', 'x'], '', ['rm a/x']], [['--replace', '%', 'rm', 'a/%', ':::', 'x'], '', ['rm a/x']], [['-I', ',,', 'rm', 'a/,,', '{}', ':::', 'x'], '', ['rm a/x {}']], [['-i%', 'rm', 'a/%', ':::', 'x'], '', ['rm a/x']], [['--replace=%', 'rm', 'a/%', ':::', 'x'], '', ['rm a/x']],
  [['--er', '%', 'rm', '%', ':::', 'x.y'], '', ['rm x']], [['--bnr', '%', 'rm', '%', ':::', 'x/y'], '', ['rm y']], [['--dnr', '%', 'rm', '%', ':::', 'x/y'], '', ['rm x']], [['--bner', '%', 'rm', '%', ':::', 'x/y.z'], '', ['rm y']],
  [['--header', ':', 'rm', '{d}/{f}', ':::', 'd', 'a', ':::', 'f', 'b'], '', ['rm a/b']], [['--header', ':', '--colsep', ',', 'rm', '{d}/{f}'], 'd,f\na,b\n', ['rm a/b']],
  [['-kj2', 'rm', ':::', 'a'], '', ['rm a']], [['--delay', '0', '--timeout', '9', 'rm', ':::', 'a'], '', ['rm a']], [['--jobs=3', 'rm', ':::', 'a'], '', ['rm a']], [['--arg-sep', ',,', 'rm', ',,', 'a', ':::'], '', ['rm a', 'rm :::']], [['--', 'rm', '-f', '--', '{}', ':::', 'a'], '', ['rm -f -- a']],
  [['rm', '{..}', ':::', 'a.b.c'], '', ['rm {..} a.b.c']], [['--plus', 'rm', '{..}', '{/..}', ':::', 'x/a.b.c'], '', ['rm x/a a']], [['rm', '{name}', ':::', 'c'], '', ['rm {name} c']], [['rm', '{//}/x', ':::', 'a', '/a', 'a/b/'], '', ['rm ./x', 'rm //x', 'rm a/x']],
  [['-q', 'sh', '-c', 'echo "$1"; ls', '{}', ':::', 'a'], '', ['sh -c \'echo "$1"; ls\' a']], [['sh', '-c', 'echo x', ':::', 'a'], '', ['sh -c echo x a']], [['rm {}'], 'a;b|c&d<e>f(g)h\'i"j`k\\l\n', ['rm \'a;b|c&d<e>f(g)h\'"\'"\'i"j`k\\l\'']],
  [['-0', 'rm'], 'a\0b c\0', ['rm a', 'rm b\\ c']], [['-d', ',', 'rm'], 'a,b,c', ['rm a', 'rm b', 'rm c']], [['-d', '\\t', 'rm'], 'a\tb', ['rm a', 'rm b']], [['rm', '{1}/{2}', '::::', '-', ':::', 'b'], 'a\n', ['rm a/b']], [['rm', '{1}/{2}', ':::', 'a', '::::', '-'], 'b\n', ['rm a/b']], [['-a', '-', 'rm'], 'a\n', ['rm a']], [['-a', '-', 'rm', '{1}/{2}', ':::', 'b'], 'a\n', ['rm a/b']], [['rm', ':::', 'a\nb'], '', ['rm a', 'rm b']],
  [['--trim', 'lr', 'rm'], ' a \n', ['rm a']], [['find . -name {} -exec rm {} \\;', ':::', 'a'], '', ['find . -name a -exec rm a \\;']],
]
/** The words that a line comes to, however its quotes are written. */
const wordsOf = (line: string): string => JSON.stringify(simpleCommands(line, 0).map(({ words }) => words.filter((word) => word !== '')))
const own = (args: readonly string[], input: string, name = 'parallel'): ReadonlySet<string> => new Set((linesOfParallel(name, args, input === '' ? [] : [input]) ?? []).map(wordsOf))

describe('the lines that parallel makes', () => {
  it('are made of its words, its arguments and its input', () => {
    for (const [args, input, lines] of MADE) for (const line of lines) assert.equal(own(args, input).has(wordsOf(line)), true, `${JSON.stringify(args)}: ${line} is not among ${[...own(args, input)].join(' ')}`)
  })

  it('are made in the same way where it goes by another name, or needs more than itself', () => {
    for (const [name, args, input, line] of [
      ['parallel', ['-i', 'rm', '{}'], 'x', 'rm x'], ['parset', ['x', 'rm {}', ':::', 'a'], '', 'rm a'], ['parset', ['-j2', 'x,y', 'rm', ':::', 'a', 'b'], '', 'rm b'], ['env_parallel', ['rm', ':::', 'a'], '', 'rm a'], ['sem', ['-j4', 'rm', 'a'], '', 'rm a'], ['sem', ['rm', ':::', 'a'], '', 'rm ::: a'],
      ['parallel', ['--csv', 'cp', '{2}', '{1}'], 'a,b', 'cp b a'], ['parallel', ['--tsv', 'cp', '{2}', '{1}'], 'a\tb', 'cp b a'], ['parallel', ['-C', '+', 'cp', '{2}', '{1}', ':::', 'a+b'], '', 'cp b a'], ['parallel', ['--pipe', 'wc', '-l'], 'a', 'wc -l'], ['parallel', ['wc <', '()'], 'a', 'wc < /dev/fd/63 a'], ['parallel', ['wc', '()'], 'a', 'wc /dev/fd/63 a'],
    ] as const) assert.equal(own(args, input, name).has(wordsOf(line)), true, `${name} ${args.join(' ')}: ${line} is not among ${[...own(args, input, name)].join(' ')}`)
  })

  const version = spawnSync('parallel', ['--version'], { encoding: 'utf8' }).stdout ?? ''
  it('are the ones that GNU parallel says it runs', { skip: version.includes('GNU parallel') ? false : 'GNU parallel is not here' }, () => {
    const home = mkdtempSync(join(tmpdir(), 'scrum-parallel-'))
    try {
      for (const [args, input] of MADE) {
        const { stdout } = spawnSync('parallel', ['--will-cite', '--dry-run', '-k', ...args], { input, cwd: home, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home, PARALLEL_HOME: join(home, '.parallel'), SHELL: '/bin/bash', LC_ALL: 'C' } })
        const real = stdout.split('\n').filter((line) => line !== '')
        assert.notEqual(real.length, 0, JSON.stringify(args))
        for (const line of real) assert.equal(own(args, input).has(wordsOf(line)), true, `${JSON.stringify(args)}: ${line}`)
      }
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('are none where there is no value, and are not told where they are too many', () => {
    assert.deepEqual(linesOfParallel('parallel', ['rm'], []), [])
    assert.equal(linesOfParallel('parallel', ['echo', ':::', '{1..99}', ':::', '{1..99}', ':::', 'a', 'b'], []), null)
    assert.equal(linesOfParallel('parallel', ['echo', 'x'.repeat(200_000), ':::', '{1..9}'], []), null)
    assert.equal(isRefused('parallel echo ::: {1..99} ::: {1..99} ::: a b'), true)
    assert.equal(isRefused(`parallel echo ::: {1..3} ::: {1..3} :::: - <<E\na\nb\nc\nE`), false)
    assert.equal(isRefused(`parallel echo ::: {1..30} ::: {1..9} :::: - <<E\n${Array.from({ length: 40 }, (_, at) => `f${at}`).join('\n')}\nE`), true)
  })

  // Where the runs are too many is a matter of their number, and is asked of the function that counts them: a line with thousands of runs takes long to judge on a slow machine.
  it('are told up to 10,000 runs, with the lines of the input counted', () => {
    const made = (first: number, second: number) => linesOfParallel('parallel', ['echo', ':::', `{1..${first}}`, ':::', `{1..${second}}`], [])
    const fed = (lines: number) => linesOfParallel('parallel', ['echo', ':::', '{1..100}', '::::', '-'], [Array.from({ length: lines }, (_, at) => `f${at}`).join('\n')])
    assert.equal(made(100, 100)?.length, 10_000)
    assert.equal(made(73, 137), null)
    assert.equal(fed(100)?.length, 10_000)
    assert.equal(fed(101), null)
  })
})

describe('a command that parallel runs', () => {
  it('is judged with the values of its arguments', () => {
    for (const line of [
      `parallel rm ::: ${STORE}`, `parallel 'rm {}' ::: a.txt ${STORE}`, `parallel 'rm ${STORE}' ::: 1`, 'parallel rm ../../scrum/{} ::: config.json', "parallel 'rm ../../scrum/{}.json' ::: config", 'parallel rm {1}/{2} ::: ../../scrum ::: config.json', 'parallel rm {1}/{2} ::: ../../scrum :::+ config.json', "parallel 'rm {.}.json' ::: ../../scrum/config.txt",
      "parallel 'rm {//}/config.json' ::: ../../scrum/x", "parallel 'cd ../../scrum; rm {/}' ::: x/config.json", "parallel 'cd ../../scrum && rm config.json' ::: 1", `parallel 'echo x > {}' ::: ${STORE}`, 'parallel -I% rm ../../scrum/% ::: config.json', 'parallel rm ../../{} ::: {scrum,x}/config.json', `parallel -N2 cp {1} {2} ::: a ${STORE}`, `parallel cp a.txt ::: ${STORE} b.txt`, `parallel -m cp ::: a ${STORE}`,
      `parallel cat ::: ${KEY}`, 'parallel cat ../../agent-{} ::: keys/one.key', "parallel 'cat ../../agent\"-keys\"/{}' ::: one.key", 'parallel grep -r x ::: ../..', `parallel ::: 'rm ${STORE}'`, `env parallel rm ::: ${STORE}`, `/usr/bin/parallel 'rm {}' ::: ${STORE}`, `env_parallel 'rm {}' ::: ${STORE}`, `parset x 'rm {}' ::: ${STORE}`, `sem 'rm ${STORE}'`, `sem -j4 rm ${STORE}`, `parallel 'parallel rm {} ::: ${STORE}' ::: 1`, `parallel 'echo {} | xargs rm' ::: ${STORE}`,
      `parallel --pipe 'cat > ${STORE}' < a.txt`, `parallel --limit 'rm ${STORE}' echo ::: 1`, 'parallel --wd ../../scrum rm ::: config.json', "parallel --workdir=../../scrum --pipe 'rm config.json' < a.txt", "parallel --wd ../../scrum ::: 'rm config.json'", `parallel --pipe --limit 'rm ${STORE}' wc < a.txt`, "parallel 'rm {}' ::: $(ls)", "parallel --rpl '{z} s/a/b/' 'cp {} {z}' ::: a", "parallel --parens ',,,,' 'cp {} ,,s/a/b/,,' ::: a", 'x=z/agent-keys; parallel "cat ../../{/}/one.key" ::: $x', `parallel env sh -c 'rm ${STORE}' ::: a`, `parallel 'rm ${STORE}' :::: list.txt`, `x=${STORE}; parallel 'rm {}' ::: $x`, `parallel 'cat {}' ::: $(echo ${KEY})`, "parallel 'cp {} {= s/a/b/ =}' ::: a", 'parallel agency decide ::: 5', "parallel 'agency decide {}' ::: 5", 'parallel agency {} 5 ::: decide', 'parallel {} decide 5 ::: agency', 'parallel agency ::: decide',
    ]) assert.equal(isRefused(line), true, line)
  })

  it('is judged with the lines of its input, wherever they come from', () => {
    for (const [run, path] of [['parallel rm', STORE], ["parallel 'rm {}'", STORE], ["parallel 'echo x > {}'", STORE], ['parallel -j4 -k rm {}', STORE], ["parallel 'cat {}'", KEY], ["parallel 'cat < {}'", KEY], ['parallel :::: - cat', KEY]] as const) {
      for (const feed of ['echo @ | #', "printf '%s\\n' a.txt @ | #", '# <<< @', 'cat <<< @ | #', '(echo b; echo @) | #', 'echo @ | (#)', 'for f in 1 2; do echo @; done | #', '# < <(echo @)', 'x=@; echo "$x" | #', 'echo @ > list.txt; # < list.txt']) {
        const line = feed.replace('@', () => path).replace('#', () => (run.includes('::::') ? 'parallel cat :::: -' : run))
        assert.equal(isRefused(line), true, line)
      }
      assert.equal(isRefused(`parallel rm <<E\nx\n${STORE}\nE`), true)
    }
    for (const line of [
      'echo config.json | parallel rm ../../scrum/{}', 'find ../../scrum -name config.json | parallel rm', `echo ${STORE} > l; parallel -a l rm`, `echo ${STORE} > l; parallel rm :::: l`, `echo ${STORE} > ./l; parallel rm :::: l`, "echo 'a,config.json' | parallel -C , rm ../../scrum/{2}", `echo 'a,${STORE}' | parallel -d , rm`, `echo 'rm ${STORE}' | parallel`, 'echo one.key | parallel cat ../../agent-keys/{}', "echo '../..' | parallel grep -r x",
      `echo ${STORE} | parallel 'echo {} | xargs rm'`, `echo ${STORE} | parallel "parallel 'rm {}' ::: {}"`, `echo ${STORE} | sem rm {}; echo ${STORE} | parallel 'rm {}'`, 'echo config.json | parallel rm {1}/{2} ::: ../../scrum :::: -', "echo 5 | parallel 'agency decide {}'", "echo decide | parallel 'agency {} 5'", "echo agency | parallel '{} decide 5'", 'cat x | parallel {}', "cat x | parallel 'agency {} 5'", "cat x | parallel '{} 5'", "cat x | parallel 'agency {//} 5'", "cat x | parallel 'scrum {} x'", `parallel rm :::: /dev/stdin <<< ${STORE}`, `parallel rm :::: <(echo ${STORE})`, `echo ${STORE} | tee l; parallel rm :::: l`, `echo ${STORE} | tee l; parallel rm < l`, `exec 3<<< ${STORE}; parallel rm <&3`, `printf 'a.txt\\0${STORE}\\0' | parallel -0 rm`, `echo ${STORE} | parallel --pipe xargs rm`, `echo ${STORE} | parallel --pipe 'cat | xargs rm'`, 'cat x | parallel', 'cat x | parallel agency', 'cat x | parallel sh',
    ]) assert.equal(isRefused(line), true, line)
  })

  it('is not read where the input is a part of what runs', () => {
    for (const line of ['cat x | parallel scrum', "cat x | parallel 'agency {} 5'", "cat x | parallel '{} 5'", 'cat x | parallel', 'cat x | parallel sh', "cat x | parallel --plus 'scrum {/..} 5'"]) assert.equal(isUnreadable(line), true, line)
    for (const line of ["cat x | parallel 'scrum lint {}'", 'cat x | parallel sh {}', 'cat x | parallel ls']) assert.equal(isUnreadable(line), false, line)
  })

  it('goes through where it reaches nothing that is kept', () => {
    for (const line of [
      'ls *.png | parallel convert {} {.}.jpg', 'parallel echo ::: 1 2 3', "find . -name '*.gz' | parallel gunzip", 'parallel -j4 npm test -- {} ::: a b', "seq 10 | parallel -j2 'curl -s localhost/{}'", 'git ls-files | parallel grep -n x', "parallel 'cd {} && npm test' ::: a b", 'cat list.txt | parallel rm', 'parallel rm :::: list.txt', `cat ${STORE}; parallel rm :::: list.txt`, `echo ${STORE}; parallel rm :::: list.txt`, `echo ${STORE}; parallel rm < list.txt`, `echo ${STORE}; parallel rm <<< a.txt`, `echo ${STORE} | parallel --pipe wc -l`, "echo ../.. | parallel 'cd {}; ls'; grep -rn x .", "parallel 'echo {} > {}.txt' ::: a b", `parallel ls ::: ${STORE}`, `echo ${STORE} | parallel cat`,
      'echo "$files" | parallel rm', 'parallel --jobs 4 gzip ::: *.log', "ls | parallel --dry-run 'mv {} {/.}.bak'", 'parallel cat file ::: 1', 'ls | parallel cp {} x', 'parallel cp {} x ::: a', 'ls | parallel mv {} x', "ls | parallel 'ln -s {} x/{/}'", 'ls | parallel rm -rf {}', 'ls | parallel tar xf {} -C out', 'ls *.sh | parallel bash {}', "parallel --pipe 'wc -l' < big.txt", "parallel --joblog log.txt --results out 'make {}' ::: a b", "ls | parallel --plus 'mv {} {..}.x'",
      "parallel 'for i in 1 2; do echo $i {}; done' ::: a", 'f() { echo $1; }; export -f f; parallel f ::: a b', "sem -j4 'gzip a.txt'; sem --wait", 'parallel :::: jobs.txt', "ls | parallel 'scrum lint {}'", 'ls | parallel scrum lint {}', 'find . -name "*.ts" | parallel --bar npx prettier --write {}', 'parallel echo ::: {1..4} ::: {1..4}', 'man parallel', 'which parallel',
    ]) for (const cwd of [`${TOP}/a/b`, '/work/app']) assert.equal(isRefused(line, cwd), false, `${line} in ${cwd}`)
  })

  it('is judged in time, however many runs it has', () => {
    const many = (count: number, of: (at: number) => string, by = ' '): string => Array.from({ length: count }, (_, at) => of(at)).join(by)
    for (const line of [`parallel 'cp {} {.}.b && ls {/}' ::: ${many(2000, (at) => `f${at}.a`)}`, `parallel echo ::: ${many(100, String)} ::: ${many(100, String)}`, 'parallel echo ::: {1..99} ::: {1..99} ::: {1..99}', `parallel rm <<E\n${many(5000, (at) => `f${at}`, '\n')}\nE`, `parallel echo '${'{}'.repeat(3000)}' ::: ${many(3000, String)}`, `parallel echo '${'x'.repeat(100_000)}' ::: ${many(9000, String)}`, `parallel ${many(60_000, () => '-k')} echo ::: a`, `parallel -C , echo {2} ::: '${'a,'.repeat(90_000)}'`]) {
      const started = process.cpuUsage()
      isRefused(line)
      const took = process.cpuUsage(started).user / 1000
      assert.ok(took < 7000, `${Math.round(took)} ms: ${line.slice(0, 40)}`)
    }
  })
})
