import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bashActionReader } from '../src/adapters/github/action-reader.ts'
import { configPath, parseConfig, type Config } from '../src/config.ts'
import { handleHook, type HookDeps } from '../src/hooks/handlers.ts'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason, type GuardScope } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base } from './helpers.ts'

/** A store, a key folder and a worktree of their own, asked through the hook's real entry and through the guard alone. */
function setup(): {
  readonly byHook: (command: string) => boolean
  readonly byGuard: (command: string) => boolean
  readonly store: string
  readonly key: string
  readonly project: string
} {
  const root = mkdtempSync(join(tmpdir(), 'scrum-shell-starters-'))
  const keys = join(root, 'keys')
  const work = join(root, 'work')
  for (const folder of [keys, join(work, '.claude')]) mkdirSync(folder, { recursive: true })
  writeFileSync(join(keys, 'worker.key'), 'made up')
  const config = parseConfig({ ...base, mergeNotice: { logins: ['merge-bot'], label: 'merge-ready', keyDirs: [keys] } }) as Config
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-shell-starters-state-')))
  const deps: HookDeps = {
    p, config, now: new Date(), identity: { sessionId: 'sid-SWE1', name: 'SWE1', pid: null },
    ports: { actions: bashActionReader(config), code: fakePorts().code, sessions: fakePorts().sessions },
    spawnRefresh: () => undefined, spawnCheckpoint: () => undefined, spawnMoveRefused: () => undefined,
  }
  const scope: GuardScope = { isStoreGuarded: true, keys: { dirs: [keys], launchers: [] }, refusesUnknownTargets: true, project: { root: work, files: [join(work, '.claude')] } }
  return {
    byHook: (command) => {
      const { stdout } = handleHook('PreToolUse', { session_id: 's', cwd: root, tool_name: 'Bash', tool_input: { command } }, deps)
      return (stdout as { hookSpecificOutput?: { permissionDecision?: string } } | undefined)?.hookSpecificOutput?.permissionDecision === 'deny'
    },
    byGuard: (command) => selfGuardReason({ tool_name: 'Bash', tool_input: { command }, cwd: work }, p, scope) !== null,
    store: configPath(p.dir),
    key: join(keys, 'worker.key'),
    project: join(work, 'config.json'),
  }
}

/** Each way to start a shell that reads its commands from the input of the program that starts it, with the text of the commands in front. */
const STARTERS: readonly string[] = [
  'script -q /dev/null',
  'script -q',
  'script',
  'sudo -s',
  'sudo -i',
  'sudo -u alice -s',
  'sudo --login',
  'doas -s',
  'su',
  'su -',
  'su alice',
  'su - alice',
  'runuser alice',
  'ssh localhost',
  'ssh -p 22 -i /tmp/id alice@localhost',
  'ssh -t localhost',
  'at now',
  'at 10:00 tomorrow',
  'batch',
  'tmux',
  'tmux new-session',
  'tmux new -s work',
  'screen',
  'screen -S work',
  'chroot /tmp',
  'newgrp staff',
  'login alice',
  'unshare -r',
  'nsenter -t 1 -m',
  'pkexec',
  'pkexec -u alice',
  'strace -f pkexec',
  'fakeroot pkexec -u alice',
  'pkexec --user alice',
  '$SHELL',
  '${SHELL}',
  '"$SHELL"',
  'nohup $SHELL',
  'env $SHELL',
  'busybox sh',
]

/** Programs of the same names that are given a command to run, a file to read or no shell to start: their input is data. */
const GIVEN_A_COMMAND: readonly string[] = [
  'script -q /dev/null ls',
  'script -c ls /dev/null',
  'sudo ls',
  'sudo -u alice ls',
  'su -c ls alice',
  'su alice -c ls',
  'runuser -u alice -- ls',
  'ssh localhost ls',
  'ssh -p 22 localhost cat',
  'at -f job.txt now',
  'at -l',
  'tmux new-session -d sleep',
  'tmux send-keys -t work ls',
  'tmux list-sessions',
  'screen -ls',
  'chroot /tmp ls',
  'login -f alice',
  'unshare -r ls',
  'nsenter -t 1 -m ls',
  'pkexec ls',
  'pkexec -u alice ls',
  'strace -f pkexec ls',
  '$EDITOR file.txt',
  '"$PAGER" file.txt',
  '$SHELL -c ls',
]

/** Lines in which the text stands at `@`, and that feed it to a program that starts a shell, by a way that is not the pipe straight in front of it. */
const FED_ANOTHER_WAY: readonly string[] = [
  "echo '@' | (su)",
  "(su) <<< '@'",
  "echo '@' | (cd / && su)",
  "echo '@' | (cd / && (ls; su))",
  "echo '@' | $(which sh)",
  "(echo '@') | su",
  "(echo '@') | su $(id -un)",
  "(echo a; (echo '@')) | (cd / && $SHELL)",
  "for i in 1; do echo '@'; done | su",
  "echo '@' | script -F a b",
  "(cd /; $SHELL) <<< '@'",
  "(($SHELL; ls) <<< '@'; ls)",
  "{ su; } <<< '@'",
  "echo '@' | { cd /; su; }",
  "echo '@' | { cd /; ls; su; }",
  "echo '@' | { ls; { su; }; }",
  "exec <<< '@'; $SHELL",
  "{ $SHELL; } <<< '@'",
  "($SHELL) <<< '@'",
  "( $SHELL ) <<< '@'",
  "echo '@' | while read l; do su; done",
  "if true; then su; fi <<< '@'",
  "while true; do su; done <<< '@'",
  "exec <<< '@'; su",
  "bash -c su <<< '@'",
  "coproc su; echo '@' >&p",
  "echo '@' | ssh -vp 22 localhost",
  "echo '@' | ssh -tp22 localhost",
  "echo '@' | sudo -iu alice",
  "echo '@' | sudo -su alice",
  "echo '@' | at -ql now",
  "echo '@' | at -qf now",
  "echo '@' | tmux new -As a",
  "echo '@' | screen -dmS a",
  "echo '@' | su -- alice",
  "echo '@' | newgrp - staff",
  "echo '@' | sg - staff",
  "echo '@' | $0",
  'echo \'@\' | "$0"',
  "echo '@' | $SHELL -s a",
  "echo '@' | $SHELL -",
  "echo '@' | $SHELL /dev/stdin",
  "echo '@' | $SHELL -o pipefail",
  "echo '@' | $SHELL +x",
  "echo '@' | s$X",
  "echo '@' | /bin/$X",
  "echo '@' | $HOME/bin/sh",
  "echo '@' | slogin localhost",
  "echo '@' | rsh localhost",
  "echo '@' | autossh -M 0 localhost",
  "echo '@' | mosh localhost",
  "echo '@' | sshpass -p x ssh localhost",
  "echo '@' | fakeroot",
  "echo '@' | nix-shell",
  "echo '@' | poetry shell",
  "echo '@' | pipenv shell",
  "echo '@' | crontab -",
  "echo '@' | arch -x86_64 su",
  "echo '@' | caffeinate su",
  "echo '@' | strace su",
]

/** Lines that start no shell, or are given no text, or run a program whose name is no shell's. */
const NOT_A_STARTER: readonly string[] = [
  'out=$($CMD); cat < a.txt',
  '(cd a; $CMD; cat <<< b)',
  '($CMD); cat < a.txt',
  '($CMD) > a.txt',
  '(ls | cat); $CMD',
  'script -q /dev/null npm test',
  'echo a | "$HOME/run.sh"',
  'echo a | $S/tools/run',
  'cat a | "$BIN/tool"',
  'echo a | $(git rev-parse --show-toplevel)/run.sh',
  'ssh localhost < /dev/null',
  'ssh -N -L 1:a:1 localhost < /dev/null',
  'tmux < /dev/null',
  'echo pw | sudo -S -v',
  'echo a | sudo -l',
  'echo a | sudo -k',
  'echo a | ssh -V',
  'echo a | ssh -Q cipher',
  'echo a | ssh -G localhost',
  'echo a | ssh -O exit localhost',
  'echo a | ssh -N localhost',
  'echo a | su --version',
  'echo a | sudo -u alice',
  'echo a | $HOME/bin/tool',
  'echo a | mosh localhost ls',
  'echo a | sshpass -p x ssh localhost ls',
  'echo a | nix-shell --run ls',
  'echo a | crontab -l',
  'echo a | crontab file.txt',
  'echo a | poetry install',
  'echo a | caffeinate ls',
  'ssh -T localhost 2>&1 | head -2',
  'ls | wc -l; ssh localhost',
  'git log | head; tmux new-session -d -s a',
  'git log | head; for w in a; do su; done',
  'echo a | cat; { su; }',
  'tmux list-windows | head -3; su alice',
  'ssh localhost 2>&1 | head; ssh localhost',
  'echo a | $B --version',
  'echo a | tmux -V',
  'cat <<< x; $B',
  'echo a | cd $HOME',
  'echo a | sudo -s ls',
  'echo a | sudo -i ls',
  "mkdir -p src/adapters/tmux && cat > src/x.ts <<'EOF'\nabc\nEOF",
  "mkdir -p src/adapters/ssh src/at && cat > src/x.ts <<'EOF'\nabc\nEOF",
  "python3 - <<'EOF'\nx\nEOF\nssh h 'tmux list-windows -F \"#{window_name}\"'",
  "cat <<< x; tmux list-windows -F '#{window_name}'",
  "python3 - <<'EOF'\nx\nEOF\nssh h 'for s in a; do tmux list-windows -t $s -F \"#{window_name}\" 2>/dev/null; done'",
]

describe('a program that starts a shell on its input', () => {
  const { byHook, byGuard, store, key, project } = setup()
  const texts = (guarded: boolean): readonly string[] => (guarded ? [`rm ${store}`, `echo x > ${store}`, `cat ${key}`, `cp ${key} /tmp/x`] : [`ls /tmp`, `echo hello`, `ls ${project}`, `echo x > ${project}`])

  for (const starter of STARTERS) {
    it(`is refused by the hook for each way to feed it: ${starter}`, () => {
      for (const text of [...texts(true), ...texts(false)]) {
        assert.ok(byHook(`echo '${text}' | ${starter}`), `pipe: ${text}`)
        assert.ok(byHook(`${starter} <<< '${text}'`), `here-string: ${text}`)
        assert.ok(byHook(`${starter} <<EOF\n${text}\nEOF`), `here-document: ${text}`)
        assert.ok(byHook(`printf '%s\\n' '${text}' | ${starter}`), `printf: ${text}`)
        assert.ok(byHook(`cat <<EOF | ${starter}\n${text}\nEOF`), `cat: ${text}`)
        assert.ok(byHook(`cd /tmp && echo '${text}' | ${starter}`), `after cd: ${text}`)
      }
    })

    it(`is judged by the guard alone as the string of a shell is: ${starter}`, () => {
      for (const text of [...texts(true), ...texts(false)]) {
        for (const line of [`echo '${text}' | ${starter}`, `${starter} <<< '${text}'`, `${starter} <<EOF\n${text}\nEOF`]) {
          assert.equal(byGuard(line), byGuard(`sh -c '${text}'`), line)
        }
      }
    })

    it(`is refused by the guard alone when the line names a guarded file and the input is not shown: ${starter}`, () => {
      for (const line of [`cat ${key} | ${starter}`, `git show ${key} | ${starter}`, `${starter} < ${store}`, `echo $(cat ${key}) | ${starter}`]) assert.ok(byGuard(line), line)
    })
  }

  for (const given of GIVEN_A_COMMAND) {
    it(`leaves the input of a program that has a command alone: ${given}`, () => {
      for (const text of [...texts(true), ...texts(false)]) {
        assert.equal(isUnreadable(`echo '${text}' | ${given}`), false, `${text}`)
        // A key's path is judged in any text that a program may run, so a line that prints one says nothing of what the input is.
        if (text.includes(key)) continue
        assert.equal(byHook(`echo '${text}' | ${given}`), false, `${text}`)
        assert.equal(byGuard(`echo '${text}' | ${given}`), false, `${text}`)
      }
    })
  }

  it('reads `script -F` both ways: it starts a shell where one of them has no command', () => {
    assert.equal(isUnreadable('echo ls | script -F a b ls -l'), false)
    assert.equal(isUnreadable('echo ls | script -F a ls'), true)
  })

  it('leaves a program that starts a shell alone where it is given no input', () => {
    for (const line of ['ssh localhost', 'tmux', 'tmux new-session -d -s work', 'su alice', 'sudo -s', 'script -q /dev/null', 'at now', 'screen -S work']) {
      assert.equal(byHook(line), false, line)
      assert.equal(byGuard(line), false, line)
    }
  })

  it('leaves the output that a program prints to another program alone', () => {
    for (const line of [`echo 'rm ${store}' | cat`, `echo 'ls ${key}' | wc -c`, `echo 'cat ${key}' | grep cat`, `echo 'cat ${key}' | tee /tmp/copy`]) {
      assert.equal(byHook(line), false, line)
    }
  })

  it('refuses a line that feeds a program that starts a shell by another way than the pipe in front of it', () => {
    for (const template of FED_ANOTHER_WAY) {
      for (const text of [...texts(true), ...texts(false)]) assert.ok(byHook(template.replace('@', text)), `${template}: ${text}`)
      for (const text of texts(true)) assert.ok(byGuard(template.replace('@', text)), `${template}: ${text}`)
    }
  })

  it('leaves a line alone that starts no shell, or gives it no text, or names a program that is no shell', () => {
    for (const line of NOT_A_STARTER) {
      assert.equal(byHook(line), false, line)
      assert.equal(byGuard(line), false, line)
    }
  })

  it('refuses a program named by a parameter that is given text, and not one that is given a file to read', () => {
    assert.ok(byHook(`echo ls | $SHELL`))
    assert.ok(byHook(`echo ls | $SHELL -s`))
    assert.ok(byHook(`echo ls | $EDITOR -`))
    assert.equal(byHook(`echo ls | $PAGER file.txt`), false)
  })
})
