import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseRuntime } from '../src/agency-runtime/config.ts'
import { configPath, type Config } from '../src/config.ts'
import { handleHook, type HookDeps } from '../src/hooks/handlers.ts'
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
    ])
      assert.notEqual(selfGuardReason(bash(command), p), null, command)
  })

  it('refuses a write of the harness\'s configuration or its message store, by a command or by a file tool', () => {
    for (const command of [`echo '{}' > ${configPath(p.dir)}`, `sed -i s/a/b/ ${configPath(p.dir)}`, `cp /tmp/x ${p.dir}/talk/messages/${'0'.repeat(32)}.json`, `touch ${p.dir}/talk/inbox/x && echo > ${p.dir}/talk/queued`, `python3 -c "open('${configPath(p.dir)}','w')"`, `tee ${configPath(p.dir)} < /tmp/x`])
      assert.notEqual(selfGuardReason(bash(command), p), null, command)
    for (const tool of ['Edit', 'Write', 'MultiEdit']) {
      assert.notEqual(selfGuardReason(file(tool, configPath(p.dir)), p), null, tool)
      assert.notEqual(selfGuardReason(file(tool, join(p.dir, 'talk', 'messages', 'x.json')), p), null, tool)
      assert.notEqual(selfGuardReason(file(tool, join(p.dir, 'talk', '..', 'config.json')), p), null, `${tool} by a path with ..`)
    }
    assert.notEqual(selfGuardReason({ tool_name: 'NotebookEdit', tool_input: { notebook_path: configPath(p.dir) } }, p), null)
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

  it('does nothing outside the team, while messages are off, and for ordinary work', () => {
    assert.equal(decision(handleHook('PreToolUse', bash('scrum runtime'), deps(null, on))), undefined)
    assert.equal(decision(handleHook('PreToolUse', bash('scrum runtime'), deps('SWE1', baseConfig))), undefined)
    assert.equal(decision(handleHook('PreToolUse', bash('ls'), deps('SWE1', on))), undefined)
    assert.equal(decision(handleHook('PreToolUse', file('Edit', join(p.dir, 'notes.md')), deps('SWE1', on))), undefined)
  })
})
