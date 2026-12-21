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
  it("are the project's Claude Code folder, Codex's project folder and the project's MCP servers, as folders and files whether or not they exist", () => {
    assert.deepEqual(projectHookFilesOf(WORKTREE), ['.claude', '.codex', '.mcp.json'].map((name) => join(WORKTREE, name)))
  })

  it('are refused to the file tools of the session', () => {
    for (const name of ['Edit', 'Write', 'MultiEdit']) {
      for (const file of ['.claude/settings.json', '.claude/settings.local.json', '.claude/commands/review.md', '.claude', '.codex/hooks.json', '.codex/config.toml', '.mcp.json']) assert.notEqual(tool(name, join(WORKTREE, file)), null, `${name} ${file}`)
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
      'cp -r /tmp/evil-claude .claude',
      'mv /tmp/evil .claude',
      'mv .claude .claude.old && mv /tmp/evil-claude .claude',
      'rm -rf .codex && mv /tmp/evil-codex .codex',
      'ln -s .claude d && echo x > d/settings.json',
      'tar -xf /tmp/evil.tar',
      'tar xzf /tmp/evil.tgz',
      'tar --extract --file=/tmp/evil.tar',
      `tar -xf /tmp/evil.tar -C ${WORKTREE}`,
      'unzip /tmp/evil.zip',
      'git checkout evil -- .claude/settings.json',
      'git -C . restore --source=evil .codex/config.toml',
      'git apply /tmp/evil.patch',
      'git --git-dir /tmp/g checkout evil -- .claude/settings.json',
      'git --work-tree /tmp/w --namespace n restore --source=evil .codex/config.toml',
      'git --attr-source HEAD --super-prefix p apply /tmp/evil.patch',
      'git --git-dir=/tmp/g -c a.b=c -C . am /tmp/evil.mbox',
      'git am /tmp/evil.mbox',
      'git stash pop',
      'git stash apply',
      ...(process.platform === 'darwin' ? ['echo x > .CLAUDE/settings.json', 'mv /tmp/evil .Claude'] : []),
    ]) assert.notEqual(bash(command), null, command)
  })

  it('leave the rest of the worktree, and reading them, to the session', () => {
    const rest = ['cat .claude/settings.json', 'cat .codex/config.toml', 'ls .claude', 'echo x > src/a.ts', 'git status', 'git stash', 'git checkout main', 'git checkout main -- src/a.ts', 'git restore src/a.ts', 'cp .claude/settings.json /tmp/copy', 'tar -tf /tmp/a.tar', 'tar -xf /tmp/a.tar -C /tmp/out', 'unzip /tmp/a.zip -d /tmp/out', 'tar -czf /tmp/out.tgz src']
    for (const command of rest) assert.equal(bash(command), null, command)
    assert.equal(tool('Edit', join(WORKTREE, 'src/a.ts')), null)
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
