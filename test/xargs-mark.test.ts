import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseConfig, type Config } from '../src/config.ts'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { handleHook, type HookDeps } from '../src/hooks/handlers.ts'
import { paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base } from './helpers.ts'

/** How xargs is told which mark to put each line in place of: the options, with the mark each puts. */
const MARKS: readonly (readonly [options: string, mark: string])[] = [
  ['-I{}', '{}'], ['-I {}', '{}'], ['-I%', '%'], ['-I @@', '@@'], ['-J%', '%'], ['-J @', '@'], ['-i', '{}'], ['-i%', '%'], ['--replace', '{}'], ['--replace=@@', '@@'],
]
const SHELLS = ['sh', 'bash', 'zsh', 'dash', 'env sh', 'nice bash', 'timeout 5 sh']
/** The strings of a shell with the mark standing in them, in the places a string has. */
const STRINGS = (mark: string): readonly string[] => [`echo ${mark}`, `ls ${mark}`, `agency decide ${mark}`, `${mark}`, `cd ${mark} && make`, `echo "${mark}"`, `x=${mark}; ls`]

describe('the mark of xargs inside the string of a shell', () => {
  it('is not read, since what xargs reads becomes part of a command line', () => {
    for (const [options, mark] of MARKS) for (const shell of SHELLS) for (const string of STRINGS(mark)) {
      for (const quote of ["'", '"']) {
        const line = `ls | xargs ${options} ${shell} -c ${quote}${string.replaceAll('"', '')}${quote}`
        assert.equal(isUnreadable(line), true, line)
      }
    }
  })

  it('is not read behind other wrappers and options of xargs', () => {
    for (const [options, mark] of MARKS) for (const lead of ['xargs -0', 'xargs -n 1', 'xargs -P 4', 'nice xargs', 'env xargs', 'xargs -r']) {
      const line = `ls | ${lead} ${options} sh -c 'echo ${mark}'`
      assert.equal(isUnreadable(line), true, line)
    }
  })

  it('is read when the mark is a separate argument, which the string reads as $1', () => {
    for (const [options, mark] of MARKS) for (const shell of SHELLS) {
      for (const line of [`ls | xargs ${options} ${shell} -c 'echo "$1"' _ ${mark}`, `ls | xargs ${options} ${shell} -c 'echo "$0"' ${mark}`]) assert.equal(isUnreadable(line), false, line)
    }
  })

  it('is read when no shell string holds it', () => {
    for (const [options, mark] of MARKS) {
      for (const line of [`ls | xargs ${options} echo ${mark}`, `ls | xargs ${options} cp ${mark} /tmp/x`, `ls | xargs ${options} sh script.sh ${mark}`, `ls | xargs ${options} echo sh -c 'ls ${mark}'`]) assert.equal(isUnreadable(line), false, line)
    }
    for (const line of ["ls | xargs -n 1 sh -c 'echo $0'", "ls | xargs sh -c 'echo {}'", "sh -c 'echo {}'", "ls | xargs -I% sh -c 'echo {}'"]) assert.equal(isUnreadable(line), false, line)
  })
})

describe('the refusal of a line with the mark of xargs in a string', () => {
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-xargs-mark-')))
  const own = parseConfig({ ...base, techlead: 'Lead', members: [] }) as Config
  const deps: HookDeps = {
    p, config: own, now: new Date(), identity: { sessionId: 'sid-Lead', name: 'Lead', pid: null },
    ports: { actions: fakePorts().actions, code: fakePorts().code, sessions: fakePorts().sessions }, spawnRefresh: () => undefined, spawnMoveRefused: () => undefined, spawnCheckpoint: () => undefined,
  }
  const reasonOf = (command: string): string => JSON.stringify(handleHook('PreToolUse', { tool_name: 'Bash', tool_input: { command } }, deps).stdout) ?? ''

  it('names the way out: the mark passed as an argument', () => {
    const reason = reasonOf("ls | xargs -I% sh -c 'echo %'")
    assert.match(reason, /deny/)
    assert.match(reason, /pass it as an argument/)
    assert.match(reason, /_ \{\}/)
  })

  it('names the way out for the name that find puts in place of a mark as well', () => {
    const reason = reasonOf("find . -exec sh -c 'wc -l {}' \\;")
    assert.match(reason, /deny/)
    assert.match(reason, /xargs or find/)
    assert.match(reason, /pass it as an argument/)
  })

  it('does not refuse the way out itself', () => {
    assert.doesNotMatch(reasonOf("ls | xargs -I% sh -c 'echo \"$1\"' _ %"), /deny/)
  })
})
