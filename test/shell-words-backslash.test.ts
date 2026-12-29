import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { inEitherReading } from '../src/hooks/shell-escapes.ts'
import { simpleCommands } from '../src/hooks/shell-words.ts'
import { paths } from '../src/store.ts'

const wordOf = (quoted: string): string | undefined => simpleCommands(`echo ${quoted}`)[0]?.words[1]

describe('a backslash between double quotes', () => {
  it('stays in the word where it escapes nothing, as the shells leave it', () => {
    for (const [quoted, word] of [['"a\\x61"', 'a\\x61'], ['"a\\nb"', 'a\\nb'], ['"a\\ b"', 'a\\ b'], ['"\\\'"', "\\'"]]) assert.equal(wordOf(quoted as string), word)
  })

  it('is taken out in front of a dollar, a backtick, a double quote, a backslash and a line break', () => {
    for (const [quoted, word] of [['"a\\$b"', 'a$b'], ['"a\\`b"', 'a`b'], ['"a\\"b"', 'a"b'], ['"a\\\\b"', 'a\\b'], ['"a\\\nb"', 'ab']]) assert.equal(wordOf(quoted as string), word)
  })

  it('stays in a default value between double quotes, but not in front of the brace that would end it', () => {
    for (const [quoted, word] of [['"${x:-a\\b}"', '${x:-a\\b}'], ['"${x:-a\\}b}"', '${x:-a}b}'], ['"${x:-a\\$b}"', '${x:-a$b}'], ['"a\\}b"', 'a\\}b'], ['${x:-a\\b}', '${x:-ab}']]) assert.equal(wordOf(quoted as string), word)
  })

  it('is read as taken out as well, since the program that is given the word may take it out itself', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-backslash-programs-')))
    const keys = join(p.dir, 'keys-of', 'workers')
    mkdirSync(keys, { recursive: true })
    const reason = (command: string): string | null => selfGuardReason({ tool_name: 'Bash', tool_input: { command }, cwd: '/work/app' }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [keys], launchers: [] }, refusesUnknownTargets: true })
    const key = `${p.dir}/keys-of/work\\ers/one.key`
    for (const line of [`echo "${key}" | xargs cat`, `echo "${key}" | while read f; do cat $f; done`, `find / -path "${key}"`, `node -e "require('fs').writeFileSync('${p.dir}/conf\\ig.json', 'x')"`, `perl -e "open F, '>${p.dir}/conf\\ig.json'"`]) assert.notEqual(reason(line), null, line)
    for (const line of ['grep -rn "config\\.json" src', 'sed -n "s/a\\.b/c/p" a.txt', 'node -e "console.log(1, \'a\\n\')"', 'rg "\\bconst\\b" src | head']) assert.equal(reason(line), null, line)
  })

  it('stays in the word again after such a reading, also one that ends in an error', () => {
    const seen: (string | undefined)[] = []
    const read = (): null => {
      seen.push(wordOf('"a\\x"'))
      if (seen.length === 2) throw new Error('stopped')
      return null
    }
    assert.throws(() => inEitherReading(read, (found) => found !== null), /stopped/)
    assert.deepEqual([...seen, wordOf('"a\\x"')], ['a\\x', 'ax', 'a\\x'])
  })

  it('is read once where every backslash escapes something, or where the first reading finds something', () => {
    const readingsOf = (line: string, isFound: boolean): number => {
      let readings = 0
      inEitherReading(() => {
        simpleCommands(line)
        readings += 1
      }, () => isFound)
      return readings
    }
    assert.equal(readingsOf('echo "a\\$x \\" \\\\ \\` \\\n"', false), 1)
    assert.equal(readingsOf("grep '\\bconst' a\\ b", false), 1)
    assert.equal(readingsOf('echo "a\\x"', true), 1)
    assert.equal(readingsOf('echo "a\\x"', false), 2)
    assert.equal(readingsOf('echo a', false), 1)
  })

  it('leaves a line unread that is not read with it taken out', () => {
    assert.equal(isUnreadable('echo ls | "ba\\sh"'), true)
  })

  it('leaves the string of a shell as that shell reads it', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-backslash-')))
    const reason = (command: string): string | null => selfGuardReason({ tool_name: 'Bash', tool_input: { command }, cwd: '/work/app' }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true })
    assert.notEqual(reason(`bash -c "\\$'\\x61gency' decide 5"`), null)
    assert.equal(reason(`bash -c "printf 'a\\tb\\n'"`), null)
  })
})
