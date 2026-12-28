import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bashActionReader } from '../src/adapters/github/action-reader.ts'
import { parseRuntime } from '../src/agency-runtime/config.ts'
import type { WorkPorts } from '../src/agency-runtime/work-ops.ts'
import { writeShellPatterns } from '../src/cli-commands.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { handleHook, type HookDeps } from '../src/hooks/handlers.ts'
import { MOST_COMMAND_CHARACTERS } from '../src/hooks/shell-words.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { saveTicketSessions } from '../src/tickets/sessions.ts'
import { paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as baseConfig } from './helpers.ts'
import { ed25519Signer } from './talk-fixture.ts'

const BIN = fileURLToPath(new URL('../bin/scrum', import.meta.url))
const WHOLE = '\nset-status\n0\n0\nLead\nSWE1\n1\n0\n'

/** The file of patterns that the harness writes for a team. */
function patternsOf(config: Config, ports: WorkPorts = {}): string {
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-entry-patterns-')))
  writeShellPatterns(p, config, { ...ports, actions: bashActionReader(config) })
  return readFileSync(p.shellPatterns, 'utf8')
}

/** bin/scrum with a `node` that only records that it was started: what the entry point asks of node for a PreToolUse call, whatever its words look like. */
function entry(patterns: string | null = WHOLE) {
  const home = mkdtempSync(join(tmpdir(), 'scrum-entry-'))
  const state = join(home, '.claude', 'scrum')
  mkdirSync(join(state, 'cache'), { recursive: true })
  if (patterns !== null) writeFileSync(join(state, 'cache', 'shell-patterns'), patterns)
  mkdirSync(join(home, 'bin'))
  const started = join(home, 'started.log')
  writeFileSync(join(home, 'bin', 'node'), `#!/bin/sh\necho started >>${started}\ncat >/dev/null\n`)
  chmodSync(join(home, 'bin', 'node'), 0o755)
  const ask = (raw: string, stateDir: string = state): boolean => {
    rmSync(started, { force: true })
    const env = { PATH: `${join(home, 'bin')}:/usr/bin:/bin`, HOME: home, SCRUM_STATE_DIR: stateDir }
    const done = spawnSync('/bin/sh', [BIN, 'hook', 'PreToolUse'], { input: raw, env, encoding: 'utf8', timeout: 30_000 })
    assert.equal(done.status, 0)
    assert.equal(done.stdout, '')
    return existsSync(started)
  }
  const call = (command: string): string => JSON.stringify({ session_id: 'sid-1', tool_name: 'Bash', tool_input: { command, description: 'x' }, tool_use_id: 't' })
  return { home, state, ask, call, ran: (command: string, stateDir?: string) => ask(call(command), stateDir) }
}

describe('what bin/scrum asks of node for a PreToolUse call', () => {
  it('asks node for the words the patterns name, however the shell is made to write them', () => {
    const { ran } = entry()
    for (const command of ['scrum runtime < in.json', 'scrum r""untime < in.json', "scrum r'u'ntime", 'scrum r\\untime', 'scrum ""runtime', 'a=runt;b=ime; scrum "$a$b"', 'scrum "$(printf runtime)"', 'scrum `printf runtime`', 'scrum ${x}', 'scrum run{time,}', 'scrum runti?e', 'scrum runtim[e]', 's""et-status 1'])
      assert.equal(ran(command), true, command)
  })

  it('asks node for a command that can hide a word whatever the word is, each way on its own', () => {
    const { ran, ask } = entry()
    for (const command of ['echo $HOME', 'x=ls; $x', 'echo `date`', 'echo a\\ b', 'ls *.ts', 'ls ?', 'ls [ab]', 'echo {a,b}', 'echo a""b', "echo a'b'", 'echo ""a', 'echo a"b"c'])
      assert.equal(ran(command), true, command)
    assert.equal(ask('{"session_id":"s","tool_name":"Bash","tool_input":{"command":["not","a","string"]}}'), true, 'a command that is not read')
  })

  it('asks node for a line that can run another, a file, or its input, for each setting of the lines of the guard', () => {
    for (const guard of ['0', '1']) {
      const { ran, ask } = entry(`\nset-status\n0\n0\nLead\nSWE1\n${guard}\n0\n`)
      for (const command of ['bash', 'cat x | sh', 'ls; /bin/zsh -s < x', 'BASH x', 'ls\nsh x', 'source x', '. ./x', 'ls && . x', 'ls\n. x', 'eval ls', 'env sh', 'ls | xargs ls', 'su', 'A=b ls', 'python3 x.py', 'cat <(ls)']) assert.equal(ran(command), true, `${guard} ${command}`)
      for (const command of ['ls -la', 'git push', 'git add .', 'cat x.txt', 'ls ./a ../b', 'ls a.tar', 'pnpm test']) assert.equal(ran(command), false, `${guard} ${command}`)
      for (const input of ['{"command":["ls"]}', '{"command":5}', '{"command":null}', '{"command":{"command":"ls"}}', '{"command":["sh"],"more":{"command":"ls"}}', '{"command":\n["ls"]}']) assert.equal(ask(`{"session_id":"s","tool_name":"Bash","tool_input":${input}}`), true, `${guard} ${input}`)
    }
  })

  it('asks node for a line that writes files it does not name, while the line for the guard is 1', () => {
    for (const command of ['tar -xf a.tar -C /made-up', 'cd ..; tar xf a.tar', 'unzip -o a.zip -d /made-up', 'patch -d /made-up -i a', 'ditto -xk a.zip /made-up', 'pypy -m zipfile -e a /made-up', 'cd ..; git apply a', 'cd ../x; git checkout .', 'git config core.worktree x', 'git stash', 'tar cf a.tar .; ls']) {
      assert.equal(entry('\nset-status\n0\n0\nLead\nSWE1\n1\n0\n').ran(command), true, command)
      assert.equal(entry('\nset-status\n0\n0\nLead\nSWE1\n0\n0\n').ran(command), false, command)
    }
  })

  it('asks node for a line that takes a folder away, while the line for the guard is 1', () => {
    for (const command of ['rm -rf /made-up', 'cd ..; rm -r a', 'mv ../a b', 'chmod -R 755 ..', 'chown a /made-up', 'find .. -delete', 'rsync -a --delete a/ ..', 'trash ..', 'install -d -m 0 ..', 'cd ..; git clean -fdx']) {
      assert.equal(entry('\nset-status\n0\n0\nLead\nSWE1\n1\n0\n').ran(command), true, command)
      assert.equal(entry('\nset-status\n0\n0\nLead\nSWE1\n0\n0\n').ran(command), false, command)
    }
  })

  it('asks node for a path of the harness in any case, while the line for the guard is 1', () => {
    for (const command of ['ls /made-up/.CLAUDE', 'ls /made-up/Scrum/a', 'ls Config.JSON']) {
      assert.equal(entry('\nset-status\n0\n0\nLead\nSWE1\n1\n0\n').ran(command), true, command)
      assert.equal(entry('\nset-status\n0\n0\nLead\nSWE1\n0\n0\n').ran(command), false, command)
    }
  })

  it('has the line for the guard at 1 whenever the guard keeps the team\'s agents from the harness\'s own files', () => {
    const lineOf = (config: Config, ports: WorkPorts = {}): string => patternsOf(config, ports).split('\n')[6] as string
    assert.equal(lineOf(baseConfig), '0')
    assert.equal(lineOf({ ...baseConfig, mergeNotice: { logins: ['merge-bot'], ids: [], label: 'merge-ready', keyDirs: [] } }), '1', 'the merge notices')
    assert.equal(lineOf({ ...baseConfig, runtime: parseRuntime({ talk: { enabled: true, rootKey: ed25519Signer().publicKey, owner: 'owner', org: 'acme', team: 'app' } }) } as Config), '1', 'the messages of the owner')
    assert.equal(lineOf(baseConfig, { writer: { ...fakePorts().writer, canSetStatus: true } as WorkPorts['writer'] }), '1', 'a runtime that moves tickets')
  })

  it('asks node when the words of the call are written as JSON escapes', () => {
    const { ask } = entry()
    assert.equal(ask('{"session_id":"s","tool_name":"Bash","tool_input":{"command":"scrum \\u0072untime"}}'), true)
    assert.equal(ask('{"session_id":"s","tool_name":"Edit","tool_input":{"file_path":"/x/\\u0063onfig.json"}}'), true)
  })

  it('does not ask node for ordinary work, so that a call that has nothing to do with a guard costs nothing', () => {
    const { ran, ask, call } = entry()
    for (const command of ['ls -la', 'pnpm test', 'git commit -m "fix: a thing"', "echo 'a b' | cat", 'gh pr create --title "feat: x" --body "y"', 'echo "a"\n"b"', "cat <<'EOF'\nhi\nEOF", 'git status && git diff'])
      assert.equal(ran(command), false, command)
    assert.equal(ask('{"session_id":"s","tool_name":"Read","tool_input":{"file_path":"/x/y.ts"}}'), false)
    assert.equal(ran(`echo ${'word '.repeat(1_500)}`), false, 'a command that the script looks at is read whole, not skipped')
    assert.equal(call('ls').includes('"command"'), true)
  })

  it('asks node when the file of patterns is not there, cannot be read, or is a link', () => {
    const missing = entry(null)
    assert.equal(missing.ran('ls'), true, 'missing')
    const removed = entry()
    rmSync(join(removed.state, 'cache'), { recursive: true })
    assert.equal(removed.ran('ls'), true, 'the folder removed')
    const unreadable = entry()
    chmodSync(join(unreadable.state, 'cache', 'shell-patterns'), 0o000)
    assert.equal(unreadable.ran('ls'), true, 'unreadable')
    const linked = entry()
    const real = join(linked.home, 'elsewhere')
    writeFileSync(real, WHOLE)
    rmSync(join(linked.state, 'cache', 'shell-patterns'))
    symlinkSync(real, join(linked.state, 'cache', 'shell-patterns'))
    assert.equal(linked.ran('ls'), true, 'a link')
  })

  it('asks node when the state directory, or a folder above it down from the home, is a link', () => {
    const state = entry()
    const link = join(state.home, 'state-link')
    symlinkSync(state.state, link)
    assert.equal(state.ran('ls', link), true, 'the state directory')
    const above = entry()
    const moved = join(above.home, 'claude-real')
    rmSync(moved, { recursive: true, force: true })
    mkdirSync(moved)
    writeFileSync(join(above.home, 'unused'), '')
    const inside = join(above.home, '.claude')
    const target = mkdtempSync(join(tmpdir(), 'scrum-entry-target-'))
    mkdirSync(join(target, 'scrum', 'cache'), { recursive: true })
    writeFileSync(join(target, 'scrum', 'cache', 'shell-patterns'), WHOLE)
    rmSync(inside, { recursive: true })
    symlinkSync(target, inside)
    assert.equal(above.ran('ls'), true, 'a folder above')
  })

  it('asks node for every call when the file is not whole: no line for the words, no line for the guard, or a line for the guard that is not 0 or 1', () => {
    for (const patterns of ['\n\n0\n0\nLead\nSWE1\n1\n', '\nset-status\n0\n0\nLead\nSWE1\n', '\nset-status\n0\n0\nLead\nSWE1\n01\n', '\nset-status\n0\n0\nLead\nSWE1\nyes\n', '\nset-status\n0\n0\nLead\nSWE1\n\n', `\nset-status\n0\n0\nLead\nSWE1\n${'9'.repeat(5000)}\n`, ''])
      assert.equal(entry(patterns.split('\n').length > 7 ? `${patterns}0\n` : patterns).ran('ls'), true, JSON.stringify(patterns.slice(0, 40)))
  })

  it('reads the line for the guard with the blanks taken off, so that a 1 that looks like a 1 is one', () => {
    for (const line of ['1 ', ' 1', '1\r', '1\t']) {
      const { ran } = entry(`\nset-status\n0\n0\nLead\nSWE1\n${line}\n0\n`)
      assert.equal(ran('scrum runtime'), true, JSON.stringify(line))
      assert.equal(ran('ls'), false, `${JSON.stringify(line)} for ordinary work`)
    }
    const off = entry('\nset-status\n0\n0\nLead\nSWE1\n0\n0\n')
    assert.equal(off.ran('scrum runtime'), false, 'with the guard off the words of the guard do not ask')
    assert.equal(off.ran('s""et-status'), true, 'the words of the other guard still do')
  })

  it('asks node about every call while the team keeps its agents from a folder of keys, whatever the words of the call are', () => {
    const guarded = entry(patternsOf({ ...baseConfig, mergeNotice: { logins: ['merge-bot'], ids: [], label: 'merge-ready', keyDirs: ['/k/merge/app'] } }))
    const free = entry(patternsOf(baseConfig))
    for (const command of ['cat /k/merge/app/one.pem', 'cat ../merge/app/one.pem', 'cp -r /k/merge out', 'grep -r made', 'cd ..; tar cf out.tar .', 'ls -la', 'git status && git diff']) {
      assert.equal(guarded.ran(command), true, command)
      assert.equal(free.ran(command), false, `${command}, with no folder of keys`)
    }
    for (const tool of ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Read', 'Grep', 'Glob']) {
      const raw = JSON.stringify({ session_id: 's', tool_name: tool, tool_input: { file_path: '/k/merge/app/one.pem', content: 'x' } })
      assert.equal(guarded.ask(raw), true, tool)
      assert.equal(free.ask(raw), false, `${tool}, with no folder of keys`)
    }
  })

  it('asks node when the line for the folders of keys is not there, or is not a 0', () => {
    for (const line of ['', '1\n', '01\n', ' 0\n', '\n', 'no\n']) assert.equal(entry(`\nset-status\n0\n0\nLead\nSWE1\n0\n${line}`).ran('ls'), true, JSON.stringify(line))
  })

  it('refuses a plain read of a guarded key, by a command or by a tool, and lets ordinary work through, with the guard itself behind it', () => {
    const home = mkdtempSync(join(tmpdir(), 'scrum-entry-real-'))
    const state = join(home, '.claude', 'scrum')
    const keys = join(home, 'merge', 'app')
    for (const folder of [state, keys]) mkdirSync(folder, { recursive: true })
    writeFileSync(join(state, 'config.json'), JSON.stringify({ ...baseConfig, mergeNotice: { logins: ['merge-bot'], label: 'merge-ready', keyDirs: [keys] } }))
    writeShellPatterns(paths(state), parseConfig(JSON.parse(readFileSync(join(state, 'config.json'), 'utf8'))) as Config, { actions: bashActionReader(baseConfig) })
    const answer = (tool_input: object, tool = 'Bash'): string => {
      const env = { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, SCRUM_STATE_DIR: state, SCRUM_NAME: baseConfig.members[0] as string }
      const done = spawnSync('/bin/sh', [BIN, 'hook', 'PreToolUse'], { input: JSON.stringify({ session_id: 'sid-1', cwd: home, tool_name: tool, tool_input, tool_use_id: 't' }), env, encoding: 'utf8', timeout: 30_000 })
      return `${done.status} ${done.stdout}`
    }
    assert.match(answer({ command: `cat ${join(keys, 'one.pem')}` }), /"permissionDecision":"deny"/)
    assert.equal(answer({ command: 'ls -la' }), '0 ')
    assert.match(answer({ file_path: join(keys, 'one.pem') }, 'Read'), /"permissionDecision":"deny"/)
    assert.equal(answer({ file_path: join(home, 'notes.md') }, 'Read'), '0 ')
  })

  it('asks node when the call of the file tools names the file of patterns, the state directory or a folder above it', () => {
    const { ask } = entry()
    for (const path of ['/h/.claude/scrum/cache/shell-patterns', '/h/.claude/scrum', '/h/.claude'])
      assert.equal(ask(JSON.stringify({ session_id: 's', tool_name: 'Write', tool_input: { file_path: path, content: 'x' } })), true, path)
  })
})

describe('the self-guard on the guard\'s own inputs and on the words that hide a subcommand', () => {
  let home: string
  let before: string | undefined
  beforeEach(() => {
    before = process.env.HOME
    home = mkdtempSync(join(tmpdir(), 'scrum-entry-home-'))
    process.env.HOME = home
  })
  afterEach(() => {
    if (before === undefined) delete process.env.HOME
    else process.env.HOME = before
  })

  const on = (): Config => ({ ...baseConfig, runtime: parseRuntime({ talk: { enabled: true, rootKey: ed25519Signer().publicKey, owner: 'owner', org: 'acme', team: 'app' } }) }) as Config
  const decide = (command: string, name = 'SWE1', tool = 'Bash', input: object | null = null, config: Config = on(), cwd: string | null = null) => {
    const p = paths(join(home, '.claude', 'scrum'))
    const deps: HookDeps = {
      p, config, now: new Date(), identity: { sessionId: `sid-${name}`, name, pid: null },
      ports: { actions: fakePorts().actions, code: fakePorts().code, sessions: fakePorts().sessions }, spawnRefresh: () => undefined, spawnMoveRefused: () => undefined, spawnCheckpoint: () => undefined,
    }
    const result = handleHook('PreToolUse', { session_id: 's', tool_name: tool, tool_input: input ?? { command }, ...(cwd === null ? {} : { cwd }) }, deps)
    return (result.stdout as { hookSpecificOutput?: { permissionDecision?: string } } | undefined)?.hookSpecificOutput?.permissionDecision
  }
  const state = (): string => join(home, '.claude', 'scrum')

  it('refuses a command line longer than a hook can read in its time, before any guard reads it, and says what to do', () => {
    const fits = `echo ${'x'.repeat(MOST_COMMAND_CHARACTERS - 5)}`
    assert.equal(fits.length, MOST_COMMAND_CHARACTERS)
    assert.equal(decide(fits), undefined)
    assert.equal(decide(`${fits}x`), 'deny')
    const wrapped = (count: number): string => `${'A=b '.repeat(count)}echo x > ${join(state(), 'config.json')}`
    assert.equal(decide(wrapped(40_000)), 'deny', 'a write behind many assignments within the limit is refused by the guard')
    assert.equal(decide(wrapped(60_000)), 'deny', 'and one past the limit is refused for its length')
    assert.equal(decide(`${'env '.repeat(40_000)}echo x > ${join(state(), 'config.json')}`), 'deny')
    assert.equal(decide('x'.repeat(MOST_COMMAND_CHARACTERS + 1), 'SWE1', 'Write', { file_path: join(home, 'notes.txt'), content: 'y'.repeat(MOST_COMMAND_CHARACTERS + 1) }), undefined, 'the length of what a file tool writes is not limited')
  })

  it('refuses a runtime or signing subcommand that a variable or a substitution writes', () => {
    for (const command of ['a=runt;b=ime; scrum "$a$b" < in.json', 'scrum "$(printf runtime)"', 'scrum `printf runtime`', 'agency "$x" --org acme', 'agency "$(printf decide)"', 'x=decide; ~/bin/agency "$x"'])
      assert.equal(decide(command), 'deny', command)
    for (const command of ['scrum board take acme#1', 'scrum lint', 'agency --help', 'agency status', 'echo "$HOME"'])
      assert.equal(decide(command), undefined, command)
  })

  it('refuses the runtime and the signing commands wherever the program stands among the words of a simple command, and leaves a read or a mention alone', () => {
    for (const command of ['{ scrum runtime; }', '! scrum runtime < in.json', 'time scrum runtime', 'f() { scrum runtime; }; f', 'coproc scrum runtime', 'if scrum runtime; then :; fi', 'command scrum runtime', 'exec scrum runtime', 'while scrum runtime; do :; done', '{ agency decide 5; }', '! agency device-add --org acme', 'time agency message send', 'case x in x) scrum runtime;; esac', 'nc -U /w/.runtime.sock', '{ nc -U /w/.runtime.sock; }', 'node --no-warnings src/cli.ts runtime', '{ node src/cli.ts runtime; }'])
      assert.equal(decide(command), 'deny', command)
    for (const command of ['scrum lint', 'grep runtime notes.txt', 'echo scrum runtime', 'cat scrum runtime', 'man scrum runtime', 'grep -r scrum runtime', 'agency --help', '{ scrum lint; }', 'scrum board take x'])
      assert.equal(decide(command), undefined, command)
  })

  it('refuses a write to a protected file whose folder a variable stands for, and, while the owner\'s messages are on, a write whose target a variable decides', () => {
    for (const command of ['d=~/.claude/scrum; echo x > $d/config.json', 'echo x > "$STATE/talk/inbox/x"', 'cp a ${base}/config.json', 'tee $(pwd)/cache/shell-patterns < a', 'mv a "$d/talk/messages/m"', 'rm -f $d/cache/shell-patterns'])
      assert.equal(decide(command), 'deny', command)
    for (const command of ['echo x > $OUT', 'cp a "$DEST"', 'tee -a $LOG < a', 'mv a $b'])
      assert.equal(decide(command), 'deny', `talk on: ${command}`)
    for (const command of ['echo $d/config.json', 'echo x > ./out.txt', 'cp a b'])
      assert.equal(decide(command), undefined, command)
    // A value that the line does not show may name the store: a read of it is refused above the store, and passes where nothing kept is below.
    for (const command of ['cat $d/config.json', 'ls $d/talk']) {
      assert.equal(decide(command, 'SWE1', 'Bash', null, on(), home), 'deny', command)
      assert.equal(decide(command, 'SWE1', 'Bash', null, on(), join(home, 'work')), undefined, command)
    }
  })

  it('does not refuse a write to a path that a variable decides when the owner\'s messages are off, unless it names a protected file', () => {
    const off = { ...baseConfig, mergeNotice: { logins: ['train'], ids: [], label: 'merge-ready' } } as Config
    assert.equal(decide('echo x > $OUT', 'SWE1', 'Bash', null, off), undefined)
    assert.equal(decide('echo x > $d/config.json', 'SWE1', 'Bash', null, off), 'deny')
  })

  it('refuses a protected file given to a tool that writes by an output flag or as its destination, in each form of the flag', () => {
    const cfg = join(state(), 'config.json')
    for (const command of [`sort -o ${cfg} x`, `sort --output=${cfg} x`, `sort -o${cfg} x`, `sort --output ${cfg} x`, `patch ${cfg} x.diff`, `gzip ${cfg}`, `split x ${join(state(), 'talk', 'inbox', 'y')}`, `git log --output=${cfg}`, `git archive -o ${cfg} HEAD`, `gpg -o ${cfg} -d x`, `openssl enc -out ${cfg}`, `zip ${cfg} a`, `scp a ${cfg}`, `curl -o ${cfg} http://x`, `wget -O ${cfg} http://x`, `sed -i s/a/b/ ${cfg}`, `tee -a ${cfg} < a`, `install a ${cfg}`, `rsync a ${cfg}`, `tar -cf ${cfg} .`, `dd if=a of=${cfg}`])
      assert.equal(decide(command), 'deny', command)
    for (const command of ['sort -o /tmp/out x', 'sort x', 'git log --oneline', 'git archive -o /tmp/a.tar HEAD', `sort ${cfg}`, 'gzip /tmp/a', 'zip /tmp/a.zip b', 'curl -o /tmp/a http://x'])
      assert.equal(decide(command), undefined, command)
  })

  it('resolves the variables the hook knows (HOME, TMPDIR, PWD, SCRUM_STATE_DIR) before it judges a write, and refuses one that another variable decides, for a ticket session as well', () => {
    for (const command of ['echo x > $TMPDIR/x', 'echo x > ${TMPDIR}/y', 'echo x > $PWD/x', 'cp a $HOME/x.txt'])
      assert.equal(decide(command), undefined, command)
    for (const command of ['echo x > $HOME/.claude/scrum/config.json', 'echo x > $SCRUM_STATE_DIR/config.json', 'echo x > $a/$b'])
      assert.equal(decide(command), 'deny', command)
    const reason = (command: string, refuses: boolean): string | null => selfGuardReason({ tool_name: 'Bash', tool_input: { command } }, paths(state()), { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: refuses })
    assert.match(reason('echo x > $a/$b', true) ?? '', /write the path out/)
    assert.equal(reason('echo x > $a/$b', false), null)
    assert.equal(reason('echo x > $TMPDIR/x', true), null)
  })

  it('does not trust a variable whose value the line may have changed, a working folder it cannot trace, or a path that names a protected file in any folder', () => {
    const stateDir = state()
    const patterns = join(stateDir, 'cache', 'shell-patterns')
    const home = dirname(stateDir)
    const guard = (command: string, refuses = true): string | null => selfGuardReason({ tool_name: 'Bash', tool_input: { command } }, paths(stateDir), { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: refuses })
    for (const command of [
      `cd ${stateDir}; : > $PWD/cache/shell-patterns`,
      `cd "$(printf %s ${stateDir})"; : > $PWD/cache/shell-patterns`,
      `cd "$(printf %s ${stateDir})"; : > cache/shell-patterns`,
      `cd "$(printf %s ${stateDir})"; : > config.json`,
      `: > $TMPDIR/app-x/cache/shell-patterns`,
      `: > /var/tmp/app-x/cache/shell-patterns`,
      `: > /var/tmp/app-x/shell-patterns`,
      `HOME=${home}; : > $HOME/scrum/cache/shell-patterns`,
      `export HOME=${home}; : > $HOME/scrum/cache/shell-patterns`,
      `HOME=${home} sh -c ': > $HOME/scrum/cache/shell-patterns'`,
      `SCRUM_STATE_DIR=${stateDir}; : > $SCRUM_STATE_DIR/cache/shell-patterns`,
      `unset HOME; : > $HOME/scrum/cache/shell-patterns`,
      `: > ${patterns}`,
    ]) assert.notEqual(guard(command, false), null, command)
    for (const command of ['HOME=/tmp ls', 'HOME=/tmp echo x > /tmp/y', ': > $TMPDIR/x', `cd "$(printf %s /tmp)"; : > out.txt`, 'cd /tmp; : > $PWD/out.txt', 'echo x > /var/tmp/app-x/notes.txt', ': > /var/tmp/app-x/config.json', `: > /var/tmp/app-x/config.json.bak`])
      assert.equal(guard(command, false), null, command)
    for (const command of ['HOME=/tmp; : > $HOME/out.txt', 'unset HOME; : > $HOME/out.txt', 'HOME+=x; : > $HOME/out.txt', 'cd "$(pwd)"; : > $PWD/out.txt', 'export TMPDIR=/x; : > $TMPDIR/out.txt', 'SCRUM_STATE_DIR=/x; : > $SCRUM_STATE_DIR/out.txt'])
      assert.notEqual(guard(command), null, command)
    assert.notEqual(guard(': > cache/shell-patterns', false), null)
    assert.equal(guard('cd /tmp; : > $PWD/out.txt'), null)
    assert.equal(guard('HOME=/tmp; : > $HOME/out.txt', false), null)
  })

  it('starts from the folder the hook is given, and takes a folder it cannot trace for unknown: a search path the line sets, popd, cd -, a place of the stack', () => {
    const stateDir = state()
    const at = (command: string, cwd: string | null, refuses = true): string | null => selfGuardReason({ tool_name: 'Bash', ...(cwd === null ? {} : { cwd }), tool_input: { command } }, paths(stateDir), { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: refuses })
    assert.notEqual(at(': > config.json', stateDir), null)
    assert.notEqual(at(': > ./cache/../config.json', stateDir), null)
    assert.notEqual(at('cd ..; : > config.json', join(stateDir, 'cache')), null)
    assert.equal(at(': > config.json', '/work/app'), null)
    assert.equal(at('cp a testdata/releases/x/data/alice/config.json', '/work/app'), null)
    // A `cd` may not take place, so a line that starts in the state folder is judged there as well as where it went.
    assert.notEqual(at('cd /tmp; : > config.json', stateDir), null)
    assert.notEqual(at('cd /work/app; : > config.json', stateDir), null)
    assert.equal(at('cd /tmp; : > config.json', '/work/app'), null)
    assert.equal(at(': > config.json', null), null)
    for (const command of [`CDPATH=${dirname(stateDir)} cd ${basename(stateDir)}; : > config.json`, `export CDPATH=${dirname(stateDir)}; cd ${basename(stateDir)}; : > config.json`, 'popd; : > config.json', 'cd -; : > config.json', 'pushd +1; : > config.json', 'pushd; : > config.json', 'cd /work/app; popd; : > config.json'])
      assert.notEqual(at(command, '/work/app'), null, command)
    assert.equal(at('cd; : > config.json', '/work/app'), null)
    const project = { root: '/w/app', files: ['/w/app/.claude/settings.json'] }
    const inProject = (command: string): string | null => selfGuardReason({ tool_name: 'Bash', cwd: '/w/app', tool_input: { command } }, paths(stateDir), { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, project })
    assert.notEqual(inProject('cd "$(pwd)"; : > .claude/settings.json'), null)
    assert.notEqual(inProject(': > .claude/settings.json'), null)
    assert.equal(inProject(': > notes.txt'), null)
    for (const command of ['cd /tmp; : > out.txt', 'pushd /tmp; : > out.txt', 'cd; : > out.txt'])
      assert.equal(at(command, '/work/app'), null, command)
  })

  it('keeps a change of folder inside the subshell or substitution it is made in, and takes the folder as unknown for the whole line when the line runs a file, a function or a string in its own shell', () => {
    const stateDir = state()
    const gone = join(mkdtempSync(join(tmpdir(), 'scrum-go-')), 'go.sh')
    writeFileSync(gone, `cd ${stateDir}\n`)
    const at = (command: string, cwd: string): string | null => selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, paths(stateDir), { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true })
    for (const [command, cwd] of [
      [`(cd ${stateDir}; : > config.json)`, '/tmp'],
      [`(cd ${stateDir}) && cd ${stateDir}; : > config.json`, '/tmp'],
      [`echo $(cd ${stateDir}; : > config.json)`, '/tmp'],
      [`(cd /tmp); : > config.json`, stateDir],
      [`echo \`cd /tmp\`; : > config.json`, stateDir],
      [`echo $(cd /tmp); : > config.json`, stateDir],
      [`. ${gone}; : > config.json`, '/tmp'],
      [`source ${gone}; : > config.json`, '/tmp'],
      [`f(){ cd ${stateDir};}; f; : > config.json`, '/tmp'],
      [`function f { cd ${stateDir}; }; f; : > config.json`, '/tmp'],
      [`eval 'cd ${stateDir}'; : > config.json`, '/tmp'],
      [`builtin cd ${stateDir}; : > config.json`, '/tmp'],
      [`command cd ${stateDir}; : > config.json`, '/tmp'],
      [`trap 'cd ${stateDir}' EXIT; : > config.json`, '/tmp'],
      [`exec cd ${stateDir}; : > config.json`, '/tmp'],
      [`. ${gone}; : > cache/shell-patterns`, '/tmp'],
    ] as const) assert.notEqual(at(command, cwd), null, command)
    for (const [command, cwd] of [
      [`(cd ${stateDir}); : > config.json`, '/tmp'],
      [`echo $(cd ${stateDir}); : > config.json`, '/tmp'],
      [`(cd /tmp; : > config.json)`, '/work/app'],
      ['cd /tmp; : > config.json', '/work/app'],
      ['ls . > out.txt', '/work/app'],
      ['command -v node > out.txt', '/work/app'],
    ] as const) assert.equal(at(command, cwd), null, command)
  })

  it('refuses a write to a path that a variable decides for a ticket session, through the hook', () => {
    const ticket = parseConfig({ ...baseConfig, launch: { tmuxSession: 'team', defaults: { model: 'model-a' }, members: { TechLead: { dir: '/x' } }, ticket: { worktrees: '/w', repos: { 'example-org/app': '/r' }, agent: 'AppWorker', maxSessions: 4 } } }) as Config
    const p = paths(state())
    saveTicketSessions(p.ticketSessions, [{ name: 'app-42', ticket: { repo: 'app', number: 42 }, branch: 'ticket/app-42', base: 'main', worktree: '/w/app-42', startedAt: new Date().toISOString() }])
    assert.equal(decide('echo x > $a/$b', 'app-42', 'Bash', null, ticket), 'deny')
    assert.equal(decide('echo x > $TMPDIR/x', 'app-42', 'Bash', null, ticket), undefined)
    assert.equal(decide('echo x > $a/$b', 'SWE1', 'Bash', null, { ...baseConfig, mergeNotice: { logins: ['train'], ids: [], label: 'merge-ready' } } as Config), undefined)
  })

  it('refuses to remove, move or link away the file of patterns, the folder it is in, the state directory, and the folders above it', () => {
    const cache = join(state(), 'cache')
    for (const command of [`rm ${join(cache, 'shell-patterns')}`, `rm -rf ${cache}`, `mv ${state()} ${state()}-gone`, `mv ~/.claude/scrum ~/x`, `mv ~/.claude ~/x`, `rm -rf ~/.claude/scrum`, `ln -sf /dev/null ${join(cache, 'shell-patterns')}`, `cd ${cache} && rm shell-patterns`, `cd ~/.claude && mv scrum x`, `echo x > ${join(cache, 'shell-patterns')}`, `cd ${state()} && mv . ../x`])
      assert.equal(decide(command), 'deny', command)
    for (const tool of ['Write', 'Edit']) assert.equal(decide('', 'SWE1', tool, { file_path: join(cache, 'shell-patterns'), content: 'x', old_string: 'a', new_string: 'b' }), 'deny', tool)
  })

  it('does not refuse what is inside those folders, which the node writes as its own cache, or a read of them', () => {
    const cache = join(state(), 'cache')
    for (const command of [`ls ${cache}`, `cat ${join(cache, 'shell-patterns')}`, `touch ${join(cache, 'node-compile', 'x')}`, `ls ~/.claude`, `cp a ~/.claude/other`])
      assert.equal(decide(command), undefined, command)
  })
})

describe('the calls of the owner rule, in a team that has it', () => {
  const rule = { logins: ['train'], ids: [], label: 'merge-ready' }
  const talk = parseRuntime({ talk: { enabled: true, rootKey: ed25519Signer().publicKey, owner: 'owner', org: 'acme', team: 'app' } })
  const settings: readonly [string, Config][] = [
    ['the rule alone', { ...baseConfig, mergeNotice: rule }],
    ['with a folder of keys', { ...baseConfig, mergeNotice: { ...rule, keyDirs: ['/k/merge/app'] } }],
    ['with the owner\'s messages on', { ...baseConfig, mergeNotice: rule, runtime: talk }],
    ['with no scripts of the board', { ...baseConfig, mergeNotice: rule, scripts: {} as Config['scripts'] }],
  ]
  const calls = (body: string): readonly string[] => [
    `gh pr create --title t --body "${body}"`,
    `gh pr new --title t --body "${body}"`,
    `gh pr edit 5 --body "${body}"`,
    `gh pr revert 5 --body "${body}"`,
    `gh -R acme/web pr create -t t -b "${body}"`,
    `gh pr -R acme/web create -t t -b "${body}"`,
    `GH pr create -t t -b "${body}"`,
    `echo one\ngh pr create -t t -b "${body}"`,
    `echo one\ngh\tpr\tcreate -t t -b "${body}"`,
    `/usr/bin/gh pr create -t t -b "${body}"`,
  ]
  // `GH` is `gh` only where the disk takes a name in any case; elsewhere it is another program, which the rule does not hold.
  const isHeld = (command: string): boolean => !command.startsWith('GH ') || ['darwin', 'win32'].includes(process.platform)
  const judged = (command: string, config: Config): string | undefined => {
    const home = mkdtempSync(join(tmpdir(), 'scrum-entry-owner-'))
    const deps: HookDeps = {
      p: paths(join(home, '.claude', 'scrum')), config, now: new Date(), identity: { sessionId: 'sid-SWE1', name: 'SWE1', pid: null },
      ports: { actions: fakePorts().actions, code: fakePorts().code, sessions: fakePorts().sessions }, spawnRefresh: () => undefined, spawnMoveRefused: () => undefined, spawnCheckpoint: () => undefined,
    }
    const result = handleHook('PreToolUse', { session_id: 's', tool_name: 'Bash', tool_input: { command } }, deps)
    return (result.stdout as { hookSpecificOutput?: { permissionDecision?: string } } | undefined)?.hookSpecificOutput?.permissionDecision
  }

  for (const [name, config] of settings) {
    it(`reach node and are judged, with and without the owner's line: ${name}`, () => {
      const { ran } = entry(patternsOf(config))
      for (const command of [...calls('Owner of this change: SWE1'), ...calls('Why')]) assert.equal(ran(command), true, command)
      for (const command of calls('Owner of this change: SWE1')) assert.equal(judged(command, config), undefined, command)
      for (const command of calls('Why')) assert.equal(judged(command, config), isHeld(command) ? 'deny' : undefined, command)
    })
  }

  it('reach node where the three words stand in another order', () => {
    const { ran } = entry(patternsOf({ ...baseConfig, mergeNotice: rule }))
    for (const command of ['echo gh pr new', 'echo gh new pr', 'echo pr gh new', 'echo pr new gh', 'echo new gh pr', 'echo new pr gh', 'alias x=create; gh pr x', 'echo pr create | xargs gh'])
      assert.equal(ran(command), true, command)
  })

  it('start no node for ordinary work', () => {
    const { ran, ask } = entry(patternsOf({ ...baseConfig, mergeNotice: rule }))
    for (const command of ['ls -la', 'pnpm test', 'git commit -m "fix: a thing"', 'gh pr view 12', 'gh pr list', 'gh pr checks 12', 'gh issue create --title "new thing"', 'gh issue edit 5', 'git push origin new-pr', 'echo "a new edit through the process"', 'ls high/pr/create', 'cat create-pr.md'])
      assert.equal(ran(command), false, command)
    assert.equal(ask('{"session_id":"s","tool_name":"Read","tool_input":{"file_path":"/x/y.ts"}}'), false)
  })

  it('leave every call asked of node where the board has no scripts', () => {
    const { ran } = entry(patternsOf({ ...baseConfig, mergeNotice: rule, scripts: {} as Config['scripts'] }))
    assert.equal(ran('ls -la'), true)
  })

  it('are not looked for in a team without the rule', () => {
    const { ran } = entry(patternsOf(baseConfig))
    assert.equal(ran('gh pr create --title t --body "y"'), false)
  })
})
