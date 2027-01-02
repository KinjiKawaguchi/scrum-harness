import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** The folder below is only a name: nothing is made or read in it. */
const STORE = join(homedir(), 'made-up-folder', 'scrum')
const judged = (command: string): string | null => selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, paths(STORE), { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true })
const areLeftAlone = (lines: readonly string[]): void => {
  for (const line of lines) assert.equal(judged(line), null, line)
}
const areRefused = (lines: readonly string[]): void => {
  for (const line of lines) assert.notEqual(judged(line), null, line)
}

describe('a dollar sign in the code of a program', () => {
  it('makes no place unknown where the shell puts nothing in', () => {
    areLeftAlone([
      `python3 -c 'import re; print(re.search(r"a$", "b"))'`, `python3 -c 'import re; s = open("a.md").read(); open("a.md", "w").write(re.sub(r"x$", "y", s))'`, `node -e 'console.log(/a$/.test("b"))'`, `node -e 'fs.writeFileSync("a.md", s.replace(/a$/, "b"))'`,
      `perl -ne 'print if /a$/' f`, `perl -ne 'print "$1 $2" if /(a) (b)$/' f`, `perl -pi -e 's/(a)b/$1/' f.md`, `perl -0pi -e 's/(a)\\n(b)$/$1 > $2/g; s|c$||' f.md`, `ruby -ne 'puts $1 if /(a)$/' f`,
      `sed -i 's/a$//' f.md`, `sed -i '$d' f.md`, `sed -i -e '/a$/d' -e '$s/a/b/' f.md`, `perl -ne 's/a$//; print "$_"' f`, `perl -ne 'print $1 if m/^(a)$/ and !/b$/i' f`, `sed -i '' 's/$x/y/' f.md`,
    ])
  })
  it('is no pardon for a word the shell puts a value in as the line is read a second time', () => {
    areRefused([`eval sed -i 1d '$x'`])
  })
  it('is no pardon for a guarded file that the line names', () => {
    areRefused([`sed -i '$d' ${STORE}/config.json`, `perl -pi -e 's/a$/b/' ${STORE}/config.json`, `node -e 'fs.writeFileSync("${STORE}/config.json", "a$")'`, `python3 -c 'import re; open("${STORE}/config.json", "w").write(re.sub("a$", "", "b"))'`])
  })
})
