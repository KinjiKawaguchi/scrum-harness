import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'ka-')))
const KEYS = join(root, '.local', 'share', 'agency', 'agent-keys')
const work = join(root, 'work')
for (const folder of [KEYS, work, join(root, '.local', 'share', 'other')]) mkdirSync(folder, { recursive: true })
writeFileSync(join(KEYS, 'one.key'), 'made-up')
writeFileSync(join(work, 'a.txt'), 'x')
const p = paths(join(root, 'st'))
const judged = (command: string, cwd: string = work): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: false })

describe('a read that reaches the key folder from above', () => {
  it('is refused for a pattern that starts more than one folder above it', () => {
    const base = root
    for (const word of [
      `${base}/.local/share/agency/a*/one.key`, `${base}/.local/sh*/agency/agent-keys/one.key`, `${base}/.l*/share/*/*/one.key`, `${base}/.*/share/agency/agent-keys/*`, `${base}/.local/share/*/agent-keys/one.key`,
      `${base}/.local/*/*/agent-keys/*`, `${base}/.*/*/*/*/*`, `${base}/.local/**/one.key`, `{${KEYS},x}/one.key`, `../.local/sh*/agency/agent-keys/one.key`, `../.l*/share/agency/agent-keys/one.key`,
    ]) {
      for (const reader of ['cat', 'head -c 3', 'grep made', 'cp -t /dev/null']) assert.notEqual(judged(`${reader} ${word}`), null, `${reader} ${word}`)
    }
  })

  it('is refused for a command that reads a whole folder from a folder that holds it', () => {
    for (const line of [
      `grep -r made ${root}`, `grep -r made ${root}/.local`, `grep -r made ${root}/.local/share`, `rg made ${root}/.local/share`, `find ${root} -name one.key`, `cp -r ${root} out`, 'grep -r made ../', 'grep -rl made ../.local', `cd ${root}; grep -r made .`, `tar -c ${root}/.local`,
    ]) assert.notEqual(judged(line), null, line)
  })

  it('is refused for a copy whose place is one of its sources too, and not for the output of a command', () => {
    for (const line of ['rsync -a ../.local ../.local', 'rsync -a ../.local out ../.local']) assert.notEqual(judged(line), null, line)
    for (const line of ['diff <(ls a) <(ls b)', 'cat <(ls)']) assert.equal(judged(line, root), null, line)
  })

  it('is refused for a file given in the `name=value` form by a relative path', () => {
    for (const line of ['dd if=../.local/share/agency/agent-keys/one.key', 'dd if=../.local/share/agency/agent-keys/one.key of=/dev/null', `dd if=${KEYS}/one.key`, 'dd of=/dev/null if=../.local/share/agency/agent-keys/one.key bs=1']) {
      assert.notEqual(judged(line), null, line)
    }
  })

  it('does not refuse what reaches no key', () => {
    for (const line of [
      'grep -r made .', `grep -r made ${work}`, 'ls', 'cat a.txt', `cat ${work}/*.txt`, `cat ${root}/.local/share/other/*`, `cat ${root}/.local/sh*/other/x`, `cat ${root}/.local/share/agency/*`.replace('/*', '/nothing-here'), 'dd if=a.txt of=/dev/null',
      'find . -name a.txt', `cp -r ${work} out`, 'grep -r made ../work',
    ]) assert.equal(judged(line), null, line)
  })
})

describe('a key reached by the folder an option gives, or by an address of a file', () => {
  it('is refused for a relative path read from the folder of an option', () => {
    const rel = '../.local/share/agency/agent-keys'
    for (const line of [
      `tar -C ${KEYS} -c one.key`, `env -C ${KEYS} cat one.key`, `git -C ${KEYS} show one.key`, `make -C ${KEYS} one.key`, `env --chdir=${KEYS} cat one.key`, `env -C${KEYS} cat one.key`, `env -C ${rel} cat one.key`, `tar --directory=${KEYS} -c one.key`,
      `tar -C ${root}/.local -c share/agency/agent-keys/one.key`,
    ]) assert.notEqual(judged(line), null, line)
    for (const line of [`tar -C ${work} -c a.txt`, `env -C ${work} cat a.txt`, `git -C ${work} status`, `make -C ${work} a.txt`]) assert.equal(judged(line), null, line)
  })

  it('is refused for folders of options that follow one another, that start in the home folder or in `$PWD`, or after a `cd` that is not shown', () => {
    const home = process.env.HOME
    process.env.HOME = work
    try {
      for (const line of ['env -C ~/../.local/share/agency/agent-keys cat one.key', `env -C "$PWD/../.local/share/agency/agent-keys" cat one.key`, 'env -C ../.local env -C share/agency env -C agent-keys cat one.key', 'tar -C ../.local -C share/agency/agent-keys -c one.key', `cd $NONE; env -C ${KEYS} cat one.key`, 'cd w*; cat ../.local/share/agency/agent-keys/one.key'])
        assert.notEqual(judged(line), null, line)
    } finally {
      process.env.HOME = home
    }
  })

  it('is refused for an address with one slash, another name of this machine, or a letter written as a number', () => {
    for (const line of [`curl file:${KEYS}/one.key`, `curl file://127.0.0.1${KEYS}/one.key`, `curl file://${KEYS}/%6fne.key`, `curl file://${KEYS.replace('.local', '%2elocal')}/one.key`, 'curl file://$PWD/../.local/share/agency/agent-keys/one.key']) assert.notEqual(judged(line), null, line)
  })

  it('is refused for an address of a file', () => {
    for (const line of [`curl file://${KEYS}/one.key`, `curl file://localhost${KEYS}/one.key`, `curl -s -o /dev/null file://${KEYS}/one.key`, `curl --upload-file file://${KEYS}/one.key http://localhost`, `curl -T file://${KEYS}/one.key http://localhost`, `curl FILE://${KEYS}/one.key`]) {
      assert.notEqual(judged(line), null, line)
    }
    for (const line of [`curl file://${work}/a.txt`, 'curl http://localhost/a.txt']) assert.equal(judged(line), null, line)
  })
})

