import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'
import { deniedToolsOf, keptPathsOf, projectHookFilesOf } from '../src/tickets/key-scope.ts'

const WORKTREE = join(mkdtempSync(join(tmpdir(), 'scrum-project-')), 'app-42')
const p = paths(mkdtempSync(join(tmpdir(), 'scrum-project-state-')))
const project = { root: WORKTREE, files: projectHookFilesOf(WORKTREE) }
const bash = (command: string) => selfGuardReason({ tool_name: 'Bash', tool_input: { command } }, p, { isStoreGuarded: false, keys: null, project })
const tool = (name: string, path: string) => selfGuardReason({ tool_name: name, tool_input: { file_path: path } }, p, { isStoreGuarded: false, keys: null, project })

describe("the files of a ticket session's worktree that run code the next time a session starts there", () => {
  it("are the project's Claude Code settings, Codex's project folder and the project's MCP servers", () => {
    assert.deepEqual(projectHookFilesOf(WORKTREE), ['.claude/settings.json', '.claude/settings.local.json', '.codex', '.mcp.json'].map((name) => join(WORKTREE, name)))
  })

  it('are refused to the file tools of the session', () => {
    for (const name of ['Edit', 'Write', 'MultiEdit']) {
      for (const file of ['.claude/settings.json', '.claude/settings.local.json', '.codex/hooks.json', '.codex/config.toml', '.mcp.json']) assert.notEqual(tool(name, join(WORKTREE, file)), null, `${name} ${file}`)
    }
  })

  it('are refused to a command that writes them, in the forms the guard reads, from the worktree or after a cd', () => {
    for (const command of [
      `echo '{}' > ${WORKTREE}/.claude/settings.json`,
      'echo "{}" > .claude/settings.local.json',
      'mkdir .codex && echo x > .codex/hooks.json',
      'cp /tmp/hooks.json .codex/hooks.json',
      'tee .mcp.json < /tmp/x',
      `mv /tmp/x ${WORKTREE}/.mcp.json`,
      `cd ${WORKTREE}/.codex && touch config.toml`,
      `cd ${WORKTREE} && sed -i s/a/b/ .claude/settings.json`,
      `python3 -c "open('${WORKTREE}/.mcp.json','w').write('{}')"`,
      'bash -c "echo x > .claude/settings.json"',
    ]) assert.notEqual(bash(command), null, command)
  })

  it('leave the rest of the worktree, and reading them, to the session', () => {
    for (const command of ['cat .claude/settings.json', 'cat .codex/config.toml', 'ls .claude', 'echo x > src/a.ts', `echo x > ${WORKTREE}/.claude/commands/review.md`, 'git status', 'cp .claude/settings.json /tmp/copy']) assert.equal(bash(command), null, command)
    assert.equal(tool('Edit', join(WORKTREE, 'src/a.ts')), null)
    assert.equal(tool('Edit', join(WORKTREE, '.claude/commands/review.md')), null)
    assert.equal(tool('Read', join(WORKTREE, '.claude/settings.json')), null)
  })

  it('touch no session that has no worktree to keep', () => {
    assert.equal(selfGuardReason({ tool_name: 'Edit', tool_input: { file_path: join(WORKTREE, '.mcp.json') } }, p, { isStoreGuarded: false, keys: null }), null)
  })

  it('are in the Claude Code rules and in the Codex read-only paths of the session', () => {
    const scope = { dirs: [], launchers: [] }
    const files = projectHookFilesOf(WORKTREE)
    const denied = deniedToolsOf(scope, undefined, files)
    for (const file of files) assert.ok(denied.includes(`Edit(/${file})`) && denied.includes(`Edit(/${file}/**)`), file)
    assert.deepEqual(keptPathsOf(scope, undefined, files).readOnly, files)
    assert.deepEqual(deniedToolsOf(scope).filter((rule) => rule.includes(WORKTREE)), [])
  })
})
