import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { isUnreadable } from '../src/hooks/command-reach.ts'

/** A shell or an eval handed a string in which a command is named by an expansion: what it runs is not in the text. */
const DYNAMIC: readonly string[] = [
  'bash -c "$X"', 'sh -c "$X"', 'zsh -c "$X"', 'dash -c "${X}"', 'sh -c "$(printf %s hi)"', 'bash -c "`echo hi`"', 'bash -c "$X; ls"', 'bash -c "ls; $X"', "bash -c 'ls && $X'",
  'sh -c "$X --flag"', 'bash -lc "$X"', 'sudo sh -c "$X"', 'env A=1 bash -c "$X"', 'timeout 5 sh -c "$(cat script)"', 'sh -c "FOO=1 $X"',
  'eval "$X"', 'eval $X', 'eval "$(ssh-agent -s)"', 'eval "$(direnv export json)"', 'eval `echo hi`', 'eval "$X $Y"', 'eval ls "; $X"', 'nohup eval "$X"',
  'sh -c "sh -c \\"$X\\""', "bash -c 'eval \"$X\"'", 'sh -c "$HOME/bin/tool"',
  // A string the shell fills in before it hands it on holds what the value or the output adds.
  'sh -c "ls $HOME"', 'bash -c "echo $X"', 'bash -c "x=$(date); echo $x"', 'eval "echo $X"', 'sh -c "grep $PATTERN file"',
]

/** The same shells and evals handed a string whose commands are written out, with no expansion that the shell they stand in makes: the guards read it. */
const WRITTEN_OUT: readonly string[] = [
  "bash -c 'echo $HOME'", "bash -c 'cd $dir && make'", "sh -c 'export A=$(date); echo $A'", "sh -c 'FOO=$(ls) ls'", 'sh -c "ls -l"',
  'eval echo hi', 'eval "export A=1"', 'bash script.sh "$X"', 'echo "$X" | wc -c', 'ls "$X"', 'cd "$X" && ls',
]

describe('a shell or an eval handed a string that an expansion decides', () => {
  for (const row of DYNAMIC) {
    it(`is unreadable: ${row}`, () => {
      assert.equal(isUnreadable(row), true)
    })
  }

  for (const row of WRITTEN_OUT) {
    it(`is read when its commands are written out: ${row}`, () => {
      assert.equal(isUnreadable(row), false)
    })
  }
})

/** What the shell they stand in fills a string with, and where in the string it stands: combined, each is a string that holds a command the text does not show. */
const FILLERS = ['$X', '${X}', '$(echo hi)', '`echo hi`', '${X:-; ls}']
/** Where the filling stands as an argument, and where it stands as a command (which an expansion that names a command makes unreadable anywhere). */
const ARGUMENT_PLACES: readonly ((filler: string) => string)[] = [(filler) => `true ${filler}`, (filler) => `echo x ${filler} y`]
const PLACES: readonly ((filler: string) => string)[] = [...ARGUMENT_PLACES, (filler) => `${filler} ; ls`]
const HANDS: readonly ((string: string, quote: string) => string)[] = [
  (string, quote) => `bash -c ${quote}${string}${quote}`,
  (string, quote) => `sh -lc ${quote}${string}${quote}`,
  (string, quote) => `zsh -c ${quote}${string}${quote}`,
  (string, quote) => `eval ${quote}${string}${quote}`,
  (string, quote) => `sudo env A=1 bash -c ${quote}${string}${quote}`,
]

describe('a string that the shell fills in before it hands it to a shell or an eval', () => {
  it('is unreadable between double quotes, wherever the filling stands in the string', () => {
    for (const hand of HANDS) for (const place of PLACES) for (const filler of FILLERS) {
      const line = hand(place(filler), '"')
      assert.equal(isUnreadable(line), true, line)
    }
  })

  it('is read between single quotes, which the shell it is handed to fills in itself', () => {
    for (const hand of HANDS) for (const place of ARGUMENT_PLACES) for (const filler of FILLERS) {
      const line = hand(place(filler), "'")
      assert.equal(isUnreadable(line), false, line)
    }
  })
})
