import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync, type SpawnSyncReturns } from 'node:child_process'
import { accessSync, constants, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** "<session account>:<service account>", set by the CI job that places the entry point on its machine. */
const ACCOUNTS = process.env.SCRUM_SERVICE_ACCOUNTS
const PROGRAMS = '/usr/local/libexec/scrum-harness'
const ENTRY = `${PROGRAMS}/current/bin/scrum-service`
const SETTINGS = '/etc/scrum-harness'
const CONFIG = `${SETTINGS}/fixed.json`
const PLACING = join(import.meta.dirname, '..', 'scripts', 'place-service-entry.sh')

describe('the entry point of the service account, with two real accounts', { skip: ACCOUNTS === undefined && 'needs the two accounts that the CI job makes' }, () => {
  const [session = '', service = ''] = (ACCOUNTS ?? '').split(':')
  const run = (command: string, args: readonly string[], cwd = '/'): SpawnSyncReturns<string> => spawnSync(command, args, { cwd, encoding: 'utf8' })
  const asService = (args: readonly string[], cwd = '/'): SpawnSyncReturns<string> => run('sudo', ['-n', '-u', service, ...args], cwd)
  const isRefused = (done: SpawnSyncReturns<string>, why: RegExp): void => {
    assert.equal(done.status, 1, done.stdout)
    assert.match(done.stderr, why)
  }

  it('answers the session account, also from a folder the service account cannot enter', () => {
    for (const cwd of ['/', mkdtempSync(join(tmpdir(), 'closed-'))]) {
      const done = asService([ENTRY, 'check'], cwd)
      assert.equal(done.status, 0, done.stderr)
      assert.match(done.stdout, new RegExp(`^ok: ${session} may call, ${service} runs`))
    }
  })

  it('refuses a call that does not come from the session account through sudo, and an unknown command', () => {
    isRefused(run(ENTRY, ['check']), /service account/)
    isRefused(asService(['env', 'SUDO_UID=0', ENTRY, 'check']), /session account/)
    isRefused(asService([ENTRY, 'nothing']), /unknown command/)
  })

  it('gives the session account no way to change the program or its configuration', () => {
    for (const path of [PROGRAMS, `${PROGRAMS}/current`, ENTRY, `${PROGRAMS}/current/src/service/main.ts`, SETTINGS, CONFIG])
      assert.throws(() => accessSync(path, constants.W_OK), path)
  })

  /** The placing script with a source that is not there, so that nothing is placed by a run whose checks let it go on. An argument given here replaces a usual one. */
  const placing = (...args: string[]): string[] => [
    PLACING, '--commit', '0'.repeat(40), '--source', '/nowhere', '--node', `${PROGRAMS}/current/node`, '--service-user', service, '--session-user', session,
    '--service-home', `/home/${service}`, '--state-dir', '/srv/scrum-svc-state', '--path', '/usr/bin:/bin', ...args,
  ]
  const sudo = (...args: string[]): string => execFileSync('sudo', ['-n', ...args], { encoding: 'utf8' })
  const isPlacingRefused = (root: string, ...args: string[]): void => {
    const done = run('sudo', ['-n', 'sh', ...placing('--root', root, '--apply', ...args)])
    assert.equal(done.status, 2, done.stderr)
    assert.match(done.stderr, /nothing is placed/)
  }

  it('shows without --apply that root alone can change the folders on the way to the usual places', () => {
    const done = run('sh', placing())
    assert.equal(done.status, 0, done.stderr)
    assert.equal(done.stdout.match(/: only root can change them$/gm)?.length, 2, done.stdout)
  })

  it('places nothing below a folder that another account than root can change, or that is a link', () => {
    const [owned, open, linked] = ['/srv/scrum-try-owned', '/srv/scrum-try-open', '/srv/scrum-try-link']
    sudo('mkdir', '-p', owned, open, `${linked}/usr`)
    sudo('chown', session, owned)
    sudo('chmod', '775', open)
    sudo('ln', '-s', '/srv', `${linked}/usr/local`)
    for (const [root, left] of [[owned, []], [open, []], [linked, ['usr']]] as const) {
      isPlacingRefused(root)
      assert.deepEqual(readdirSync(root), left)
    }
  })

  it('places nothing with a node that another account than root can change, reached through a link of root or not', () => {
    const [root, programs] = ['/srv/scrum-try-node', '/srv/scrum-try-programs']
    sudo('mkdir', '-p', root, programs)
    sudo('install', '-o', session, '-m', '755', '/usr/bin/true', `${programs}/of-session`)
    sudo('ln', '-s', `${programs}/of-session`, `${programs}/link-of-root`)
    for (const node of [`${programs}/of-session`, `${programs}/link-of-root`]) isPlacingRefused(root, '--node', node)
    assert.deepEqual(readdirSync(root), [])
  })

  it('places nothing with a program of root that stands in a folder others can write, reached through a link of root or not', () => {
    const [root, links] = ['/srv/scrum-try-folder', '/srv/scrum-try-links']
    sudo('mkdir', '-p', root, links)
    for (const mode of ['775', '757']) {
      const [folder, link] = [`/srv/scrum-try-${mode}`, `${links}/${mode}`]
      sudo('mkdir', folder)
      sudo('install', '-o', 'root', '-m', '755', '/usr/bin/true', `${folder}/program`)
      sudo('chmod', mode, folder)
      sudo('ln', '-s', `${folder}/program`, link)
      for (const node of [`${folder}/program`, link]) isPlacingRefused(root, '--node', node)
    }
    assert.deepEqual(readdirSync(root), [])
  })

  it('takes a program of root that stands in a sticky folder, as a package store does', () => {
    sudo('install', '-o', 'root', '-m', '755', '/usr/bin/true', '/tmp/scrum-try-sticky')
    const done = run('sh', placing('--node', '/tmp/scrum-try-sticky'))
    assert.match(done.stdout, /^\/tmp\/scrum-try-sticky: only root can change it$/m, done.stderr)
  })

  it('places nothing with a git that another account than root can change', () => {
    const root = '/srv/scrum-try-git'
    sudo('mkdir', '-p', root)
    sudo('chmod', 'g+w', '/usr/bin/git')
    try {
      isPlacingRefused(root)
    } finally {
      sudo('chmod', 'g-w', '/usr/bin/git')
    }
    assert.deepEqual(readdirSync(root), [])
  })

  it('refuses once another account could change the configuration', () => {
    execFileSync('sudo', ['-n', 'chmod', 'g+w', CONFIG])
    try {
      isRefused(asService([ENTRY, 'check']), /fixed\.json/)
    } finally {
      execFileSync('sudo', ['-n', 'chmod', 'g-w', CONFIG])
    }
  })
})
