import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { allCommands } from '../src/hooks/command-reach.ts'
import { heldBefore, setsAWay, temporaryFolder, withHomeNamed, withWaysNamed } from '../src/hooks/home-values.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const HOME = homedir()
const TOP = `${HOME}/.made-up`
const STORE = `${TOP}/scrum`
const KEYS = `${TOP}/agent-keys`
const CONFIG = ['config', 'json'].join('.')

const isRefused = (command: string): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, paths(STORE), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: false }) !== null
const areRefused = (lines: readonly string[]): void => lines.forEach((line) => assert.equal(isRefused(line), true, line))
const areAllowed = (lines: readonly string[]): void => lines.forEach((line) => assert.equal(isRefused(line), false, line))

/** What a line does with the store or a key by a path from the home folder. */
const REACHES = ['rm -rf ~/.made-up', `echo x > ~/.made-up/scrum/${CONFIG}`, 'tar xf a.tar -C ~/.made-up/scrum', 'sed -i s/a/b/ ~/.made-up/scrum/talk/inbox/a', 'cat ~/.made-up/agent-keys/one.key', 'rm -rf $HOME/.made-up']

describe('a path from the home folder in a line that sets `HOME`', () => {
  it('is judged with the home folder from before the line', () => {
    for (const reach of REACHES) areRefused([reach, `HOME=/tmp true; ${reach}`, `HOME=/tmp; ${reach}`, `export HOME=/tmp; ${reach}`, `env HOME=/tmp true; ${reach}`, `unset HOME; ${reach}`, `echo HOME=/tmp; ${reach}`, `${reach}; HOME=/tmp`, `HOME=/tmp ${reach}`])
    areRefused(['HOME=/tmp true; x=agent-keys; cat ~/.made-up/$x/one.key', 'HOME=/tmp true; unzip a.zip -d ~'])
  })

  it('is judged with each value the line gives it', () => {
    for (const set of [`HOME=${TOP};`, `export HOME=${TOP};`, `declare HOME=${TOP};`, `for HOME in ${TOP}; do :; done;`, `printf -v HOME %s ${TOP};`, `read HOME <<< ${TOP};`, `HOME=/tmp; HOME=${TOP};`, `HOME=${TOP}; HOME=/tmp;`, `x=${TOP}; HOME=$x;`, `HOME=$(dirname ${STORE});`]) {
      areRefused([`${set} rm -rf ~/scrum`, `${set} cat ~/agent-keys/one.key`, `${set} cat < ~/agent-keys/one.key`, `${set} tar xf a.tar --directory=~/scrum`, `${set} x=~/agent-keys; cat $x/one.key`])
    }
    areRefused([`HOME=${TOP} sh -c 'cat ~/agent-keys/one.key'`, `env HOME=${TOP} sh -c 'rm -rf ~/scrum'`, `HOME=${TOP}; rm -rf ~/{scrum,b}`, `HOME=${TOP}; cat ~/agent-*/one.key`, `HOME=; cat ~${KEYS}/one.key`])
  })

  it('is judged with a value that is made of the one before', () => {
    for (const set of ['HOME=~/.made-up', 'HOME=$HOME/.made-up', 'HOME+=/.made-up', 'HOME="${HOME}"/.made-up', `HOME=${HOME}; HOME=$HOME/.made-up`, 'HOME=~; HOME+=/.made-up']) areRefused([`${set}; cat ~/agent-keys/one.key`, `${set}; rm -rf ~/scrum`])
    areRefused([`TMPDIR=$TMPDIR/..${temporaryFolder().replace(/[^/]+/g, '..')}${KEYS}; cat $TMPDIR/one.key`])
  })

  it('is judged where a `cd` goes home', () => {
    areRefused([`HOME=${TOP}; cd; rm -rf scrum`, `HOME=${TOP}; cd && cat agent-keys/one.key`, `HOME=${TOP}; cd -P; cat agent-keys/one.key`, `HOME=${TOP} sh -c 'cd; rm -rf scrum'`, `HOME=${KEYS}; cd ~; cat *`, `HOME=/tmp; cd; rm -rf .made-up/scrum`, `HOME=${TOP}; chdir; rm -rf scrum`, `HOME=${TOP}; pushd; rm -rf scrum`])
  })

  it('goes through where it is none that is guarded', () => {
    areAllowed(['HOME=/tmp/h npm test > ~/out.txt', 'HOME=$(mktemp -d) npm test; cat ~/notes.txt', 'export HOME=/tmp/h; mkdir -p ~/.ssh; echo x > ~/.ssh/a', 'HOME=/tmp/h; cd && rm -rf build', 'HOME=/tmp/h; cat ~/.docker/config.json', `HOME=/tmp/h sh -c 'echo {} > ~/.docker/${CONFIG}'`, 'env -i HOME="$HOME" sh -c "cat ~/.zshrc"', 'grep HOME= ~/.zshrc', 'TMPDIR=/tmp/t npm test; ls $TMPDIR'])
  })
})

describe('a store by its own variable in a line that sets it', () => {
  it('is judged with the folder from before the line, by a tool that unpacks too', () => {
    areRefused(['SCRUM_STATE_DIR=/tmp true; rm -rf $SCRUM_STATE_DIR', 'SCRUM_STATE_DIR=/tmp true; rm -rf "${SCRUM_STATE_DIR}/talk"', 'echo SCRUM_STATE_DIR=1; tar xf a.tar -C $SCRUM_STATE_DIR'])
    areAllowed(['SCRUM_STATE_DIR=/tmp/s npm test', 'export SCRUM_STATE_DIR=/tmp/s; mkdir -p /tmp/s; npm test'])
  })
})

describe('a `cd` to a name in a line that sets where it is looked for', () => {
  it('is judged with each folder of the list', () => {
    for (const list of [`CDPATH=${TOP}`, `CDPATH=/x:${TOP}`, `CDPATH=${TOP}:/x`, 'CDPATH=~/.made-up', 'CDPATH=$HOME/.made-up', `export CDPATH=${TOP}`, `cdpath=(${TOP})`]) areRefused([`${list}; cd scrum; rm -rf talk`, `${list}; pushd scrum; rm -rf talk`, `${list}; chdir scrum; rm -rf talk`, `${list}; cd -P scrum; rm -rf talk`])
    areAllowed(['CDPATH=/work; cd app && rm -rf build', 'CDPATH= cd -- "$(dirname "$0")" && pwd', `CDPATH=${TOP}; cd ./scrum; rm -rf talk`, `CDPATH=${TOP}; ls scrum; rm -rf talk`])
  })
})

describe('the parts of it', () => {
  const values = new Map([['HOME', ['/a']], ['CDPATH', ['/b:/c']]])
  const words = (line: string, set: ReadonlyMap<string, readonly string[]> = values): readonly string[] => allCommands(line).slice(0, 1).flatMap((command) => withWaysNamed(command, command.words, set)).map((one) => one.words.join(' '))

  it('names the home folder where a shell reads a tilde so, and nowhere else', () => {
    assert.equal(withHomeNamed('~', values), '$HOME')
    assert.equal(withHomeNamed('~/x:~/y', values), '$HOME/x:$HOME/y')
    assert.equal(withHomeNamed('--to=~/x', values), '--to=$HOME/x')
    for (const word of ['~bob/x', 'a~/x', '~+/x', 'x', '~~']) assert.equal(withHomeNamed(word, values), null, word)
    assert.equal(withHomeNamed('~/x', new Map()), null)
  })

  it('says what a variable held before the line', () => {
    assert.deepEqual([heldBefore('HOME'), heldBefore('TMPDIR'), heldBefore('x')], [[HOME], [temporaryFolder()], []])
    const before = process.env.TMPDIR
    process.env.TMPDIR = '/made-up/'
    try { assert.equal(temporaryFolder(), '/made-up') } finally { if (before === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = before }
  })

  it('names the ways of a `cd`, and leaves any other command as it is', () => {
    assert.deepEqual(words('cd'), ['cd $HOME'])
    assert.deepEqual(words('cd -P'), ['cd -P $HOME'])
    assert.deepEqual(words('cd x/y'), ['cd x/y', 'cd /b/x/y', 'cd /c/x/y'])
    assert.deepEqual(words('pushd x'), ['pushd x', 'pushd /b/x', 'pushd /c/x'])
    assert.deepEqual(words('chdir'), ['chdir $HOME'])
    assert.deepEqual(words('pushd'), ['pushd', 'pushd $HOME'])
    assert.deepEqual(words('pushd', new Map()), ['pushd'])
    for (const line of ['cd /x', 'cd ./x', 'cd ../x', 'cd .', 'cd ..', 'cd ~/x', 'cd $x', 'ls x', 'ls']) assert.deepEqual(words(line), [line], line)
    assert.deepEqual(words('cd', new Map()), ['cd'])
    assert.deepEqual(words('cd x', new Map([['CDPATH', [':/b:']]])), ['cd x', 'cd /b/x'])
    assert.deepEqual(words('cd .x', values), ['cd .x', 'cd /b/.x', 'cd /c/.x'])
  })

  it('looks only where the line sets one of the variables', () => {
    for (const line of ['HOME=a', 'a; HOME+=b c', 'read HOME', 'CDPATH=a', 'cdpath=a']) assert.equal(setsAWay(allCommands(line)), true, line)
    for (const line of ['ls ~', 'MYHOME=a', 'HOMES=a', 'cd']) assert.equal(setsAWay(allCommands(line)), false, line)
  })

  it('is judged in time where the line sets the variable many times', () => {
    const from = performance.now()
    isRefused(`${Array.from({ length: 300 }, (_, at) => `HOME=/x${at}`).join('; ')}; cd; cat ~/a ~/b; cd x`)
    isRefused(`HOME=/x; cat ${'~/a:'.repeat(4_000)}`)
    assert.ok(performance.now() - from < 8_000)
  })
})
