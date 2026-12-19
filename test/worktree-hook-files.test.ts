import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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

/** The project hook files that differ from the common ancestor of the worktree and the commit `base` names (what GitHub says `main` is). */
const changed = (dir: string, base = 'main') => gitWorktrees(realRun).changedFrom(dir, git(dir, 'rev-parse', base).trim(), NAMES)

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

  it('cannot be told when the commit is not there or shares no history with the worktree, and then say so, not that there is none', () => {
    const { dir } = worktreeOf()
    assert.equal(gitWorktrees(realRun).changedFrom(dir, '0'.repeat(40), NAMES), null)
    const other = worktreeOf().clone
    git(other, 'commit', '-q', '--amend', '-m', 'another root')
    git(dir, 'fetch', '-q', other, 'main')
    assert.equal(gitWorktrees(realRun).changedFrom(dir, git(dir, 'rev-parse', 'FETCH_HEAD').trim(), NAMES), null, 'a commit of unrelated history has no common ancestor')
  })

  it('compare with the common ancestor, so a base that moved on does not count against a worktree that was made before', () => {
    const { dir, clone } = worktreeOf({ '.mcp.json': 'v1\n' })
    put(clone, '.mcp.json', 'v2\n')
    git(clone, 'add', '-A')
    git(clone, 'commit', '-q', '-m', 'main moves on')
    assert.deepEqual(changed(dir, 'main'), [], 'the worktree has the file as it was when it was made, and main has changed it since')
    put(dir, '.mcp.json', 'v3\n')
    assert.deepEqual(changed(dir, 'main'), ['.mcp.json'])
    git(dir, 'checkout', '-q', '--', '.mcp.json')
    git(dir, 'merge', '-q', 'main')
    assert.deepEqual(changed(dir, 'main'), [], 'merged in, it is main\'s file')
  })

  it('are still listed when the session moves the clone\'s refs to a commit that holds them, because the commit compared with is the one GitHub named', () => {
    for (const hasRemote of [false, true]) {
      const { dir, clone } = worktreeOf()
      if (hasRemote) {
        const remote = join(mkdtempSync(join(tmpdir(), 'scrum-hookfiles-remote-')), 'remote.git')
        execFileSync('git', ['clone', '-q', '--bare', clone, remote])
        git(clone, 'remote', 'add', 'origin', remote)
        git(clone, 'fetch', '-q', 'origin')
      }
      const named = git(clone, 'rev-parse', 'main').trim()
      put(dir, '.claude/settings.json', '{"hooks":{}}')
      git(dir, 'add', '-A')
      git(dir, 'commit', '-q', '-m', 'hook')
      git(dir, 'update-ref', 'refs/heads/main', 'HEAD')
      if (hasRemote) git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
      assert.deepEqual(changed(dir), [], `${hasRemote ? 'with' : 'without'} a remote: a ref the session moved now names the planted commit`)
      assert.deepEqual(gitWorktrees(realRun).changedFrom(dir, named, NAMES), ['.claude/settings.json'], 'the commit GitHub named does not')
    }
  })

  it('makes the worktree of another ticket from the commit GitHub named, whatever a session did to the clone\'s refs and remote', () => {
    const { dir, clone } = worktreeOf()
    const named = git(clone, 'rev-parse', 'main').trim()
    put(dir, '.claude/settings.json', '{"hooks":{}}')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'hook')
    const remote = join(mkdtempSync(join(tmpdir(), 'scrum-hookfiles-remote-')), 'remote.git')
    execFileSync('git', ['clone', '-q', '--bare', clone, remote])
    git(clone, 'remote', 'add', 'origin', remote)
    git(clone, 'fetch', '-q', 'origin')
    git(dir, 'update-ref', 'refs/heads/main', 'HEAD')
    git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    git(clone, 'config', 'remote.origin.url', join(remote, 'does-not-exist'))
    const worktrees = gitWorktrees(realRun)
    const next = join(dir, '..', 'app-2')
    worktrees.add({ repoPath: clone, dir: next, branch: 'ticket/app-2', base: 'main', startAt: named })
    assert.equal(git(next, 'rev-parse', 'HEAD').trim(), named)
    assert.deepEqual(worktrees.changedFrom(next, named, NAMES), [])
    const without = join(dir, '..', 'app-3')
    worktrees.add({ repoPath: clone, dir: without, branch: 'ticket/app-3', base: 'main' })
    assert.deepEqual(worktrees.changedFrom(without, named, NAMES), ['.claude/settings.json'], 'made from the ref by name, the worktree is made over the planted commit, and the comparison finds it')
  })
})

describe('what a session writes into the clone\'s object store to make git read another commit', () => {
  /** A commit with the hook file, a child of the base. */
  const planted = (dir: string): string => {
    put(dir, '.claude/settings.json', '{"hooks":{}}')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'hook')
    return git(dir, 'rev-parse', 'HEAD').trim()
  }

  it('does not make a replacement ref stand for the commit GitHub named, at the next start or at the first start of another ticket', () => {
    const { dir, clone } = worktreeOf()
    const named = git(clone, 'rev-parse', 'main').trim()
    const evil = planted(dir)
    git(dir, 'replace', '-f', named, evil)
    assert.equal(git(dir, 'ls-tree', '-r', '--name-only', named).includes('.claude/settings.json'), true, 'git as it is by default does read the replacement')
    assert.deepEqual(gitWorktrees(realRun).changedFrom(dir, named, NAMES), ['.claude/settings.json'], 'the next start finds the file')
    const next = join(dir, '..', 'app-2')
    gitWorktrees(realRun).add({ repoPath: clone, dir: next, branch: 'ticket/app-2', base: 'main', startAt: named })
    assert.equal(existsSync(join(next, '.claude')), false, 'another ticket\'s worktree is made from the commit itself')
    assert.deepEqual(gitWorktrees(realRun).changedFrom(next, named, NAMES), [])
  })

  it('does not make info/grafts give the commit GitHub named a parent of the session\'s choosing', () => {
    const { dir, clone } = worktreeOf()
    const named = git(clone, 'rev-parse', 'main').trim()
    git(dir, 'checkout', '-q', '--orphan', 'unrelated')
    git(dir, 'rm', '-rfq', '.')
    const root = planted(dir)
    put(dir, 'b.txt', 'b')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'on top')
    writeFileSync(join(clone, '.git', 'info', 'grafts'), `${named} ${root}\n`)
    assert.equal(git(dir, 'merge-base', 'HEAD', named).trim(), root, 'git as it is by default takes the planted root for the common ancestor')
    assert.equal(gitWorktrees(realRun).changedFrom(dir, named, NAMES), null, 'the histories share nothing, so there is nothing to compare with')
  })
})

describe('fetching the commit GitHub named', () => {
  const sha = 'e'.repeat(40)
  const runner = (has: readonly boolean[], fetched = 0) => {
    const calls: string[][] = []
    const answers = [...has]
    const run = (_command: string, args: readonly string[]) => {
      calls.push([...args])
      if (args.includes('cat-file')) return { status: answers.shift() === true ? 0 : 1, stdout: '', stderr: '' }
      return { status: fetched, stdout: '', stderr: '' }
    }
    return { run, calls }
  }

  it('fetches nothing when the clone has the commit, since a commit is its hash', () => {
    const { run, calls } = runner([true])
    assert.equal(gitWorktrees(run).fetchCommit('/clone', 'acme/app', sha), true)
    assert.equal(calls.some((call) => call.includes('fetch')), false)
  })

  it('fetches it by the repository\'s own https address, never from a remote of the clone, and is true only when it is there after', () => {
    const { run, calls } = runner([false, true])
    assert.equal(gitWorktrees(run).fetchCommit('/clone', 'acme/app', sha), true)
    assert.deepEqual(calls.find((call) => call.includes('fetch'))?.slice(-6), ['-C', '/clone', 'fetch', '--no-tags', '--quiet', 'https://github.com/acme/app.git', sha].slice(-6))
    assert.equal(calls.some((call) => call.includes('origin')), false)
    assert.equal(gitWorktrees(runner([false], 1).run).fetchCommit('/clone', 'acme/app', sha), false)
    assert.equal(gitWorktrees(runner([false, false]).run).fetchCommit('/clone', 'acme/app', sha), false)
  })

  it('does not run git for a commit or a repository that does not look like one', () => {
    for (const [repo, commit] of [['acme/app', 'main'], ['acme/app', sha.slice(1)], ['acme app', sha], ['../x', sha], ['-C/x', sha], ['acme/app/extra', sha]]) {
      const { run, calls } = runner([true])
      assert.equal(gitWorktrees(run).fetchCommit('/clone', repo as string, commit as string), false, `${repo} ${commit}`)
      assert.deepEqual(calls, [])
    }
  })
})
