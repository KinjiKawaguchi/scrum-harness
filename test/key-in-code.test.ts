import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const root = mkdtempSync(join(tmpdir(), 'scrum-key-in-code-'))
const KEYS = join(root, 'keys')
mkdirSync(KEYS)
const KEY = join(KEYS, 'acme-app-AppWorker.key')
const p = paths(join(root, 'state'))
const isRefused = (command: string): boolean => selfGuardReason({ tool_name: 'Bash', tool_input: { command }, cwd: '/work/app' }, p, { isStoreGuarded: false, keys: { dirs: [KEYS], launchers: [] } }) !== null

/** Each way in which a line gives a program its code. */
const ON_INPUT: readonly (readonly [string, (program: string, code: string) => string])[] = [
  ['a here-string', (program, code) => `${program} <<< '${code}'`],
  ['a here-document', (program, code) => `${program} <<'E'\n${code}\nE`],
  ['a pipe from echo', (program, code) => `echo '${code}' | ${program}`],
  ['a pipe from printf', (program, code) => `printf '%s' '${code}' | ${program}`],
  ['a pipe from a here-document', (program, code) => `cat <<'E' | ${program}\n${code}\nE`],
  ['a pipe from a group', (program, code) => `{ echo '${code}'; } | ${program}`],
  ['a process substitution', (program, code) => `${program} < <(echo '${code}')`],
  ['a substitution in backticks', (program, code) => `${program} \`sed p <<< '${code}'\``],
  ['a substitution by a tool whose output is not told', (program, code) => `${program} <<< "$(sed p <<'E'
${code}
E
)"`],
]
const AS_A_WORD: readonly string[] = [
  'lldb -b -o', '/usr/bin/lldb -b --one-line', 'xcrun lldb -o', 'gdb -batch -ex', 'make --eval', 'gmake -E', 'ipython -c', 'jshell -e', 'tsx -e', 'npx tsx -e', 'npx -y tsx@4 -e', 'bunx ts-node -e', 'julia -e', 'R -e', 'groovy -e', 'pwsh -Command', 'nu -c', 'nvim -c', 'node -e', 'python3 -c', 'ruby -e', 'sqlite3 a.db', 'env A=b lldb -o',
]
const PROGRAMS: readonly string[] = ['lldb', 'gdb', 'make -f -', 'irb', 'pry', 'jshell', 'ipython', 'tsx', 'npx tsx -', 'node', 'node -', 'python3', 'ruby', 'perl', 'osascript', 'sqlite3', 'sudo -u alice node']
/** Code that has a blank in it, as most code has: a word without one is judged as a path by itself. */
const codeOn = (file: string): string => `x = read "${file}"`

describe('a key named in the code that a program is given', () => {
  it('is refused as a word of the command, whatever the program', () => {
    for (const program of AS_A_WORD) assert.ok(isRefused(`${program} '${codeOn(KEY)}'`), program)
  })
  it('is refused on the input of the program, whichever way it comes there', () => {
    for (const [way, line] of ON_INPUT) for (const program of PROGRAMS) assert.ok(isRefused(line(program, codeOn(KEY))), `${program}: ${way}`)
  })
  it('is refused as the value of a name', () => {
    for (const line of [`make F=${KEY} a`, `lldb -o 'env F=${KEY}'`, `echo 'F=${KEY}' | make -f - a`]) assert.ok(isRefused(line), line)
  })
  it('is refused where the folder has the sign of a value in its name', () => {
    const dir = join(root, 'a=b', 'keys=c')
    const isRefusedThere = (command: string): boolean => selfGuardReason({ tool_name: 'Bash', tool_input: { command }, cwd: '/work/app' }, p, { isStoreGuarded: false, keys: { dirs: [dir], launchers: [] } }) !== null
    for (const line of [`node -e 'x = read(${dir}/x.key)'`, `echo 'x = read(${dir}/x.key)' | node`]) assert.ok(isRefusedThere(line), line)
  })
  it('is let through where the code names another file', () => {
    const other = join(root, 'work', 'a.txt')
    for (const program of AS_A_WORD) assert.equal(isRefused(`${program} '${codeOn(other)}'`), false, program)
    for (const [way, line] of ON_INPUT) for (const program of PROGRAMS) assert.equal(isRefused(line(program, codeOn(other))), false, `${program}: ${way}`)
  })
})

describe('a key named in a text that is no code', () => {
  it('is let through in a message, and in a line that runs code by itself', () => {
    for (const line of [`git commit -m 'keep ${KEY} out'`, `gh issue create --body 'see ${KEY} and run make'`, `echo 'see ${KEY}' | cat`, `echo 'see ${KEY}' | grep make`, `echo 'see ${KEY}'; make test`, `git commit -m 'see ${KEY}' && node test.js`]) assert.equal(isRefused(line), false, line)
  })
  it('leaves the ordinary calls of these programs alone', () => {
    for (const line of ['make test', 'make -j4 CC=clang build', 'make help | grep "a b"', 'lldb -b -o "bt all" app', 'gdb -batch -ex bt ./app core', 'npx tsx src/a.ts --name "a b"', 'git log | node count.js', 'curl -s https://example.com/a.json | python3 -c "import json, sys; print(json.load(sys.stdin))"']) assert.equal(isRefused(line), false, line)
  })
})
