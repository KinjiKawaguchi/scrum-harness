import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { effective, isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const state = join(mkdtempSync(join(tmpdir(), 'scrum-leading-')), 'scrum')
const p = paths(state)
mkdirSync(dirname(p.shellPatterns), { recursive: true })
writeFileSync(p.shellPatterns, 'x\n')
const guarded = (command: string): string | null => selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true })
const RUN = '\u0073crum runtime'
const SIGN = 'agency decide x'
const PATTERNS = p.shellPatterns

describe('a command run through a program in front of it', () => {
  it('is judged like the command, for each program that runs another, with the words that program takes for itself skipped', () => {
    for (const command of [
      `setsid sh -c '${RUN}'`, `setsid -f sh -c '${RUN}'`, `doas bash -c '${SIGN}'`, `doas -u alice sh -c '${RUN}'`, `flock -n /tmp/l sh -c '${RUN}'`, `flock -w 5 /tmp/l sh -c '${RUN}'`, `flock /tmp/l -c '${RUN}'`,
      `chrt 0 sh -c '${RUN}'`, `chrt -r 10 sh -c '${RUN}'`, `taskset 1 sh -c ': > ${PATTERNS}'`, `taskset -c 0,1 sh -c '${RUN}'`, `ionice -c 3 sh -c '${RUN}'`, `ionice -n 5 -c 2 sh -c '${SIGN}'`, `unbuffer sh -c '${RUN}'`,
      `setsid tee ${PATTERNS} < /etc/hostname`, `doas cp /etc/hostname ${PATTERNS}`, `flock -n /tmp/l mv /etc/hostname ${PATTERNS}`, `chrt 0 tee ${PATTERNS} < /etc/hostname`, `taskset 1 tee ${PATTERNS} < /etc/hostname`,
      `setsid ${RUN}`, `flock /tmp/l agency decide x`, `printf runtime | setsid xargs scrum`, `printf runtime | doas xargs scrum`, `printf decide | flock /tmp/l xargs agency`,
    ]) assert.notEqual(guarded(command), null, command)
  })

  it('lets through what ordinary work runs behind them', () => {
    for (const command of ['flock -n /tmp/l make', 'flock -w 5 /tmp/l make test', 'setsid sleep 1', 'taskset 1 grep x file', 'taskset -c 0 grep x file', 'chrt 0 make', 'ionice -c 3 du -s .', 'doas -u alice ls', 'unbuffer make', 'flock /tmp/l -c "make test"', 'nice -n 5 make'])
      assert.equal(guarded(command), null, command)
  })

  it('takes the program after the ones it skips as the command: the lock file, the priority and the mask are not it', () => {
    assert.deepEqual(effective(['flock', '-n', '/tmp/l', 'make']), ['make'])
    assert.deepEqual(effective(['flock', '-w', '5', '/tmp/l', 'make']), ['make'])
    assert.deepEqual(effective(['chrt', '-r', '10', 'make']), ['make'])
    assert.deepEqual(effective(['chrt', '0', 'make']), ['make'])
    assert.deepEqual(effective(['taskset', '1', 'make']), ['make'])
    assert.deepEqual(effective(['taskset', '-c', '0,1', 'make']), ['make'])
    assert.deepEqual(effective(['doas', '-u', 'alice', 'make']), ['make'])
    assert.deepEqual(effective(['ionice', '-c', '3', '-n', '2', 'make']), ['make'])
    assert.deepEqual(effective(['setsid', '-f', 'make']), ['make'])
    assert.deepEqual(effective(['unbuffer', '-p', 'make']), ['make'])
  })
})

describe('a program that is not known as one that runs another', () => {
  it('is not trusted: a shell, a guarded program or a writing command among its words is judged as the command it would run', () => {
    for (const command of [`mystery sh -c '${RUN}'`, `mystery --flag bash -c '${SIGN}'`, `mystery tee ${PATTERNS} < /etc/hostname`, `mystery cp /etc/hostname ${PATTERNS}`, `mystery ${RUN}`, `mystery dd of=${PATTERNS}`, `printf runtime | mystery xargs scrum`, `mystery eval '${RUN}'`, `mystery trap '${RUN}' EXIT`])
      assert.notEqual(guarded(command), null, command)
    for (const command of ['which bash', 'echo sh', 'grep -r bash src', 'ls cp', 'cat tee']) assert.equal(isUnreadable(command), false, command)
    for (const command of ['mystery sh', "mystery bash <<< 'x'", 'setsid sh', 'flock /tmp/l bash']) assert.equal(isUnreadable(command), true, command)
  })

  it('lets through a program with no such word, and a text tool that only shows them', () => {
    for (const command of ['mystery --flag value', 'git status', 'mystery sh script.sh', 'pnpm test', 'echo sh -c x', 'grep -r bash src', 'which bash', 'cat tee', 'ls cp', 'printf %s sh'])
      assert.equal(guarded(command), null, command)
  })
})

describe('a shell that reads its commands from a process substitution', () => {
  it('is unreadable with source and with a dot, as with bash, and a file given to them is not', () => {
    for (const command of [`source <(printf x)`, `. <(printf x)`, `bash <(printf x)`, `source`, '.'])
      assert.equal(isUnreadable(command), true, command)
    for (const command of ['source ./env.sh', '. ./env.sh', 'bash ./run.sh', 'source "$HOME/.profile"'])
      assert.equal(isUnreadable(command), false, command)
  })
})
