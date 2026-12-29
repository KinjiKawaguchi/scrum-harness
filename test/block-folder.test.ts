import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** The folders below are only names: nothing is made or read in them. */
const TOP = '/made-up/top'
const isRefused = (command: string): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, paths(`${TOP}/scrum`), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [`${TOP}/agent-keys`], launchers: [] }, refusesUnknownTargets: true }) !== null

/** Calls that reach a file of the guard from TOP and nowhere else. */
const CALLS = ['cat agent-keys/one.key', 'rm scrum/config.json']

/** Each kind of block of bash and zsh, with a change of folder (`CD`) inside it that holds for what comes after (`CALL`). */
const BLOCKS: readonly string[] = [
  '{ CD; }; CALL',
  '{ CD }; CALL',
  '{ :; } always { CD; }; CALL',
  '{ :; } always { CD; CALL; }',
  '{ : } always {CD}; CALL',
  '{ :; } always\n{ CD; }; CALL',
  '{ :; } \\\n always { CD; }; CALL',
  '{ :; } always { CD; } 2>&1; CALL',
  '{ if true; then { :; } always { CD }; fi }; CALL',
  '{ CD; } always { :; }; CALL',
  '{ CD; } always { CALL; }',
  'if true; then CD; fi; CALL',
  'if false; then :; else CD; fi; CALL',
  'if false; then :; elif CD; then :; fi; CALL',
  'if [[ a ]] { CD }; CALL',
  'if [[ a ]] { : } else { CD }; CALL',
  'if [[ a ]] CD; CALL',
  'while true; do CD; break; done; CALL',
  'while [[ a ]] { CD; break }; CALL',
  'until false; do CD; break; done; CALL',
  'for x in a; do CD; done; CALL',
  'for x in a; { CD; }; CALL',
  'for x (a) { CD }; CALL',
  'for x (a) CD; CALL',
  'for ((i=0;i<1;i++)); do CD; done; CALL',
  'foreach x (a) CD; end; CALL',
  'repeat 1 CD; CALL',
  'repeat 1 { CD }; CALL',
  'select x in a; do CD; break; done <<< 1; CALL',
  'case a in a) CD;; esac; CALL',
  'case a { a) CD ;; }; CALL',
  'f() { CD; }; f; CALL',
  'function f { CD }; f; CALL',
  '() { CD }; CALL',
  'time { CD; }; CALL',
  '! { CD; }; CALL',
  'true && { CD; } || :; CALL',
  '{ CD; } >/dev/null; CALL',
  'coproc { CD; }; CALL',
  'if [[ a ]] { ls; } else { CD; }; CALL',
  'if [[ a ]] { ls; } else\n{ CD; }; CALL',
]

/** Lines in which the block behind a `;` and `} else` runs a command that is refused where it starts a command, and names no key folder. */
const RUNS: readonly string[] = [
  'if [[ a ]] { cp web.yaml b.yaml; } else { docker compose -f b.yaml up; }',
  'if [[ a ]] { cp web.yaml b.yaml; } else # no\n{ docker compose -f b.yaml up; }',
]

/** What a block is given as input, or what stands in the folder a block moves to, is run by a command of the blocks. */
const RUN_THE_INPUT: readonly string[] = [
  '{ ls; } always { docker compose -f - up; } < web.yaml',
  `{ cd ${TOP}; } always { sh; } < web.yaml`,
  'cat web.yaml | { ls; } always { docker compose -f - up; }',
]

/** A `}` behind other words is an argument to bash, and what follows it is one too: the program reads the file that the line names last. */
const BEHIND_WORDS: readonly string[] = [
  `cat } else { ${TOP}/agent-keys/one.key`,
  `{ cat } always { ${TOP}/agent-keys/one.key; }`,
  `if true; then cat } else { ${TOP}/agent-keys/one.key; fi`,
]

/** In bash a `}` at the start of a line of a list over several lines is an element of the list, and so is what stands beside it: the command reads the key that the list names. */
const LISTS: readonly string[] = ['a=(cat', 'a+=(cat', 'declare -a a=(cat', 'typeset -a a=(cat']
  .flatMap((start) => ['always', 'else'].map((word) => `${start}\n} ${word} ${TOP}/agent-keys/one.key)\n"\${a[@]}"`))

/** A change to the folder that holds the key folder, in an `always` block: what comes after it, and what only names a folder or nothing, is told apart. */
const AFTER_A_CHANGE: readonly (readonly [string, boolean])[] = [
  [`cd ${TOP}/.. && { ls; } always { exit; }`, false],
  [`{ :; } always { cd ${TOP}; }; npm test`, false],
  [`{ :; } always { cd ${TOP}; }; cat agent-keys/one.key`, true],
  [`cd ${TOP} && { ls; } always { cat agent-keys/one.key; }`, true],
  [`cd ${TOP} && { ls; } always { ls agent-keys; }`, true],
  [`cd ${TOP} && { ls; } always { cp agent-keys/one.key /tmp/x; }`, true],
  [`cd ${TOP} && { ls; } always { rm scrum/config.json; }`, true],
  [`cd ${TOP} && { ls; } always { echo x > scrum/config.json; }`, true],
  [`cd ${TOP} && { ls; } always { grep -r x .; }`, true],
  // The same blocks with a change to another folder: it is the folder that the answer is about.
  ['{ :; } always { cd /work/app/src; }; cat agent-keys/one.key', false],
  ['if [[ a ]] { ls; } else { cd /work/app/src; }; cat agent-keys/one.key', false],
]

const lineOf = (block: string, call: string): string => block.replace('CD', `cd ${TOP}`).replace('CALL', () => call)

describe('a change of folder inside a block', () => {
  for (const block of BLOCKS) {
    it(`holds for what comes after it: ${JSON.stringify(block)}`, () => {
      for (const call of CALLS) assert.ok(isRefused(lineOf(block, call)), lineOf(block, call))
    })
  }

  it('starts its commands behind `else` as behind `always`', () => {
    for (const line of RUNS) assert.ok(isRefused(line), line)
  })

  it('refuses a block whose command runs the input', () => {
    for (const line of RUN_THE_INPUT) assert.ok(isRefused(line), line)
  })

  it('leaves a `}` behind other words among them', () => {
    for (const line of BEHIND_WORDS) assert.ok(isRefused(line), line)
  })

  it('leaves what a list over several lines holds', () => {
    for (const line of LISTS) assert.ok(isRefused(line), line)
  })

  it('is judged by what comes behind the change', () => {
    for (const [line, expected] of AFTER_A_CHANGE) assert.equal(isRefused(line), expected, line)
  })

  it('does not hold behind a subshell', () => {
    for (const call of CALLS) assert.ok(!isRefused(lineOf('(CD); CALL', call)), call)
  })
})
