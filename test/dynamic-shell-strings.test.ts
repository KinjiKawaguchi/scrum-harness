import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { isUnreadable } from '../src/hooks/command-reach.ts'

/** A shell or an eval handed a string in which a command is named by an expansion: what it runs is not in the text. */
const DYNAMIC: readonly string[] = [
  'bash -c "$X"', 'sh -c "$X"', 'zsh -c "$X"', 'dash -c "${X}"', 'sh -c "$(printf %s hi)"', 'bash -c "`echo hi`"', 'bash -c "$X; ls"', 'bash -c "ls; $X"', "bash -c 'ls && $X'",
  'sh -c "$X --flag"', 'bash -lc "$X"', 'sudo sh -c "$X"', 'env A=1 bash -c "$X"', 'timeout 5 sh -c "$(cat script)"', 'sh -c "FOO=1 $X"',
  'eval "$X"', 'eval $X', 'eval "$(ssh-agent -s)"', 'eval "$(direnv export json)"', 'eval `echo hi`', 'eval "$X $Y"', 'eval ls "; $X"', 'nohup eval "$X"',
  'sh -c "sh -c \\"$X\\""', "bash -c 'eval \"$X\"'", 'sh -c "$HOME/bin/tool"',
]

/** The same shells and evals handed a string whose commands are written out: the guards read it, and what an expansion only supplies as an argument is not a command. */
const WRITTEN_OUT: readonly string[] = [
  "bash -c 'echo $HOME'", 'sh -c "ls $HOME"', "bash -c 'cd $dir && make'", 'bash -c "echo $X"', "sh -c 'export A=$(date); echo $A'", "sh -c 'FOO=$(ls) ls'", 'sh -c "ls -l"', 'bash -c "x=$(date); echo $x"',
  'eval echo hi', 'eval "echo $X"', 'eval "export A=1"', 'sh -c "grep $PATTERN file"', 'bash script.sh "$X"', 'echo "$X" | wc -c', 'ls "$X"', 'cd "$X" && ls',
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
