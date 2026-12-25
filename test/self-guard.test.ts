import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseRuntime } from '../src/agency-runtime/config.ts'
import { configPath, type Config } from '../src/config.ts'
import { handleHook, type HookDeps } from '../src/hooks/handlers.ts'
import { MOST_INTERPRETER_CODE } from '../src/hooks/interpreter-code.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths, type Paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as baseConfig } from './helpers.ts'
import { ed25519Signer } from './talk-fixture.ts'

const bash = (command: string) => ({ tool_name: 'Bash', tool_input: { command } })
const file = (tool: string, path: string) => ({ tool_name: tool, tool_input: { file_path: path, content: 'x', old_string: 'a', new_string: 'b' } })

describe('what the guard keeps an agent from while the owner\'s messages are on', () => {
  let p: Paths
  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-self-guard-')))
  })

  it('refuses the runtime command, its server, its socket, and the commands of the agency CLI that sign', () => {
    for (const command of [
      'scrum runtime < request.json',
      '/work/scrum-harness/bin/scrum runtime',
      'echo \'{"op":"message"}\' | ~/Develop/scrum-harness/bin/scrum runtime',
      'node --no-warnings src/cli.ts runtime',
      'scrum runtime-serve &',
      'scrum runtime-stop',
      'printf x | nc -U /work/scrum-harness/.runtime.sock',
      'agency decide --org acme --target r-1',
      'cd /tmp && agency device-add --org acme',
      'agency --node home message send',
      'agency root-rotate --org acme',
      'agency device-reset --org o --member m --yes',
      'agency --org o device-reset --member m --yes',
      'agency device-reset',
      // spellings that read as the same command
      'scrum\truntime',
      'scrum  \t runtime < in.json',
      '$(which scrum) runtime',
      's""crum runtime',
      "sc'rum' runtime",
      'scr\\um runtime',
      '$(command -v agency) decide --org acme',
      "ag''ency decide --org acme",
      'nc -U ~/x/.runtime.so*',
    ])
      assert.notEqual(selfGuardReason(bash(command), p), null, command)
  })

  it('lets the help of a signing command through: the subcommand and one help flag, and nothing else', () => {
    const commands = [
      'agency device-add --help', 'agency decide -h', 'agency device-reset --help', 'agency device-reset -h', 'agency message --help', 'agency device-remove -h', 'agency root-rotate --help', 'agency root-recover -h', 'agency root-recovery --help',
      'agency --org acme decide --help', 'agency --node home --dir /d message -h', 'sudo agency decide -h', 'env A=b agency device-add --help', '$(which agency) device-add --help',
      'cd /tmp && agency decide -h',
    ]
    for (const command of commands) assert.equal(selfGuardReason(bash(command), p), null, command)
  })

  it('still refuses a signing command that is not only its help, however the help flag is joined to it', () => {
    for (const command of [
      'agency device-add', 'agency decide --org acme --target r-1', 'agency message send',
      // another argument besides the flag, before it or after it
      'agency device-add --help --org acme', 'agency device-reset --yes -h', 'agency device-reset --help --yes', 'agency decide 5 -h', 'agency decide -h 5', 'agency message send --help', 'agency decide --help --help',
      // not the flag itself
      'agency device-add --hel', 'agency device-add --help=x', 'agency device-add -help', 'agency device-add -hh', 'agency device-add -- --help', 'agency device-add "" --help',
      // the flag before the subcommand, or as the value of an option
      'agency --help device-add', 'agency -h decide', 'agency decide --text --help x',
      // joined with a command that signs, or with one that the guard refuses today
      'agency device-add --help && agency decide 5', 'agency device-add --help; agency decide 5', 'agency decide -h | agency message send', 'agency decide -h || agency device-add --org acme',
      'agency decide -h $(agency decide 5)', 'agency decide -h `agency decide 5`', 'eval "agency decide 5 -h"',
      `agency device-add --help > ${configPath(p.dir)}`, `agency decide -h > ${p.dir}/talk/inbox/a`, `agency decide -h && echo x > ${configPath(p.dir)}`, 'agency decide -h & scrum runtime',
    ])
      assert.notEqual(selfGuardReason(bash(command), p), null, command)
  })

  it('says that an argument is decided when the line runs when that is why a line with the word agency is refused, and that it signs only when the subcommand is a signing one', () => {
    const substituted = /decided when the line runs/
    for (const command of [
      'gh issue close 12 -R acme/agency --comment "$(cat /work/note.txt)"',
      'gh issue close 12 -R acme/agency --comment "$(cat /work/note.txt)" && gh issue view 12 -R acme/agency && gh pr list -R acme/agency',
      'gh issue comment 12 -R acme/agency --body "$(cat /work/note.txt)"',
      'agency "$(cat /work/sub.txt)"',
    ]) {
      const reason = selfGuardReason(bash(command), p)
      assert.match(reason ?? '', substituted, command)
      assert.doesNotMatch(reason ?? '', /signs with a key/, command)
    }
    for (const command of ['agency decide --org acme --target r-1', 'gh issue view 12 -R acme/agency; agency decide 5', 'agency device-add --org acme; agency "$(cat /work/sub.txt)"']) {
      assert.match(selfGuardReason(bash(command), p) ?? '', /signs with a key/, command)
    }
    for (const command of ['gh issue comment 12 -R acme/agency --body-file /work/note.txt', 'gh issue view 12 -R acme/agency', 'echo "$(cat /work/note.txt)"']) assert.equal(selfGuardReason(bash(command), p), null, command)
  })

  it('refuses a write of the ticket session records, which the org chart reads, by a command or by a file tool', () => {
    for (const command of [`echo '[]' > ${p.ticketSessions}`, `cp /tmp/x ${p.ticketSessions}`, 'echo x > "$SCRUM_STATE_DIR/cache/ticket-sessions.json"'])
      assert.notEqual(selfGuardReason(bash(command), p), null, command)
    for (const tool of ['Edit', 'Write']) assert.notEqual(selfGuardReason(file(tool, p.ticketSessions), p), null, tool)
    assert.equal(selfGuardReason(bash(`cat ${p.ticketSessions}`), p), null)
  })

  it('refuses a write of the harness\'s configuration or its message store, by a command or by a file tool', () => {
    for (const command of [`echo '{}' > ${configPath(p.dir)}`, `sed -i s/a/b/ ${configPath(p.dir)}`, `cp /tmp/x ${p.dir}/talk/messages/${'0'.repeat(32)}.json`, `touch ${p.dir}/talk/inbox/x && echo > ${p.dir}/talk/queued`, `python3 -c "open('${configPath(p.dir)}','w')"`, `tee ${configPath(p.dir)} < /tmp/x`])
      assert.notEqual(selfGuardReason(bash(command), p), null, command)
    for (const command of [
      `echo '{}' > "$SCRUM_STATE_DIR/config.json"`,
      'echo x > "$SCRUM_STATE_DIR/talk/messages/a.json"',
      'echo x > ${SCRUM_STATE_DIR}/talk/inbox/a',
      'cd "$SCRUM_STATE_DIR" && cp x talk/inbox/y',
      'cp x talk/definitions/3.json',
      `ln -sf /tmp/evil ${configPath(p.dir)}`,
      `ln -s ${p.dir}/talk /tmp/t`,
      `touch ${p.dir}/talk/queued`,
      `chmod 777 ${p.dir}/talk`,
      `rsync -a /tmp/x/ ${p.dir}/talk/`,
      `ditto /tmp/x ${p.dir}/talk`,
      `tar -xf /tmp/x.tar -C ${p.dir}/talk`,
      `ec""ho x > ${configPath(p.dir)}`,
    ])
      assert.notEqual(selfGuardReason(bash(command), p), null, command)
    for (const tool of ['Edit', 'Write', 'MultiEdit']) {
      assert.notEqual(selfGuardReason(file(tool, configPath(p.dir)), p), null, tool)
      assert.notEqual(selfGuardReason(file(tool, join(p.dir, 'talk', 'messages', 'x.json')), p), null, tool)
      assert.notEqual(selfGuardReason(file(tool, join(p.dir, 'talk', '..', 'config.json')), p), null, `${tool} by a path with ..`)
    }
    assert.notEqual(selfGuardReason({ tool_name: 'NotebookEdit', tool_input: { notebook_path: configPath(p.dir) } }, p), null)
  })

  it('refuses a file tool through a symlink into the store or over the configuration, as the file it really is', () => {
    mkdirSync(join(p.dir, 'talk', 'messages'), { recursive: true })
    writeFileSync(configPath(p.dir), '{}')
    const elsewhere = mkdtempSync(join(tmpdir(), 'scrum-self-guard-link-'))
    symlinkSync(join(p.dir, 'talk'), join(elsewhere, 't'))
    symlinkSync(configPath(p.dir), join(elsewhere, 'c.json'))
    for (const tool of ['Edit', 'Write']) {
      assert.notEqual(selfGuardReason(file(tool, join(elsewhere, 't', 'messages', 'x.json')), p), null, `${tool} through a link to talk/`)
      assert.notEqual(selfGuardReason(file(tool, join(elsewhere, 'c.json')), p), null, `${tool} through a link to the configuration`)
      assert.notEqual(selfGuardReason(file(tool, join(elsewhere, 't', 'not', 'yet', 'there.json')), p), null, `${tool} below a link, in a directory that does not exist`)
    }
    assert.equal(selfGuardReason(file('Edit', join(elsewhere, 'other.md')), p), null)
  })

  it('judges a command where it starts: the talk team\'s own sentences in a commit message, a heredoc, a comment or an echo are ordinary work', () => {
    for (const command of [
      'git commit -m "feat(node): let the agency decide what to hold"',
      'git commit -m "docs: an agency node can message a team"',
      "git commit -F - <<'EOF'\nfix: the agency node can now message agents\nscrum runtime is only for the node\nEOF",
      'git commit -F - <<EOF\nagency decide --org acme\nEOF\nscrum lint',
      'gh issue comment 808 --body "the agency app can message any agent"',
      'gh pr create --title x --body "never call scrum runtime from an agent; agency decide signs with a file key"',
      'echo "scrum runtime < in.json"',
      'echo \'agency device-add\' >> notes.md',
      'cd ~/agency-dev/agency && git log --oneline -3',
      'rg -n "device-add" ~/agency-dev/agency/docs',
      'cargo run -p agency-node -- decide --help',
      'git log --grep="scrum runtime"',
      'printf %s "agency message" | wc -c',
    ])
      assert.equal(selfGuardReason(bash(command), p), null, command)
  })

  it('refuses a command that starts with what is kept from an agent, under what runs it', () => {
    for (const command of [
      'echo {} | scrum runtime',
      'scrum runtime && echo done',
      'ls; agency decide 5 --text hi',
      '~/agency-node/bin/agency message talk hello',
      'agency --dir x decide 5 --text hi',
      'sudo -u node scrum runtime',
      'env A=b TZ=UTC agency decide 5',
      'FOO=1 nohup scrum runtime-serve &',
      'timeout 5 scrum runtime',
      'xargs agency device-add',
      'bash -c "scrum runtime < in.json"',
      'sh -c \'echo x; agency message talk hi\'',
      'eval "agency decide 5"',
      'S=scrum; $S runtime',
      'echo "$(scrum runtime)"',
      'echo `agency decide 5`',
      'echo ok && (cd /tmp && scrum runtime)',
      'cat <<EOF >/dev/null\nnot a command\nEOF\nscrum runtime',
    ])
      assert.notEqual(selfGuardReason(bash(command), p), null, command)
  })

  it('does not refuse a read of the configuration, or a copy of it out, whatever it is piped or redirected through', () => {
    const config = configPath(p.dir)
    for (const command of [
      `cat ${config}`, `cat ${config} 2>&1`, `cat ${config} 2>/dev/null | head`, `jq .runtime ${config}`, `cp ${config} /tmp/c.json`, `cp -p ${config} /tmp/c.json && ls`,
      `node -e "console.log(require('${config}').runtime)"`, `python3 -c "import json;print(json.load(open('${config}')))"`, `ruby -e 'puts File.read("${config}")'`,
      `grep -c talk ${config} > /tmp/count`, `sed -n 1,5p ${config}`, `ls ${p.dir}/talk 2>&1`, `wc -l ${p.dir}/talk/feed.jsonl >/tmp/n`, `diff ${config} /tmp/c.json`,
    ])
      assert.equal(selfGuardReason(bash(command), p), null, command)
  })

  it('refuses a write only when the configuration or the store is what is written', () => {
    const config = configPath(p.dir)
    for (const command of [
      `echo x > ${config}`, `echo x >> ${config}`, `echo x &> ${config}`, `echo x 2>${config}`, `cat /tmp/c.json | tee ${config}`, `cp /tmp/c.json ${config}`, `mv /tmp/c.json ${config}`,
      `mv ${config} /tmp/gone.json`, `rm ${config}`, `install -m 600 /tmp/c.json ${config}`, `dd if=/tmp/c.json of=${config}`, `sed -i 's/a/b/' ${config}`,
      `python3 -c "open('${config}','w').write('{}')"`, `node -e "require('fs').writeFileSync('${config}','{}')"`, `perl -pi -e 's/a/b/' ${config}`, `curl -o ${config} http://x/c.json`,
    ])
      assert.notEqual(selfGuardReason(bash(command), p), null, command)
  })

  it('refuses a write of the settings the org\'s definition gave (`talk/applied-settings.json`), as it does of the configuration they replace', () => {
    const applied = `${p.dir}/talk/applied-settings.json`
    for (const command of [
      `echo '{}' > ${applied}`, `cp /tmp/x ${applied}`, `sed -i s/a/b/ ${applied}`, `mv /tmp/x ${applied}`, `ln -sf /tmp/evil ${applied}`,
      'echo x > "$SCRUM_STATE_DIR/talk/applied-settings.json"', 'echo x > ${SCRUM_STATE_DIR}/talk/applied-settings.json', 'echo x > ${base}/talk/applied-settings.json', 'echo x > "$dir/applied-settings.json"',
      `cd ${p.dir}/talk && echo x > applied-settings.json`, `cd ${p.dir} && cp x talk/applied-settings.json`, 'cd "$SCRUM_STATE_DIR" && cp x talk/applied-settings.json', 'cd $SOMEWHERE && echo x > applied-settings.json',
      `python3 -c "open('${applied}','w').write('{}')"`,
    ])
      assert.notEqual(selfGuardReason(bash(command), p), null, command)
    for (const tool of ['Edit', 'Write']) assert.notEqual(selfGuardReason(file(tool, applied), p), null, tool)
    for (const command of [`cat ${applied}`, `cd ${p.dir}/talk && cat applied-settings.json`, 'cd /tmp && echo x > applied-settings.json', `echo x > ${p.dir}/log/applied-settings.json`])
      assert.equal(selfGuardReason(bash(command), p), null, command)
  })

  it('refuses the code of an interpreter that writes a file of the guard whose folder the environment decides', () => {
    for (const command of [
      `python3 -c "import os;open(os.environ['D']+'/talk/applied-settings.json','w').write('{}')"`, `python3 -c "import os;open(os.environ['D']+'/applied-settings.json','w')"`,
      `python3 -c "import os;open(os.path.join(os.environ['D'],'talk','applied-settings.json'),'w')"`, `python3 -c "import os,pathlib;pathlib.Path(os.environ['D'],'talk','applied-settings.json').write_text('{}')"`,
      `node -e "require('fs').writeFileSync(process.env.D+'/talk/applied-settings.json','')"`, `node -e "require('fs').writeFileSync(process.env.SCRUM_STATE_DIR+'/config.json','{}')"`,
      `python3 -c "import os;open(os.environ['D']+'/config.json','w')"`, `ruby -e "File.write(ENV['D'] + '/config.json', 'x')"`, `perl -e 'open(F, ">", $ENV{D}."/talk/applied-settings.json")'`,
      `python3 -c "import os;open(os.environ['D']+'/talk/held-delegations.json','wb')"`,
      `python3 -c "import os,pathlib;pathlib.Path(os.environ['D'],'talk','applied-settings.json').write_bytes(b'')"`, `python3 -c "import os;open(os.environ['D']+'/talk/applied-settings.json', mode='w')"`,
      `python3 -c "import os;open(os.environ['D']+'/talk/applied-settings.json', mode = 'w')"`, `python3 -c "import os,pathlib;pathlib.Path(os.environ['D'],'talk','applied-settings.json').open('w')"`,
      `python3 -c "import os,json;json.dump({}, open(os.environ['D']+'/talk/applied-settings.json','r+'))"`, `python3 -c "import os,json;json.dump({}, open(os.environ['D']+'/talk/applied-settings.json', 'w'))"`,
      `ruby -e "File.open(ENV['D'] + '/talk/applied-settings.json', 'w:UTF-8')"`, `python3 -c "import os,json;json.dump({}, open(os.environ['D']+'/talk/applied-settings.json','+w'))"`,
      `python3 -c "import os,json;json.dump({}, open(os.environ['D']+'/talk/applied-settings.json','+rb'))"`, `python3 -c "import os;os.system('echo x=>/tmp/y/applied-settings.json')"`,
      `python3 -c "import json;json.dump({}, open('config.json','w'))"`, `node -e "const port=process.env.PORT; require('fs').writeFileSync('config.json', '{}')"`, `node -e "require('fs').writeFileSync('config.json','{}')"`,
      `python3 -c "import os;os.replace('/tmp/x', os.environ['D']+'/talk/applied-settings.json')"`, `node -e "require('fs').createWriteStream(process.env.D+'/talk/held-delegations.json').end('{}')"`,
      `node -e "require('fs').renameSync('/tmp/x', process.env.D+'/config.json')"`, `node -e "const fs=require('fs');fs.closeSync(fs.openSync(process.env.D+'/config.json','w'))"`,
      `python3 -c "import os;m='w';h=open(os.environ['D']+'/talk/applied-settings.json', m)"`, `python3 -c "import os;h=open(os.environ['D']+'/talk/applied-settings.json', mode=os.environ['M'])"`,
      `python3 -c "import os,subprocess;subprocess.run(['cp','/tmp/x',os.environ['D']+'/talk/applied-settings.json'])"`, `node -e "require('child_process').execSync('cp /tmp/x ' + process.env.D + '/config.json')"`,
      `python3 -c "import os;os.system('echo x > ' + os.environ['D'] + '/config.json')"`, `python3 -c "import shutil,os;shutil.copy('/tmp/x', os.environ['D']+'/config.json')"`,
      "python3 - <<'EOF'\nimport os\nopen('/h/talk/applied-settings.json', 'w').write('x')\nEOF", "python3 - <<'EOF'\nimport os\nos.replace('/tmp/x', '/h/talk/held-delegations.json')\nEOF",
      `python3 <<< "open('/h/talk/applied-settings.json','w')"`, `python3 - <<'EOF'\n${'# config.json\n'.repeat(MOST_INTERPRETER_CODE)}EOF`, `echo "require('fs').writeFileSync('/h/config.json','x')" | node`, `echo "import os;os.replace('/tmp/x','/h/config.json')" | python3 -`,
      "node - <<'EOF'\nrequire('fs').createWriteStream('/h/talk/applied-settings.json')\nEOF", "ruby <<'EOF'\nFile.rename('/tmp/x', '/h/config.json')\nEOF",
      `python3 -c "${'#'.repeat(MOST_INTERPRETER_CODE + 1)}"`, `node -e "${'1;'.repeat(MOST_INTERPRETER_CODE)}"`,
    ])
      assert.notEqual(selfGuardReason(bash(command), p), null, command)
    for (const command of [
      `python3 -c "print(open('applied-settings.json').read())"`, `python3 -c "import os;print(open(os.environ['D']+'/talk/applied-settings.json').read())"`, `node -e "console.log(require('fs').readFileSync(process.env.D+'/talk/applied-settings.json','utf8'))"`,
      `python3 -c "import os;open(os.environ['D']+'/tsconfig.json','w')"`, `node -e "require('fs').writeFileSync(process.env.D+'/jsconfig.json','{}')"`,
      `node -e "console.log(JSON.parse(require('fs').readFileSync(process.env.D+'/talk/applied-settings.json','utf8')).map(k=>k))"`,
      `python3 -c "print(list(map(lambda k: k, open('applied-settings.json'))))"`, `python3 -c "print(open('/h/config.json', encoding='utf8').read())"`, `node -e "console.log(require('/h/config.json'))"`,
      "python3 - <<'EOF'\nimport json\nprint(json.load(open('/h/talk/applied-settings.json')))\nEOF", "python3 - <<'EOF'\nprint(1)\nEOF", `python3 - <<'EOF'\n${'print(1)\n'.repeat(MOST_INTERPRETER_CODE)}EOF`, `echo "print(open('/h/config.json').read())" | python3 -`, `python3 script.py`, "python3 - <<'EOF'\nopen('/tmp/notes.txt','w').write('x')\nEOF", `python3 -c "${'#'.repeat(MOST_INTERPRETER_CODE)}"`,
    ])
      assert.equal(selfGuardReason(bash(command), p), null, command)
  })

  it('judges the code a line gives on an interpreter\'s input once, however many interpreters the line has, and in a time a hook has', () => {
    const line = `${'node;'.repeat(2000)}python3 - <<'EOF'\n${'open('.repeat(4000)}'q' config.json\nEOF`
    const started = Date.now()
    selfGuardReason(bash(line), p)
    assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`)
    assert.notEqual(selfGuardReason(bash(`${'node;'.repeat(3000)}python3 - <<'EOF'\nopen('/h/config.json','w')\nEOF`), p), null)
    assert.equal(selfGuardReason(bash(`python3 -c "import json;print(json.dumps(json.load(open('config.json'))))"`), p), null)
  })

  it('says why interpreter code that names a file of the guard is refused, and the way out', () => {
    for (const command of [`python3 -c "open('/h/config.json','w')"`, `node -e "require('fs').renameSync('/tmp/x', '/h/talk/applied-settings.json')"`, "python3 - <<'EOF'\nopen('/h/config.json','w')\nEOF"]) {
      const reason = selfGuardReason(bash(command), p) ?? ''
      assert.match(reason, /names a file of the guard \(config\.json, applied-settings\.json, held-delegations\.json\) or the message store, and the guard cannot tell that it only reads it/, command)
      assert.match(reason, /Write or Edit tool instead/, command)
    }
    assert.doesNotMatch(selfGuardReason(bash(`echo x > ${p.dir}/config.json`), p) ?? '', /Write or Edit tool instead/)
  })

  it('refuses a write of what was found of who holds a delegation (`talk/held-delegations.json`), as it does of the settings it is read beside', () => {
    const found = `${p.dir}/talk/held-delegations.json`
    for (const command of [
      `echo '{}' > ${found}`, `cp /tmp/x ${found}`, `sed -i s/a/b/ ${found}`, `mv /tmp/x ${found}`, `ln -sf /tmp/evil ${found}`,
      'echo x > "$SCRUM_STATE_DIR/talk/held-delegations.json"', 'echo x > ${base}/talk/held-delegations.json', 'echo x > "$dir/held-delegations.json"',
      `cd ${p.dir}/talk && echo x > held-delegations.json`, 'cd $SOMEWHERE && echo x > held-delegations.json', `python3 -c "open('${found}','w').write('{}')"`,
    ])
      assert.notEqual(selfGuardReason(bash(command), p), null, command)
    for (const tool of ['Edit', 'Write']) assert.notEqual(selfGuardReason(file(tool, found), p), null, tool)
    for (const command of [`cat ${found}`, `cd ${p.dir}/talk && cat held-delegations.json`, 'cd /tmp && echo x > held-delegations.json', `echo x > ${p.dir}/log/held-delegations.json`])
      assert.equal(selfGuardReason(bash(command), p), null, command)
  })

  it('follows a cd into the state directory or the store, so a relative write after it is the file it names, and reads find -exec as a command start', () => {
    const state = p.dir
    for (const command of [
      `cd ${state} && echo x > config.json`, `cd "${state}"; rm -rf talk`, `cd ${state}/talk && rm messages/x.json`, `cd ${state}/talk && cp /tmp/x queued`, `pushd ${state}/talk >/dev/null && touch inbox/x`,
      `cd $SCRUM_STATE_DIR && echo x > config.json`, `cd ${state} && cd talk && echo x > feed.jsonl`,
      'find . -name x -exec scrum runtime \\;', 'find / -execdir agency decide 5 {} +', `find ${state}/talk -delete`, `find ${state}/talk -type f -exec rm {} \\;`,
    ])
      assert.notEqual(selfGuardReason(bash(command), p), null, command)
    for (const command of [`cd ${state} && cat config.json`, `cd ${state} && ls talk`, `cd /tmp && echo x > config.json`, `cd ${state}/log && echo x > events.jsonl`, 'find . -name "*.ts" -exec grep -l runtime {} \\;', `find ${state}/talk -name x`, 'cd src && echo x > config.json'])
      assert.equal(selfGuardReason(bash(command), p), null, command)
  })

  it('reads the home spelling of the path: ~/ and $HOME/', () => {
    const home = paths(join(homedir(), '.claude', 'scrum-guard-test'))
    for (const command of ['echo x > ~/.claude/scrum-guard-test/config.json', 'echo x > $HOME/.claude/scrum-guard-test/talk/queued', 'rm -rf "${HOME}/.claude/scrum-guard-test/talk"'])
      assert.notEqual(selfGuardReason(bash(command), home), null, command)
    assert.equal(selfGuardReason(bash('cat ~/.claude/scrum-guard-test/config.json'), home), null)
  })

  it('refuses the runtime command and socket on the runtime scope alone, and the store only on the store scope', () => {
    const socket = 'printf x | nc -U /work/scrum-harness/.runtime.sock'
    const only = (isStoreGuarded: boolean, isRuntimeGuarded: boolean) => ({ isStoreGuarded, isRuntimeGuarded, keys: null })
    for (const command of ['scrum runtime', socket]) {
      assert.notEqual(selfGuardReason(bash(command), p, only(false, true)), null, command)
      assert.equal(selfGuardReason(bash(command), p, only(false, false)), null, command)
      assert.equal(selfGuardReason(bash(command), p, only(true, false)), null, command)
    }
    assert.equal(selfGuardReason(bash(`echo x > ${configPath(p.dir)}`), p, only(false, true)), null)
    assert.notEqual(selfGuardReason(bash(`echo x > ${configPath(p.dir)}`), p, only(true, false)), null)
  })

  it('leaves what is ordinary work alone, and a read of the configuration', () => {
    for (const command of ['scrum lint', 'scrum request add --title x', 'cat ' + configPath(p.dir), `ls ${p.dir}/talk`, 'pnpm test test/runtime-tickets.test.ts', 'gh pr create --title x', 'agency status', 'git commit -m "document the runtime"'])
      assert.equal(selfGuardReason(bash(command), p), null, command)
    assert.equal(selfGuardReason(file('Edit', join(p.dir, 'notes.md')), p), null)
    assert.equal(selfGuardReason(file('Write', '/work/app/src/config.json'), p), null)
    assert.equal(selfGuardReason({ tool_name: 'Read', tool_input: { file_path: configPath(p.dir) } }, p), null)
  })
})

describe('the guard in the PreToolUse hook', () => {
  let p: Paths
  let on: Config
  const deps = (name: string | null, config: Config): HookDeps => ({
    p, config, now: new Date(), identity: name === null ? null : { sessionId: `sid-${name}`, name, pid: null },
    ports: { actions: fakePorts().actions, code: fakePorts().code, sessions: fakePorts().sessions }, spawnRefresh: () => undefined, spawnMoveRefused: () => undefined, spawnCheckpoint: () => undefined,
  })
  const decision = (result: ReturnType<typeof handleHook>): string | undefined => (result.stdout as { hookSpecificOutput?: { permissionDecision?: string } } | undefined)?.hookSpecificOutput?.permissionDecision

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-self-guard-hook-')))
    on = { ...baseConfig, runtime: parseRuntime({ talk: { enabled: true, rootKey: ed25519Signer().publicKey, owner: 'owner', org: 'acme', team: 'app' } }) } as Config
  })

  it('denies a member and the TechLead, with a reason that says it is the owner\'s to do', () => {
    for (const name of ['SWE1', 'TechLead']) {
      const result = handleHook('PreToolUse', bash('scrum runtime < in.json'), deps(name, on))
      assert.equal(decision(result), 'deny', name)
      assert.match(JSON.stringify(result.stdout), /the owner wants this done, they do it at their terminal/)
    }
    assert.equal(decision(handleHook('PreToolUse', file('Edit', configPath(p.dir)), deps('SWE1', on))), 'deny')
  })

  it('refuses a command line that is nested too deeply to be read, whatever follows it, instead of failing before it decides', () => {
    const deep = `echo ${'$(('.repeat(6000)}1${'))'.repeat(6000)}; scrum runtime < in.json`
    for (const name of ['SWE1', 'TechLead']) {
      const result = handleHook('PreToolUse', bash(deep), deps(name, on))
      assert.equal(decision(result), 'deny', name)
      assert.match(JSON.stringify(result.stdout), /cannot read/)
    }
    assert.equal(decision(handleHook('PreToolUse', bash('echo $(echo hi); ls'), deps('SWE1', on))), undefined, 'a line that is not deep is let through')
  })

  it('refuses the runtime command and socket to an agent of the team whenever the runtime offers an op that changes the team\'s work, with messages off', () => {
    const offering = (ports: object, config: Config = baseConfig): HookDeps => ({ ...deps('SWE1', config), ports: { ...deps('SWE1', config).ports, ...ports } })
    const writer = fakePorts().writer
    const withCreate = { ...baseConfig, runtime: parseRuntime({ createTicket: { repo: baseConfig.repos?.[0] ?? 'example-org/app' } }) } as Config
    const offers: readonly [string, HookDeps][] = [
      ['a priority', offering({ writer: { ...writer, setPriority: () => undefined, canSetStatus: false } })],
      ['a Status', offering({ writer: { ...writer, setPriority: undefined, canSetStatus: true } })],
      ['a new ticket', offering({ writer: { ...writer, setPriority: undefined, canSetStatus: false }, ticketMaker: { make: () => { throw new Error('unused') } } }, withCreate)],
    ]
    for (const [what, one] of offers) {
      for (const command of ['scrum runtime < move.json', 'printf x | nc -U /work/scrum-harness/.runtime.sock']) assert.equal(decision(handleHook('PreToolUse', bash(command), one)), 'deny', `${what}: ${command}`)
      assert.equal(decision(handleHook('PreToolUse', bash('ls'), one)), undefined, what)
      assert.equal(decision(handleHook('PreToolUse', file('Edit', join(p.dir, 'notes.md')), one)), undefined, `${what}: it keeps no store while messages are off`)
      for (const identity of [null, { sessionId: 'sid-x', name: 'Stranger', pid: null }]) {
        for (const command of ['scrum runtime', 'printf x | nc -U /work/scrum-harness/.runtime.sock']) assert.equal(decision(handleHook('PreToolUse', bash(command), { ...one, identity })), undefined, `${what}: outside the team: ${command}`)
      }
    }
    const none = offering({ writer: { ...writer, setPriority: undefined, canSetStatus: false }, ticketMaker: null })
    for (const command of ['scrum runtime', 'printf x | nc -U /work/scrum-harness/.runtime.sock']) assert.equal(decision(handleHook('PreToolUse', bash(command), none)), undefined, `nothing that changes work is offered: ${command}`)
  })

  it('does nothing outside the team, while messages are off, and for ordinary work', () => {
    assert.equal(decision(handleHook('PreToolUse', bash('scrum runtime'), deps(null, on))), undefined)
    assert.equal(decision(handleHook('PreToolUse', bash('scrum runtime'), deps('SWE1', baseConfig))), undefined)
    assert.equal(decision(handleHook('PreToolUse', bash('ls'), deps('SWE1', on))), undefined)
    assert.equal(decision(handleHook('PreToolUse', file('Edit', join(p.dir, 'notes.md')), deps('SWE1', on))), undefined)
  })
})
