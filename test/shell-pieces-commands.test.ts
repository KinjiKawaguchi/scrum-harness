import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { simpleCommands } from '../src/hooks/shell-words.ts'
import { paths } from '../src/store.ts'

const p = paths(join(mkdtempSync(join(tmpdir(), 'scrum-pieces-')), 'scrum'))
const guarded = (command: string): string | null => selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p)

/** Commands the guard refuses alone: a write by code, code on the input, the runtime command, a write by a program, a signing call. */
const COMMANDS: readonly string[] = [
  `python3 -c "open('/h/talk/applied-settings.json', 'w')"`,
  `python3 - <<'EOF'\nopen('/h/talk/applied-settings.json', 'w')\nEOF`,
  '\u0073crum runtime',
  `tee ${p.shellPatterns} < /etc/hostname`,
  'agency decide x',
]

/** Pieces of shell that end where the shell ends them. `B` stands for a backslash and `Q` for a backtick, so that a table of text does not need to be escaped twice. */
const PIECES: readonly string[] = [
  "echo $'aB'b'",
  "echo $'aBB'; echo $'c'",
  'echo ${x:-a #b}',
  'echo ${x:-a "#" b}',
  'echo $((1<<2))',
  '((1<<2))',
  'for ((i=1;i<1<<1;i++)); do :; done',
  'echo $[1<<2]',
  'echo "$( (echo a) )"',
  'echo ${x:-$( (echo a) )}',
  'echo Q echo BQ Q',
  'echo Q echo BQ id BQ Q',
  'echo Q echo BBQ',
  "echo Q echo 'BQ' Q",
  'echo "Q echo BQxBQ Q"',
  'echo $$' + '{x}',
  'echo $(( (1<<2) ))',
  'echo ${x:-"a"} ${y:-b}',
]

const restored = (text: string): string => text.replaceAll('B', '\\').replaceAll('Q', '`')

describe('what follows a piece of shell that has its own syntax', () => {
  it('is judged like the command alone', () => {
    for (const command of COMMANDS) {
      assert.notEqual(guarded(command), null, command)
      for (const piece of PIECES) {
        assert.notEqual(guarded(`${restored(piece)}; ${command}`), null, `${piece} then ${command}`)
        assert.notEqual(guarded(`${restored(piece)}\n${command}`), null, `${piece} then a line with ${command}`)
      }
    }
  })

  it('does not refuse the same pieces followed by ordinary work', () => {
    for (const piece of PIECES) {
      assert.equal(guarded(`${restored(piece)}; ls`), null, piece)
      assert.equal(guarded(`${restored(piece)}\nls -l`), null, piece)
    }
  })

  it('is judged when it is inside the piece, as a substitution', () => {
    for (const command of COMMANDS) {
      for (const inside of ['echo "$( (echo a); X )"', 'echo ${x:-$( (echo a); X )}', 'echo ${x:-<(X)}', 'echo ${x:-=(X)}', 'a[ <(X) ]', '((echo a); X)', '((echo a) ; (X))', '(( echo a ); X )', 'echo ${x:-$(X)}', 'echo $(( 1 + $(X) ))', 'echo $[ 1 + $(X) ]', 'echo Q X Q', 'echo Q echo BQ X BQ Q', 'echo "$(X)"']) {
        assert.notEqual(guarded(restored(inside).replace('X', command)), null, `${inside} with ${command}`)
      }
    }
  })

  it('reads the commands of a line the way the shell splits it', () => {
    const words = (source: string): readonly string[] => simpleCommands(source).map((command) => command.words.join(' '))
    assert.deepEqual(words(`echo $'a\\'b'; ls`), ["echo $a\\'b", 'ls'])
    assert.deepEqual(words('echo ${x:-a #b}; ls'), ['echo ${x:-a #b}', 'ls'])
    assert.equal(words('echo $((1<<2)); ls').at(-1), 'ls')
    assert.equal(words('((1<<2)); ls').at(-1), 'ls')
    assert.equal(words('((echo a); ls)').includes('ls'), true)
    assert.equal(words('((echo a); (ls))').includes('ls'), true)
  })
})

describe('a line the reader cannot read to its end', () => {
  const LONG = `((1<<2${'+1'.repeat(1100)}))`
  const CASES: readonly string[] = [
    'echo "$(case a in a) echo b;; esac)"',
    'echo "$(case a in (a) echo b;; esac)"',
    'x=$(case a in a) echo b;; esac)',
    'echo "$(case a\nin a) echo b;; esac)"',
    'echo "$(case a\n\n# a comment\nin a) echo b;; esac)"',
    'echo "$(case a\nin esac)"',
    'echo "$(case a in (esac) :;; a) :;; esac)"',
    'echo "$(case a in "esac") :;; esac)"',
    'echo "$(case a in a(b|c)) :;; esac)"',
    'echo "$(case a in a) echo b;; esac; case b in b) :;; esac)"',
    'echo "$(case a { a) echo b;; }; :)"',
    'echo "$(case a\n{ a) echo b;; }; :)"',
    'echo "$(case a {a) echo b;; }; :)"',
    `echo "$(case a${'\n'.repeat(2500)}in a) echo b;; esac)"`,
    `echo "$(case a${'\n# c'.repeat(2500)}\nin a) echo b;; esac)"`,
    'echo "$(repeat 1 case a in a) :;; esac)"',
    'echo "$(if [[ a == a ]] case a in a) :;; esac)"',
    'echo "$(case <(echo a) in a) :;; esac)"',
    'echo ${x:-$(case a in a) :;; esac)}',
  ]
  const SHAPES: readonly string[] = [...CASES, 'a[1<<1]=1', 'a[#]=1', 'if true; then a[1<<1]=1; fi', 'for i in 1; do a[1<<1]=1; done', '{ a[1<<1]=1; }', '! a[1<<1]=1', 'b=1 a[1<<1]=1', LONG, `echo $${LONG}`]

  it('is refused as unreadable, whatever follows, so that nothing after it is taken for read', () => {
    for (const shape of SHAPES) {
      for (const after of ['ls', 'ls -l\nls']) assert.equal(isUnreadable(`${shape}; ${after}`), true, `${shape.slice(0, 40)} then ${after}`)
      assert.equal(isUnreadable(shape), true, shape.slice(0, 40))
    }
  })

  it('is not taken for a line it cannot read when the index and the arithmetic are plain, or a case is not in a substitution', () => {
    for (const plain of ['case a in a) ls;; esac', 'case a in a) ls;; esac; ls', 'echo "$(ls)"; case a in a) ls;; esac', 'echo "$(echo "case" a in)"; ls', 'case a\nin a) x=$(ls);; esac', 'a[1]=1; ls', 'a[i+1]=1; ls', 'echo $((1+2)); ls', '((i=1<2)); ls', 'x=1 ls', 'echo a[1<<1]; ls']) assert.equal(isUnreadable(plain), false, plain)
  })
})

describe('a # where the shells do not agree that it starts a comment', () => {
  const UNCLEAR: readonly string[] = [
    'ls *(#qN)',
    '[[ a == (#i)A ]]',
    '[[ a == (a|#b) ]]',
    '[[ a == ( a # b ) ]]',
    'case a in (#i)a) :;; esac',
    'ls *( #qN)',
    'ls *(a| #b)',
    'echo a 2>&1#b',
    'cat <(echo a)#b',
    'echo a >(cat)#b',
    'cat <(echo a)\\\n#b',
    'a=(1)#b',
    'echo (a)#b',
    'echo (a|b)##',
    'echo =(echo a)#b',
    'case a in (a)#) :;; esac',
    '[ a = (a)# ]',
    '[[ a == ( ]] # b ) ]]',
    'echo *(\\\n#qN)',
    'echo *( \\\n #qN)',
    'echo a\r#b',
    'echo (#b)',
    'echo a|#b',
  ]

  it('is refused as unreadable, whatever follows, so that nothing after it is taken for read', () => {
    for (const shape of UNCLEAR) {
      for (const after of ['ls', 'ls -l\nls']) assert.equal(isUnreadable(`${shape}; ${after}`), true, `${shape} then ${after}`)
      assert.equal(isUnreadable(shape), true, shape)
    }
  })

  it('is judged as a command, and not refused as unreadable, in every place where it is a comment for all of them', () => {
    for (const command of COMMANDS) {
      for (const comment of ['# a comment\nX', 'ls # a comment\nX', 'ls; # a comment\nX', 'ls & # a comment\nX', '(\n# a comment\nX\n)', '[[ a == a ]] # a comment\nX', '( [[ a == a ]] # a comment\nX\n)', '{ ls; } # a comment\nX', 'echo a) # a comment\nX']) {
        assert.notEqual(guarded(comment.replace('X', command)), null, `${comment.replace('\n', ' | ')} with ${command}`)
      }
    }
    for (const plain of ['# a comment\nls', 'ls # a comment\nls', 'ls; # a comment\nls', '[[ a == a ]] # a comment\nls', 'echo a#b; ls', 'echo "#"; ls', "echo '#'; ls", 'echo \\#; ls', 'echo $#; ls', 'echo ${#x}; ls']) {
      assert.equal(isUnreadable(plain), false, plain)
    }
  })

  it('takes no time, however many lines of comments there are', () => {
    const started = Date.now()
    assert.equal(isUnreadable(`${'# a comment\n'.repeat(60_000)}ls`), false)
    assert.equal(isUnreadable(`[[ a == a ]]\n${'# a comment\n'.repeat(60_000)}ls`), false)
    assert.ok(Date.now() - started < 5_000)
  })
})

describe('a case that is not in a substitution', () => {
  it('is read to its end, and what is in it and after it is judged', () => {
    for (const command of COMMANDS) {
      assert.notEqual(guarded(`case a in a)\n${command}\n;; esac`), null, command)
      assert.notEqual(guarded(`case a in a) :;; esac; ${command}`), null, command)
    }
  })
})

describe('a here-document whose delimiter is not quoted', () => {
  const body = `open('/h/talk/applied-settings.json', 'w')`

  it('goes on past a line that ends in a backslash, which the shell joins to the next line before it compares it with the delimiter', () => {
    assert.notEqual(guarded(`python3 - <<A\nx = 1 \\\nA\n${body}\nA`), null)
    assert.notEqual(guarded(`python3 - <<A\nx = 1 \\\\\\\nA\n${body}\nA`), null)
    assert.notEqual(guarded(`python3 - <<-A\nx = 1 \\\n\tA\n${body}\nA`), null)
  })

  it('ends at its delimiter when the backslashes before the line break come in pairs, and what follows is judged', () => {
    for (const command of COMMANDS) {
      assert.notEqual(guarded(`cat <<A\nx = 1 \\\\\nA\n${command}`), null, command)
      assert.notEqual(guarded(`cat <<A\nx = 1\nA\n${command}`), null, command)
    }
    assert.equal(guarded('cat <<A\nx = 1 \\\\\nA\nls'), null)
  })

  it('does not join the lines of one whose delimiter is quoted', () => {
    for (const command of COMMANDS) {
      assert.notEqual(guarded(`cat <<'A'\nx = 1 \\\nA\n${command}`), null, command)
      assert.notEqual(guarded(`cat <<\\A\nx = 1 \\\nA\n${command}`), null, command)
    }
  })

  it('is refused when the code is on its input and is a write, and let through when it only reads', () => {
    assert.equal(guarded(`python3 - <<A\nprint(open('/h/talk/applied-settings.json').read()) \\\nA\nA`), null)
  })
})
