import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { editorLinesOnInput, linesOfEditor } from '../src/hooks/editor-lines.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { expectLinesOnInput } from '../src/hooks/typed-lines.ts'
import { paths } from '../src/store.ts'

/** The folder below is only a name: nothing is made or read in it. */
const TOP = '/made-up/top'
const isRefused = (command: string): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, paths(`${TOP}/scrum`), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [`${TOP}/agent-keys`], launchers: [] }, refusesUnknownTargets: true }) !== null

describe('the code that a program is given on its input', () => {
  it('is judged for the commands it runs, by ed as by the other editors', () => {
    for (const code of ['!LINE', '1,5!LINE', 'r !LINE', '$r !LINE', 'w !LINE', 'e !LINE', 'g/a/!LINE', "'a,'b!LINE", '/a/r !LINE']) {
      const text = code.replace('LINE', `rm -rf ${TOP}/scrum`)
      for (const line of [`ed f <<< "${text}"`, `ed -s f <<E\n${text}\nE`, `echo "${text}" | ed -s f`]) if (!line.includes('$r')) assert.ok(isRefused(line), line)
      assert.deepEqual(linesOfEditor(['ed', 'f'], [code]), ['LINE'], code)
    }
    for (const line of ["ed f <<< '!date'", "ed f <<< 'r !date'", 'ed -s f <<E\n1i\n#!/bin/bash -e\n.\nw\nE', 'ed -s f < a']) { assert.equal(isRefused(line), false, line); assert.equal(isUnreadable(line), false, line) }
    // A text that is put into the file runs nothing.
    assert.deepEqual(linesOfEditor(['ed', '-s', 'f'], ['a\nrun! LINE\n.\nw']), [])
  })
  it('is refused where it starts a shell that reads the rest of the input', () => {
    for (const shell of ['sh', 'bash', 'su', 'ssh localhost']) {
      for (const editor of ['ed -s f', 'ex -s f', 'vim -es f']) for (const code of [`!${shell}`, `r !${shell}`]) assert.ok(isUnreadable(`${editor} <<E\n${code}\nls\nE`), `${editor} ${code}`)
      for (const code of [`silent !${shell}`, `:sil! !${shell}`, `%w !${shell}`]) assert.ok(isUnreadable(`ex -s f <<'E'\n${code}\nls\nE`), code)
      for (const program of ['expect', 'expect -']) for (const code of [`system ${shell}`, `exec ${shell}`, `system "${shell}"`, `system {${shell}}`, `puts [exec ${shell}]`]) assert.ok(isUnreadable(`${program} <<'E'\n${code}\nls\nE`), `${program} ${code}`)
      for (const line of [`vim -c '!${shell}' f < a`, `vim '+!${shell}' f < a`, `ex -c 'r !${shell}' f < a`, `ed '!${shell}' < a`, `expect -c 'system ${shell}' < a`, `echo ls | expect -c 'exec ${shell}'`]) assert.ok(isUnreadable(line), line)
    }
  })
  it('goes through where the program it starts reads something else', () => {
    for (const line of [
      'ex -s f <<E\n1i\n#!/bin/sh\n.\nw\nE', 'ex -s f <<E\na\nrun! sh\n.\nE', "ex -s f <<< '!bash a.sh'", "vim -c '!sh' f", "vim -c '!sh' f < /dev/null", "nvim -es f <<< '!su'", "vim -c 'w !sudo tee %' f",
      'expect <<E\nspawn ssh h\nexpect "$ "\nsend "ls\\r"\ninteract\nE', 'expect <<E\nspawn bash\nexpect eof\nE', 'expect <<E\nexec bash a.sh\nE', 'expect <<E\nset a [exec date]\nE', "expect -c 'system sh'", 'expect -f a < b', "osascript <<< 'do shell script \"su\"'",
    ]) { assert.equal(isUnreadable(line), false, line); assert.equal(isRefused(line), false, line) }
  })
  it('is read by the program it is for', () => {
    assert.deepEqual(editorLinesOnInput(['ex', '-c', '!a', '+!b', '-c!c', 'f'], ['w\n:2r !d']), ['a', 'b', 'c', 'd'])
    assert.deepEqual(editorLinesOnInput(['cat', '!a'], ['!b']), [])
    assert.deepEqual(expectLinesOnInput(['expect', '-c', 'system "a b"; exec {c d}'], ['exec e; f\nsystem g h']), ['a b', 'c d', 'e', 'g h'])
    assert.deepEqual(expectLinesOnInput(['cat', 'system a'], ['system b']), [])
  })
})
