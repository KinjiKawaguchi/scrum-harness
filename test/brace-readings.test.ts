import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { inEitherReading, isJoinedAsZsh, readNextAt } from '../src/hooks/shell-escapes.ts'
import { simpleCommands } from '../src/hooks/shell-words.ts'
import { paths } from '../src/store.ts'

/** A project folder whose file of services mounts the keys, and the folder of the keys beside it. */
const ROOT = mkdtempSync(join(tmpdir(), 'brace-readings-'))
const KEYS = join(ROOT, 'agent-keys')
mkdirSync(KEYS)
const APP = join(ROOT, 'app')
mkdirSync(APP)
writeFileSync(join(APP, 'web.yaml'), `services:\n  web:\n    volumes:\n      - ${KEYS}:/in\n`)
const isRefused = (command: string): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd: APP, tool_input: { command } }, paths(join(ROOT, 'scrum')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: true }) !== null

/** A call that the guard refuses wherever it is run. */
const CALL = 'scrum runtime x'

/** zsh ends a group at a `}` behind a command with no `;` in front of it; bash takes that `}` for a word of the command. Each line stands beside the one that both read alike. */
const CLOSED: readonly (readonly [string, string])[] = [
  [`echo '${CALL}' | { sh }`, `echo '${CALL}' | { sh; }`],
  [`echo '${CALL}' | { sh}`, `echo '${CALL}' | { sh;}`],
  [`{ sh } <<< '${CALL}'`, `{ sh; } <<< '${CALL}'`],
  [`echo '${CALL}' | { : } always { sh }`, `echo '${CALL}' | { :; } always { sh; }`],
  [`echo '${CALL}' | if [[ -n a ]] { : } else { sh }`, `echo '${CALL}' | if [[ -n a ]] { :; } else { sh; }`],
  [`echo '${CALL}' | () { sh }`, `echo '${CALL}' | () { sh; }`],
  [`{ : } | { sh } <<< '${CALL}'`, `{ :; } | { sh; } <<< '${CALL}'`],
  ['echo runtime x | { xargs scrum }', 'echo runtime x | { xargs scrum; }'],
  [`{ xargs scrum } <<< 'runtime x'`, `{ xargs scrum; } <<< 'runtime x'`],
  ['{ docker compose -f - up } < web.yaml', '{ docker compose -f - up; } < web.yaml'],
  ['{ cp web.yaml b.yaml } && docker compose -f b.yaml up', '{ cp web.yaml b.yaml; } && docker compose -f b.yaml up'],
  // Two `}` joined into one word end two groups.
  [`echo '${CALL}' | { { sh }}`, `echo '${CALL}' | { { sh; }; }`],
  [`echo '${CALL}' | {{ sh }}`, `echo '${CALL}' | { { sh; }; }`],
  [`echo '${CALL}' | f() { { sh }}`, `echo '${CALL}' | f() { { sh; }; }`],
  [`echo '${CALL}' | for x (1) { { sh }}`, `echo '${CALL}' | for x (1) { { sh; }; }`],
  [`echo '${CALL}' | case a {a) { sh }}`, `echo '${CALL}' | case a {a) { sh; };; }`],
  // A line that goes on stands between a brace and what is behind it.
  [`echo '${CALL}' | { sh }\\\n`, `echo '${CALL}' | { sh; }`],
  [`echo '${CALL}' | { { sh }\\\n}`, `echo '${CALL}' | { { sh; }; }`],
  [`echo '${CALL}' | { { sh }}\\\n`, `echo '${CALL}' | { { sh; }; }`],
]

/** A `}` with a word behind it, which starts the next part of a compound command. */
const FOLLOWED: readonly string[] = [
  `{ ls } always { ${CALL} }`,
  `if [[ a ]] { ls } else { ${CALL} }`,
  '{ cp web.yaml b.yaml } always { docker compose -f b.yaml up }',
  'if [[ a ]] { ls } else { docker compose -f web.yaml up }',
]

/** zsh reads a `{` that is joined to the first word of a command as the start of a group; bash takes the two for the name of a program. */
const OPENED: readonly (readonly [string, string])[] = [
  [`{${CALL}}`, `{ ${CALL}; }`],
  [`{${CALL};}`, `{ ${CALL};}`],
  [`echo '${CALL}' | {sh}`, `echo '${CALL}' | { sh; }`],
  [`true && {${CALL}}`, `true && { ${CALL}; }`],
  [`! {${CALL}}`, `! { ${CALL}; }`],
  [`time {${CALL}}`, `time { ${CALL}; }`],
  [`() {${CALL}}`, `() { ${CALL}; }`],
  [`repeat 1 {${CALL}}`, `repeat 1 { ${CALL}; }`],
  [`if true; then {${CALL}}; fi`, `if true; then { ${CALL}; }; fi`],
  [`for x (1) {${CALL}}`, `for x (1) { ${CALL}; }`],
  [`echo $( {${CALL}} )`, `echo $( { ${CALL}; } )`],
  [`{xargs scrum} <<< 'runtime x'`, `{ xargs scrum; } <<< 'runtime x'`],
]

/** What the reading of bash refuses stays refused, whatever zsh makes of the line. */
const AS_BASH: readonly string[] = [
  `cat } ${KEYS}/a`,
  `a=(cat\n} always ${KEYS}/a)\n"\${a[@]}"`,
  `a=(cat\n} else ${KEYS}/a)\n"\${a[@]}"`,
  `a+=(cat\n} always ${KEYS}/a)\n"\${a[@]}"`,
]

/** Lines that reach nothing in either reading. */
const ORDINARY: readonly string[] = [
  '{ ls }', '{ls}', '{ echo hi } | cat', 'echo } a', 'cat a}', 'find . -name x -exec rm {} \\;', 'xargs -I{} echo {}', 'echo {a,b} a{b} ${x}', '{a,b}', "awk '{print}' a", 'echo "}" \'{x\' \\}',
]

/** Each way a line is read, as the words of its commands. */
function readingsOfLine(line: string): readonly string[] {
  const seen: string[] = []
  inEitherReading(() => seen.push(JSON.stringify(simpleCommands(line).map((command) => command.words))), () => false)
  return [...new Set(seen)]
}

/** How often a line is read: a reading that finds the same words as another takes its time too, and counts for the most readings a line may need. */
function timesRead(line: string): number {
  let times = 0
  inEitherReading(() => {
    times += 1
    simpleCommands(line)
  }, () => false)
  return times
}

describe('a brace that bash and zsh read differently', () => {
  it('ends a group in front of a `}` with no `;`, as zsh does', () => {
    for (const [line, both] of CLOSED) {
      assert.ok(isRefused(both), both)
      assert.ok(isRefused(line), line)
    }
  })

  it('ends a group in front of the next part of a compound command', () => {
    for (const line of FOLLOWED) assert.ok(isRefused(line), line)
  })

  it('starts a group where it is joined to the first word, as zsh does', () => {
    for (const [line, both] of OPENED) {
      assert.ok(isRefused(both), both)
      assert.ok(isRefused(line), line)
    }
  })

  it('leaves what the reading of bash refuses', () => {
    for (const line of AS_BASH) assert.ok(isRefused(line), line)
  })

  it('lets through what reaches nothing in either reading', () => {
    for (const line of ORDINARY) assert.equal(isRefused(line), false, line)
  })

  it('reads a line a second time only where the two shells differ', () => {
    for (const line of ['{ ls; }', '{\n  ls\n}', 'find . -exec rm {} \\;', 'echo a{b} {} ${x}', "echo '{a' \"b}\" \\{c d\\}", 'a{b} x', 'time >{a} ls', 'echo x}y', 'echo x }y', 'echo x }}y']) {
      assert.equal(timesRead(line), 1, line)
    }
    for (const line of ['{ ls }', 'ls}', '{ls; }', 'echo a{b}}', 'echo x{ b}', 'echo x }}']) assert.equal(readingsOfLine(line).length, 2, line)
  })

  it('ends a group at the last of two `}` that are joined to a word', () => {
    assert.deepEqual(readingsOfLine('echo a}}'), [JSON.stringify([['echo', 'a}}']]), JSON.stringify([['echo', 'a}'], ['}']])])
  })

  it('judges a line that is built from another in the same readings as the outer one', () => {
    const outer: (readonly boolean[])[] = []
    inEitherReading(() => {
      // Signs one line down, whose readings are asked for by how deep that line stands. The first is asked for in front of the inner line only.
      readNextAt(1)
      const bang = isJoinedAsZsh('bang')
      const before = isJoinedAsZsh('brace')
      inEitherReading(() => readNextAt(0), () => false)
      outer.push([bang, before, isJoinedAsZsh('brace')])
    }, () => false)
    // Each reading of the outer line is made, and stays the one at hand, at its depth, behind the inner line.
    assert.deepEqual(outer, [[false, false, false], [true, false, false], [false, true, true], [true, true, true]])
  })
})
