import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { allCommands, isUnreadable, SHELLS } from '../src/hooks/command-reach.ts'

const goesThrough = (lines: readonly string[]): void => {
  for (const line of lines) assert.equal(isUnreadable(line), false, line)
}

const isRefused = (lines: readonly string[]): void => {
  for (const line of lines) assert.equal(isUnreadable(line), true, line)
}

describe('the path of a shell that a line only mentions', () => {
  it('goes through at the end of a quoted text of several words', () => {
    for (const shell of SHELLS) {
      goesThrough([
        `frobnicate 'see /bin/${shell}'`,
        `gh pr comment 1 --body 'run it with /usr/bin/${shell}'`,
        `gh issue comment 1 --body 'the tests use ~/bin/${shell}'`,
        `frobnicate 'moved to ./bin/${shell}'`,
        `frobnicate '/bin/ls /bin/${shell}'`,
        `ssh host 'ls /bin/${shell}'`,
      ])
    }
  })

  it('goes through as an argument of a command that runs none of its words, in a text handed to a shell too', () => {
    for (const shell of SHELLS) {
      goesThrough([
        `ssh host 'readlink -f /bin/${shell}'`,
        `ssh host 'which ${shell}; file /usr/bin/${shell}'`,
        `ssh host 'test -x /bin/${shell} && echo y'`,
        `bash -c 'stat /bin/${shell}'`,
        `ssh host 'command -v /bin/${shell}'`,
      ])
    }
  })

  it('goes through as an argument of a command that `ssh` is given in words of the line', () => {
    for (const shell of SHELLS) {
      goesThrough([
        `ssh host ls /bin/${shell}`,
        `ssh host cat /bin/${shell}`,
        `ssh -p 22 -o BatchMode=yes -v alice@host readlink -f /bin/${shell}`,
        `ssh -tt -i key host stat /usr/bin/${shell}`,
        `ssh -p22 -oBatchMode=yes host ls /bin/${shell}`,
      ])
    }
  })

  it('leaves a text that ends with the path of another program read as before', () => {
    const read = allCommands(`frobnicate 'see /usr/bin/tee' out`)
    assert.ok(read.some(({ words }) => words[0] === 'see /usr/bin/tee'))
  })

  it('is refused where the words of the line, not quoted, run a shell that reads its input', () => {
    for (const shell of SHELLS) {
      isRefused([
        `docker exec -i box /bin/${shell}`,
        `kubectl exec -it pod -- /bin/${shell}`,
        `find . -exec /bin/${shell} \\;`,
        `watch /bin/${shell}`,
      ])
    }
  })

  it('is refused where a text is handed to what is known to run it as a command line', () => {
    for (const shell of SHELLS) {
      isRefused([
        `sh -c '/bin/${shell}'`,
        `bash -c 'exec /bin/${shell}'`,
        `bash -c 'docker exec -i box /bin/${shell}'`,
        `eval '/bin/${shell}'`,
        `su alice -c '/bin/${shell}'`,
        `watch '/bin/${shell}'`,
        `watch 'ls /tmp; /bin/${shell}'`,
        `ssh host 'docker exec -i box /bin/${shell}'`,
        `ssh host 'watch /bin/${shell}'`,
        `ssh host "sh -c /bin/${shell}"`,
      ])
    }
  })

  it('is refused where a shell is run that reads what the line does not show', () => {
    for (const shell of SHELLS) {
      isRefused([
        `frobnicate /bin/${shell}`,
        `frobnicate '/bin/${shell}'`,
        `frobnicate '/opt/my tools/${shell}'`,
        `frobnicate 'exec /bin/${shell}'`,
        `frobnicate 'env A=1 /bin/${shell}'`,
        `frobnicate 'cd /tmp && /bin/${shell}'`,
        `frobnicate 'echo /tmp; /bin/${shell}'`,
        `ssh host /bin/${shell}`,
        `ssh host '/bin/${shell}'`,
        `ssh host 'exec /bin/${shell}'`,
        `ssh host ls \\; /bin/${shell}`,
        `ssh host 'cat x | /bin/${shell}'`,
        `ssh host env /bin/${shell}`,
        // An option of `ssh` that the reader does not know may take the next word, so what is the host is not told.
        `ssh -vl alice ls /bin/${shell}`,
        // What `ssh` takes as its own behind the host is not part of the command.
        `ssh host -- /bin/${shell}`,
        `ssh host -t /bin/${shell}`,
        `ssh host -i/keys/ls /bin/${shell}`,
        // Only `ssh` hands a line to another machine: another program may run any of its words.
        `frobnicate host /bin/${shell}`,
        // A command that runs a shell of its own when no program follows.
        `frobnicate 'chroot /bin/${shell}'`,
        // A variable in front of the host may be more words than one, and a command of the other machine that a variable names may run its words.
        `ssh $TARGET ls /bin/${shell}`,
        `ssh -p $PORT host ls /bin/${shell}`,
        `ssh host $RUN /bin/${shell}`,
        // Braces and patterns in front of the host may be more words too, and the command then starts at another one.
        `ssh {host,flock} ls /bin/${shell}`,
        `ssh [hf]* ls /bin/${shell}`,
        `ssh [h]f ls /bin/${shell}`,
        `ssh h? ls /bin/${shell}`,
        `ssh h* ls /bin/${shell}`,
        `ssh ^b ls /bin/${shell}`,
        `ssh h# ls /bin/${shell}`,
        `ssh -p 22 {host,flock} ls /bin/${shell}`,
        // Behind it they may put a sign of the shell in the command.
        `ssh host ls * /bin/${shell}`,
        `ssh host ls $X /bin/${shell}`,
        // A text the shell fills in before it hands it on may hold a command of its own.
        `ssh host "ls $X /bin/${shell}"`,
        `ssh host "cat $(f) /bin/${shell}"`,
        `su alice -c "ls $X /bin/${shell}"`,
        `env A=1 ssh host "ls $X /bin/${shell}"`,
        // The name of the command that reads is given another meaning.
        `bash -c 'alias stat=env; stat /bin/${shell}'`,
        `ssh host 'alias stat=env; stat /bin/${shell}'`,
        // In a text, too, what stands in front of a command is taken off.
        `frobnicate '$RUN /bin/${shell}'`,
        `frobnicate 'timeout 5s /bin/${shell}'`,
        `frobnicate 'noglob /bin/${shell}'`,
        `frobnicate 'nohup /usr/bin/env /bin/${shell}'`,
        `frobnicate 'if true; then /bin/${shell}'`,
      ])
    }
  })
})
