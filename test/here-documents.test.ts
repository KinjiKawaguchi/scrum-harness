import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { MOST_DEPTH, simpleCommands } from '../src/hooks/shell-words.ts'

/** `inner` behind `levels` substitutions, one in another. */
const nested = (levels: number, inner: string): string => `${'$('.repeat(levels)}${inner}${')'.repeat(levels)}`
const programs = (line: string): readonly string[] => simpleCommands(line).map(({ words }) => words[0] ?? '')

describe('the depth of a line', () => {
  const half = Math.ceil(MOST_DEPTH / 2) + 4

  it('is counted on through backticks and through the body of a here-document', () => {
    for (const line of [
      `echo ${nested(half, `\`echo ${nested(half, 'x')}\``)}`,
      `echo ${nested(half, `x\ncat <<EOF\n${nested(half, 'y')}\nEOF\n`)}`,
    ]) assert.equal(isUnreadable(line), true, line)
  })

  it('is not reached by either half alone', () => {
    for (const line of [`echo ${nested(half, 'x')}`, `echo \`echo ${nested(half, 'x')}\``, `cat <<EOF\n${nested(half, 'y')}\nEOF`]) assert.equal(isUnreadable(line), false, line)
  })
})

describe('the body of a here-document', () => {
  it('that expands what cannot be read makes the line one that cannot be read', () => {
    for (const line of ['cat <<EOF\n${ ls; }\nEOF', 'cat <<EOF\n`echo ${ ls; }`\nEOF']) assert.equal(isUnreadable(line), true, line)
  })

  it('that has no last line in a substitution is not read', () => {
    for (const line of ["echo $(cat <<'EOF'\nabc", 'x=$(cat <<EOF\nabc']) assert.equal(isUnreadable(line), true, line)
    assert.equal(isUnreadable("cat <<'EOF'\nabc"), false)
  })

  it('in a substitution is also read behind its first parenthesis, where the bash of macOS goes on', () => {
    assert.ok(programs("echo $(cat <<'EOF'\n) ; made-up-program x\nEOF\n)").includes('made-up-program'))
    assert.ok(!programs("cat <<'EOF'\n) ; made-up-program x\nEOF").includes('made-up-program'))
  })
})
