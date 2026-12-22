import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { simpleCommands } from '../src/hooks/shell-words.ts'

/** Each command of a line as its words and the bodies of the here-documents it opens (none: null). */
const read = (source: string): readonly (readonly [string, readonly string[] | null])[] => simpleCommands(source).map((command) => [command.words.join(' '), command.heredocs ?? null] as const)

describe('the here-documents of a command line', () => {
  it('are given to the command that opens them, each up to the line that is its delimiter as the shell reads it', () => {
    assert.deepEqual(read('cat <<EOF\na\nb\nEOF\nls'), [['cat', ['a\nb']], ['ls', null]])
    assert.deepEqual(read("cat <<'A B' | tee\nx\nA B\nls"), [['cat', ['x']], ['tee', null], ['ls', null]])
    assert.deepEqual(read('cat <<"A;B"\nx\nA;B\nls'), [['cat', ['x']], ['ls', null]])
    assert.deepEqual(read('cat <<A\\ B\nx\nA B\nls'), [['cat', ['x']], ['ls', null]])
    assert.deepEqual(read('cat <<E"OF"\nx\nEOF\nls'), [['cat', ['x']], ['ls', null]])
    assert.deepEqual(read('cat << EOF\nx\nEOF\nls'), [['cat', ['x']], ['ls', null]])
    assert.deepEqual(read('cat <<-\t EOF\n\tx\n\tEOF\nls'), [['cat', ['\tx']], ['ls', null]])
    assert.deepEqual(read('cat <<"E\\\nOF"\nx\nEOF\nls'), [['cat', ['x']], ['ls', null]])
  })

  it('end at a line that is the delimiter exactly: not one with blanks around it, and with <<- not one with other than tabs in front', () => {
    assert.deepEqual(read('cat <<EOF\nx\n EOF\ny\nEOF \nz\nEOF\nls'), [['cat', ['x\n EOF\ny\nEOF \nz']], ['ls', null]])
    assert.deepEqual(read('cat <<-EOF\n\tx\n\t\tEOF\nls'), [['cat', ['\tx']], ['ls', null]])
    assert.deepEqual(read('cat <<-EOF\nx\n  EOF\nEOF'), [['cat', ['x\n  EOF']]])
  })

  it('run to the end of the line when no line is the delimiter, and when the delimiter has a newline in it', () => {
    assert.deepEqual(read('cat <<EOF\nx\ny'), [['cat', ['x\ny']]])
    assert.deepEqual(read("cat <<'A\nB'\nx\nA\nB\ny"), [['cat', ['x\nA\nB\ny']]])
  })

  it('are read in turn when a line opens several, and each goes to the command that opens it', () => {
    assert.deepEqual(read('cat <<A; python3 - <<B\nB\nA\ncode\nB\nls'), [['cat', ['B']], ['python3 -', ['code']], ['ls', null]])
    assert.deepEqual(read('cat <<A <<B\n1\nA\n2\nB'), [['cat', ['1', '2']]])
  })

  it('run what an unquoted delimiter lets them substitute, and nothing when the delimiter is quoted or the sign is escaped', () => {
    assert.deepEqual(read('cat <<EOF\n$(ls -l)\nEOF'), [['cat', ['$(ls -l)']], ['ls -l', null]])
    assert.deepEqual(read('cat <<EOF\n`id`\nEOF'), [['cat', ['`id`']], ['id', null]])
    assert.deepEqual(read('cat <<EOF\nx $(echo $(id)) y\nEOF').map(([words]) => words), ['cat', 'id', 'echo $()'])
    assert.deepEqual(read("cat <<'EOF'\n$(ls)\nEOF").map(([words]) => words), ['cat'])
    assert.deepEqual(read('cat <<"EOF"\n$(ls)\nEOF').map(([words]) => words), ['cat'])
    assert.deepEqual(read('cat <<\\EOF\n$(ls)\nEOF').map(([words]) => words), ['cat'])
    assert.deepEqual(read('cat <<EOF\n\\$(ls)\nEOF').map(([words]) => words), ['cat'])
  })

  it('are not taken from a comment, an escaped sign or a here-string, and a line continued by a backslash is joined', () => {
    assert.deepEqual(read('echo a # <<E\nls'), [['echo a', null], ['ls', null]])
    assert.deepEqual(read('echo a \\<\\<E\nls\nE'), [['echo a <<E', null], ['ls', null], ['E', null]])
    assert.deepEqual(read('cat <<< "x"\nls'), [['cat', null], ['ls', null]])
    assert.deepEqual(read('cat <<\\\nEOF\nx\nEOF'), [['cat', ['x']]])
    assert.deepEqual(read('cat <\\\n<EOF\nx\nEOF'), [['cat', ['x']]])
  })
})
