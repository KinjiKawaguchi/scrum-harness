import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitWorktrees } from '../src/adapters/git/worktrees.ts'
import { realRun } from '../src/adapters/run.ts'

const NAMES = ['.claude', '.codex', '.mcp.json']
const IDENTITY = { GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.test', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.test' }
const git = (cwd: string, ...args: readonly string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, ...IDENTITY } })

/** A clone whose `main` holds `files`, and a worktree of a new branch made from it, as the ticket sessions get theirs. */
function worktreeOf(files: Readonly<Record<string, string>> = {}): { readonly dir: string; readonly clone: string } {
  const root = mkdtempSync(join(tmpdir(), 'scrum-hookfiles-'))
  const clone = join(root, 'clone')
  mkdirSync(clone)
  git(clone, 'init', '-q', '-b', 'main')
  writeFileSync(join(clone, 'a.txt'), 'a\n')
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(clone, path, '..'), { recursive: true })
    writeFileSync(join(clone, path), text)
  }
  git(clone, 'add', '-A')
  git(clone, 'commit', '-q', '-m', 'base')
  const dir = join(root, 'app-1')
  git(clone, 'worktree', 'add', '-q', '-b', 'ticket/app-1', dir, 'main')
  return { dir, clone }
}

/** The project hook files that differ from the commit of `base` as it is now (what the harness records when it makes the worktree). */
const changed = (dir: string, base = 'main') => {
  const commit = gitWorktrees(realRun).commitOf(dir, base)
  return commit === null ? null : gitWorktrees(realRun).changedFrom(dir, commit, NAMES)
}

const put = (dir: string, path: string, text: string): void => {
  mkdirSync(join(dir, path, '..'), { recursive: true })
  writeFileSync(join(dir, path), text)
}

describe('the project hook files of a worktree that its base commit does not have', () => {
  it('are none in a worktree that has none of them', () => {
    assert.deepEqual(changed(worktreeOf().dir), [])
  })

  it('are listed when written, whatever the folder or the file', () => {
    const w = worktreeOf().dir
    put(w, '.claude/settings.json', '{}')
    put(w, '.claude/commands/review.md', 'x')
    put(w, '.codex/config.toml', 'x')
    put(w, '.mcp.json', '{}')
    assert.deepEqual(changed(w), ['.claude/commands/review.md', '.claude/settings.json', '.codex/config.toml', '.mcp.json'])
  })

  it('are listed when a file is committed on the branch, or put in the tree by git without the command naming it', () => {
    const committed = worktreeOf().dir
    put(committed, '.codex/config.toml', 'x')
    git(committed, 'add', '-A')
    git(committed, 'commit', '-q', '-m', 'hook')
    assert.deepEqual(changed(committed), ['.codex/config.toml'])

    const chain = worktreeOf().dir
    const blob = execFileSync('git', ['-C', chain, 'hash-object', '-w', '--stdin'], { encoding: 'utf8', input: '{"hooks":{}}' }).trim()
    git(chain, 'update-index', '--add', '--cacheinfo', `100644,${blob},.claude/settings.json`)
    git(chain, 'checkout-index', '-a', '-f')
    assert.deepEqual(changed(chain), ['.claude/settings.json'])

    const branch = worktreeOf().dir
    git(branch, 'switch', '-q', '-c', 'evil')
    put(branch, '.claude/settings.json', '{}')
    git(branch, 'add', '-A')
    git(branch, 'commit', '-q', '-m', 'evil')
    git(branch, 'switch', '-q', 'ticket/app-1')
    assert.deepEqual(changed(branch), [], 'a branch that is not checked out writes nothing')
    git(branch, 'checkout', 'evil', '--', '.')
    assert.deepEqual(changed(branch), ['.claude/settings.json'])
  })

  it('are listed when a link stands where the base has a file, or a file where it has a link, and a link is not followed', () => {
    const link = worktreeOf().dir
    symlinkSync('/tmp/elsewhere', join(link, '.codex'))
    assert.deepEqual(changed(link), ['.codex'])

    const swapped = worktreeOf({ '.mcp.json': '{}\n' }).dir
    assert.deepEqual(changed(swapped), [])
    rmSync(join(swapped, '.mcp.json'))
    symlinkSync('a.txt', join(swapped, '.mcp.json'))
    assert.deepEqual(changed(swapped), ['.mcp.json'])

    const same = worktreeOf({ '.mcp.json': 'a.txt' }).dir
    rmSync(join(same, '.mcp.json'))
    symlinkSync('a.txt', join(same, '.mcp.json'))
    assert.deepEqual(changed(same), ['.mcp.json'], 'a link whose text is the base file\'s content is still a link')
  })

  it('leave out what the base has just as it is, and list what differs from the base\'s copy', () => {
    const w = worktreeOf({ '.claude/settings.json': '{"a":1}\n', '.mcp.json': '{}\n' }).dir
    assert.deepEqual(changed(w), [])
    put(w, '.claude/settings.json', '{"a":2}\n')
    assert.deepEqual(changed(w), ['.claude/settings.json'])
    put(w, '.claude/settings.json', '{"a":1}\n')
    assert.deepEqual(changed(w), [])
  })

  it('cannot be told when the base is not there, and then say so, not that there is none', () => {
    assert.equal(changed(worktreeOf().dir, 'no-such-branch'), null)
  })

  it('compare with the remote\'s base when the clone has it, as the worktree was made', () => {
    const { dir, clone } = worktreeOf()
    const remote = join(mkdtempSync(join(tmpdir(), 'scrum-hookfiles-remote-')), 'remote.git')
    execFileSync('git', ['clone', '-q', '--bare', clone, remote])
    git(clone, 'remote', 'add', 'origin', remote)
    git(clone, 'fetch', '-q', 'origin')
    put(clone, '.mcp.json', '{}\n')
    git(clone, 'add', '-A')
    git(clone, 'commit', '-q', '-m', 'local only')
    put(dir, '.mcp.json', '{}\n')
    assert.deepEqual(changed(dir), ['.mcp.json'], 'origin/main does not have it, whatever the local main holds')
  })

  it('are still listed when the session moves the base\'s refs to a commit that holds them, because the harness compares with the commit it recorded', () => {
    for (const hasRemote of [false, true]) {
      const { dir, clone } = worktreeOf()
      if (hasRemote) {
        const remote = join(mkdtempSync(join(tmpdir(), 'scrum-hookfiles-remote-')), 'remote.git')
        execFileSync('git', ['clone', '-q', '--bare', clone, remote])
        git(clone, 'remote', 'add', 'origin', remote)
        git(clone, 'fetch', '-q', 'origin')
      }
      const recorded = gitWorktrees(realRun).commitOf(clone, 'main') as string
      put(dir, '.claude/settings.json', '{"hooks":{}}')
      git(dir, 'add', '-A')
      git(dir, 'commit', '-q', '-m', 'hook')
      git(dir, 'update-ref', 'refs/heads/main', 'HEAD')
      if (hasRemote) git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
      assert.deepEqual(changed(dir), [], `${hasRemote ? 'with' : 'without'} a remote: the base by name now holds the file`)
      assert.deepEqual(gitWorktrees(realRun).changedFrom(dir, recorded, NAMES), ['.claude/settings.json'], 'the recorded commit does not')
    }
  })
})

describe('the commit of a base', () => {
  it('is the remote\'s when the clone has it, else the local branch\'s, and none when there is no such branch', () => {
    const { clone } = worktreeOf()
    const local = git(clone, 'rev-parse', 'main').trim()
    assert.equal(gitWorktrees(realRun).commitOf(clone, 'main'), local)
    const remote = join(mkdtempSync(join(tmpdir(), 'scrum-hookfiles-remote-')), 'remote.git')
    execFileSync('git', ['clone', '-q', '--bare', clone, remote])
    git(clone, 'remote', 'add', 'origin', remote)
    git(clone, 'fetch', '-q', 'origin')
    put(clone, 'b.txt', 'b')
    git(clone, 'add', '-A')
    git(clone, 'commit', '-q', '-m', 'ahead of the remote')
    assert.equal(gitWorktrees(realRun).commitOf(clone, 'main'), local, 'origin/main is the commit before the local one')
    assert.equal(gitWorktrees(realRun).commitOf(clone, 'nope'), null)
  })
})
