import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitWorktrees } from '../src/adapters/git/worktrees.ts'
import { realRun, type Run } from '../src/adapters/run.ts'

const NAMES = ['.claude', '.codex', '.mcp.json']
const IDENTITY = { GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.test', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.test' }
const git = (cwd: string, ...args: readonly string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, ...IDENTITY } })

type Clone = { readonly root: string; readonly clone: string; readonly dir: string; readonly marker: string; readonly sha: string }

/** A clone with one worktree, and the path of a file that a program run by git would create. */
function cloneWithWorktree(): Clone {
  const root = mkdtempSync(join(tmpdir(), 'scrum-hardened-'))
  const clone = join(root, 'clone')
  mkdirSync(clone)
  git(clone, 'init', '-q', '-b', 'main')
  writeFileSync(join(clone, 'a.txt'), 'a\n')
  git(clone, 'add', '-A')
  git(clone, 'commit', '-q', '-m', 'base')
  const dir = join(root, 'app-1')
  git(clone, 'worktree', 'add', '-q', '-b', 'ticket/app-1', dir, 'main')
  return { root, clone, dir, marker: join(root, 'ran'), sha: git(clone, 'rev-parse', 'main').trim() }
}

/** A script that records that it ran. */
function script(root: string, marker: string, name: string): string {
  const path = join(root, name)
  writeFileSync(path, `#!/bin/sh\necho ran > '${marker}'\n`)
  chmodSync(path, 0o755)
  return path
}

/** Every call of the harness's own git in a clone, with the answers they give. */
function allCalls(c: Clone, run: Run = realRun) {
  const worktrees = gitWorktrees(run)
  return {
    state: worktrees.state(c.dir),
    changed: worktrees.changedFrom(c.dir, c.sha, NAMES),
    fetched: worktrees.fetchCommit(c.clone, 'acme/app', c.sha),
    kept: worktrees.removeMergedBranch(c.clone, 'ticket/app-1', c.sha),
    added: (() => {
      try {
        worktrees.add({ repoPath: c.clone, dir: join(c.root, 'app-2'), branch: 'ticket/app-2', base: 'main', startAt: c.sha })
        return 'added'
      } catch (error) {
        return (error as Error).message
      }
    })(),
    removed: (() => {
      try {
        worktrees.remove(c.clone, join(c.root, 'app-2'))
        return 'removed'
      } catch (error) {
        return (error as Error).message
      }
    })(),
  }
}

describe('the harness\'s own git in a ticket clone', () => {
  it('runs no program that a session set in the clone\'s configuration or hooks, and still works', () => {
    const c = cloneWithWorktree()
    const hook = script(c.root, c.marker, 'hook.sh')
    mkdirSync(join(c.clone, '.git', 'hooks'), { recursive: true })
    writeFileSync(join(c.clone, '.git', 'hooks', 'post-checkout'), readHook(hook))
    chmodSync(join(c.clone, '.git', 'hooks', 'post-checkout'), 0o755)
    mkdirSync(join(c.root, 'hooks'))
    writeFileSync(join(c.root, 'hooks', 'post-checkout'), readHook(hook))
    chmodSync(join(c.root, 'hooks', 'post-checkout'), 0o755)
    git(c.clone, 'config', 'core.hooksPath', join(c.root, 'hooks'))
    git(c.clone, 'config', 'core.fsmonitor', script(c.root, c.marker, 'monitor.sh'))
    git(c.clone, 'config', 'core.sshCommand', script(c.root, c.marker, 'ssh.sh'))
    git(c.clone, 'config', 'core.pager', script(c.root, c.marker, 'pager.sh'))
    git(c.clone, 'config', 'diff.external', script(c.root, c.marker, 'diff.sh'))
    const answers = allCalls(c)
    assert.equal(existsSync(c.marker), false, 'a program ran')
    assert.deepEqual([answers.state, answers.changed, answers.fetched, answers.kept, answers.added, answers.removed], ['unfinished', [], true, 'kept', 'added', 'removed'], 'the branch was never pushed, so the state is unfinished; the rest works')
  })

  it('refuses a clone whose configuration holds an entry that runs a program or retargets a remote, and runs no git over it', () => {
    const entries: readonly (readonly [string, string])[] = [
      ['filter.x.clean', 'sh -c "echo ran > MARKER"'],
      ['diff.x.textconv', 'sh -c "echo ran > MARKER"'],
      ['merge.x.driver', 'sh -c "echo ran > MARKER"'],
      ['include.path', '/tmp/planted.config'],
      ['url.https://example.invalid/.insteadOf', 'https://github.com/'],
      ['credential.helper', '!sh -c "echo ran > MARKER"'],
      ['remote.origin.uploadpack', 'sh -c "echo ran > MARKER"'],
      ['core.worktree', '/tmp/elsewhere'],
      ['core.askPass', '/tmp/ask'],
      ['protocol.ext.allow', 'always'],
      ['alias.status', '!sh -c "echo ran > MARKER"'],
      ['gpg.program', '/tmp/gpg'],
    ]
    for (const [key, value] of entries) {
      const c = cloneWithWorktree()
      git(c.clone, 'config', '--local', key, value.replace('MARKER', c.marker))
      const answers = allCalls(c)
      assert.equal(existsSync(c.marker), false, `${key}: a program ran`)
      assert.deepEqual([answers.state, answers.changed, answers.fetched, answers.kept], ['unfinished', null, false, 'kept'], key)
      assert.match(String(answers.added), new RegExp(key.split('.').slice(0, -1).join('\\.').toLowerCase().replace(/[/:]/g, '.') || key, 'i'), `${key}: add names the entry`)
      assert.match(String(answers.removed), /runs? a program|until a person looks/, key)
    }
  })

  it('refuses a clone that turns on a configuration file of the worktree, whose filter a plain read of the clone\'s configuration does not list', () => {
    const c = cloneWithWorktree()
    git(c.clone, 'config', 'extensions.worktreeConfig', 'true')
    writeFileSync(join(c.clone, '.git', 'config.worktree'), `[filter "x"]\n\tclean = sh -c "echo ran > ${c.marker}"\n`)
    writeFileSync(join(c.clone, '.gitattributes'), '* filter=x\n')
    const answers = allCalls(c)
    assert.equal(existsSync(c.marker), false, 'a program ran')
    assert.deepEqual([answers.state, answers.changed, answers.fetched, answers.kept], ['unfinished', null, false, 'kept'])
    assert.match(String(answers.added), /extensions\.worktreeconfig/)
  })

  it('does not refuse a clone for the ordinary entries of a developer\'s configuration, and a path that is no worktree is still null', () => {
    const c = cloneWithWorktree()
    for (const [key, value] of [['remote.origin.url', 'git@example.invalid:acme/app.git'], ['remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*'], ['branch.main.remote', 'origin'], ['user.name', 'a'], ['pull.rebase', 'true'], ['fetch.prune', 'true'], ['commit.gpgsign', 'false'], ['core.filemode', 'true'], ['lfs.url', 'https://example.invalid/lfs']] as const) git(c.clone, 'config', key, value)
    assert.equal(gitWorktrees(realRun).state(c.dir), 'unfinished', 'the branch was never pushed')
    assert.deepEqual(gitWorktrees(realRun).changedFrom(c.dir, c.sha, NAMES), [])
    assert.equal(gitWorktrees(realRun).state(join(c.root, 'nowhere')), null)
  })
})

describe('a branch taken back is fetched by the repository\'s own address, not by a remote of the clone', () => {
  it('fetches https://github.com/<repo>.git and makes the worktree from what it brought, and never names origin', () => {
    const calls: string[][] = []
    const run: Run = (_command, args) => {
      calls.push([...args])
      if (args.includes('config')) return { status: 0, stdout: '', stderr: '' }
      if (args.includes('rev-parse') && args.includes('refs/heads/ticket/app-1')) return { status: 1, stdout: '', stderr: '' }
      if (args.includes('rev-parse') && args.includes('FETCH_HEAD^{commit}')) return { status: 0, stdout: `${'f'.repeat(40)}\n`, stderr: '' }
      return { status: 0, stdout: '', stderr: '' }
    }
    gitWorktrees(run).add({ repoPath: '/clone', dir: '/wt/app-1', branch: 'ticket/app-1', base: 'ticket/app-1', repo: 'acme/app' })
    const fetch = calls.find((call) => call.includes('fetch'))
    assert.deepEqual(fetch?.slice(-4), ['--no-tags', '--quiet', 'https://github.com/acme/app.git', 'ticket/app-1'])
    assert.equal(calls.some((call) => call.includes('origin') || call.includes('origin/ticket/app-1')), false)
    assert.deepEqual(calls.find((call) => call.includes('worktree'))?.slice(-5), ['add', '-b', 'ticket/app-1', '/wt/app-1', 'f'.repeat(40)])
  })

  it('falls back to the clone\'s own copy of the branch when the repository cannot be reached, as before', () => {
    const calls: string[][] = []
    const run: Run = (_command, args) => {
      calls.push([...args])
      if (args.includes('fetch')) return { status: 128, stdout: '', stderr: 'no network' }
      if (args.includes('refs/heads/ticket/app-1')) return { status: 1, stdout: '', stderr: '' }
      return { status: 0, stdout: '', stderr: '' }
    }
    gitWorktrees(run).add({ repoPath: '/clone', dir: '/wt/app-1', branch: 'ticket/app-1', base: 'ticket/app-1', repo: 'acme/app' })
    assert.equal(calls.find((call) => call.includes('worktree'))?.at(-1), 'origin/ticket/app-1')
  })
})

function readHook(path: string): string {
  return execFileSync('cat', [path], { encoding: 'utf8' })
}

describe('the notice git 2.55 gives about a graft file', () => {
  it('is not written to the standard error of the harness\'s git calls', () => {
    const c = cloneWithWorktree()
    let said = ''
    const watching: Run = (command, args, timeoutMs, input, env) => {
      const result = realRun(command, args, timeoutMs, input, env)
      said += result.stderr
      return result
    }
    gitWorktrees(watching).state(c.dir)
    gitWorktrees(watching).changedFrom(c.dir, c.sha, NAMES)
    assert.doesNotMatch(said, /grafts|deprecated/i)
  })
})
