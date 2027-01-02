import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync, type SpawnSyncReturns } from 'node:child_process'
import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'

/** "<session account>:<service account>", set by the CI job that places the entry point on its machine. */
const ACCOUNTS = process.env.SCRUM_SERVICE_ACCOUNTS
const PROGRAMS = '/usr/local/libexec/scrum-harness'
const ENTRY = `${PROGRAMS}/current/bin/scrum-service`
const SETTINGS = '/etc/scrum-harness'
const CONFIG = `${SETTINGS}/fixed.json`
/** The folder of the states, and in it the state folder of the one team the CI job makes. */
const STATES = '/srv/scrum-svc-state'
const STATE = `${STATES}/loom`
/** A program of the CI job, under the same rule as the entry point, that prints the variables it got. */
const PROBE = '/usr/local/libexec/scrum-ci-probe/environment'
const PLACING = join(import.meta.dirname, '..', 'scripts', 'place-service-entry.sh')

describe('the entry point of the service account, with two real accounts', { skip: ACCOUNTS === undefined && 'needs the two accounts that the CI job makes' }, () => {
  const [session = '', service = ''] = (ACCOUNTS ?? '').split(':')
  const runner = userInfo().username
  const run = (command: string, args: readonly string[], cwd = '/'): SpawnSyncReturns<string> => spawnSync(command, args, { cwd, encoding: 'utf8' })
  const asService = (args: readonly string[]): SpawnSyncReturns<string> => run('sudo', ['-n', '-u', service, ...args])
  /** What the session account gets from `sudo -u <service account>`, which the sudo rule alone allows it. */
  const asSession = (args: readonly string[], cwd = '/'): SpawnSyncReturns<string> => run('sudo', ['-n', '-u', session, 'sudo', '-n', '-u', service, ...args], cwd)
  const isRefused = (done: SpawnSyncReturns<string>, why: RegExp): void => {
    assert.equal(done.status, 1, done.stdout)
    assert.match(done.stderr, why)
  }
  const CHECKED = /^ok: [^\n]+\ncommit: [0-9a-f]{40}\nenvironment: HOME PATH\nenvironment of a child: HOME PATH\nteam loom: ok\n$/
  const ACKS = [ENTRY, 'acks', '--team', 'loom']

  it('answers the session account, also from a folder that account cannot enter', () => {
    for (const cwd of ['/', mkdtempSync(join(tmpdir(), 'closed-'))]) {
      const done = asSession([ENTRY, 'check'], cwd)
      assert.equal(done.status, 0, done.stderr)
      assert.match(done.stdout, CHECKED)
      assert.match(done.stdout, new RegExp(`^ok: ${session} may call, ${service} runs`))
    }
  })

  it('reads the state for the session account, which cannot read it itself', () => {
    assert.notEqual(run('sudo', ['-n', '-u', session, 'cat', `${STATE}/acks.json`]).status, 0)
    const done = asSession(ACKS)
    assert.equal(done.status, 0, done.stderr)
    assert.equal(done.stdout, 'B-BLOCK-STALE app#1 until 2099-01-01T00:00:00.000Z: made for the test\n')
  })

  it('runs for a team that is named and has a folder of its own, and takes no path for one', () => {
    isRefused(asSession([ENTRY, 'acks', '--team', 'seal']), /seal does not exist/)
    for (const args of [['acks'], ['acks', '--team', '../scrum-svc-state/loom'], ['acks', '--team', STATE]]) {
      const done = asSession([ENTRY, ...args])
      assert.equal(done.status, 2, JSON.stringify(args))
      assert.equal(done.stdout, '', JSON.stringify(args))
    }
  })

  it('refuses a call that does not come from the session account through sudo, an unknown command and an argument', () => {
    isRefused(run(ENTRY, ['check']), /service account/)
    isRefused(asService([ENTRY, 'check']), /session account/)
    isRefused(asService(['env', '-u', 'SUDO_UID', ENTRY, 'check']), /session account/)
    isRefused(asSession([ENTRY, 'nothing']), /unknown command/)
    const more = asSession([ENTRY, 'check', 'more'])
    assert.equal(more.status, 2, more.stdout)
  })

  it('is all that the sudo rule gives the session account: no other program, and no variable of the caller\'s own', () => {
    for (const args of [['/bin/sh', '-c', 'id'], ['/usr/bin/env', ENTRY, 'check'], ['EXTRA=1', ENTRY, 'check']]) {
      const done = asSession(args)
      assert.notEqual(done.status, 0, JSON.stringify(args))
      assert.equal(done.stdout, '', JSON.stringify(args))
      assert.match(done.stderr, /^sudo/m, JSON.stringify(args))
    }
  })

  // One sudo refuses these options under the rule and another takes them and keeps nothing, so either is right as long as no variable arrives.
  it('gets no variable of the caller through sudo when the caller asks it to keep them', (t) => {
    t.diagnostic(run('sudo', ['--version']).stdout.split('\n')[0] ?? '')
    const withVariables = (...command: string[]) => run('sudo', ['-n', '-u', session, '/usr/bin/env', 'EXTRA=1', 'LD_PRELOAD=/nowhere.so', ...command])
    // What a variable that does arrive looks like: the program prints it, and the loader says that it could not preload.
    const arrived = withVariables('/usr/bin/env')
    assert.match(arrived.stdout, /^EXTRA=1$/m)
    assert.match(arrived.stderr, /cannot be preloaded/)
    for (const option of ['-E', '--preserve-env=EXTRA,LD_PRELOAD']) {
      for (const program of [[PROBE], [ENTRY, 'check']]) {
        const call = `${option} ${program[0]}`
        const done = withVariables('/usr/bin/sudo', '-n', option, '-u', service, ...program)
        t.diagnostic(`${call}: ${done.status === 0 ? 'sudo ran the call' : 'sudo refused the call'}`)
        assert.doesNotMatch(done.stdout, /^(EXTRA|LD_PRELOAD)=/m, call)
        if (done.status !== 0) {
          assert.equal(done.stdout, '', call)
          continue
        }
        assert.match(done.stdout, program[0] === PROBE ? /^SUDO_UID=\d+$/m : CHECKED, call)
        // A warning of sudo itself, and nothing of a loader.
        assert.deepEqual(done.stderr.split('\n').filter((line) => line !== '' && !/^sudo(-rs)?: /.test(line)), [], call)
      }
    }
  })

  it('hands the command and what it starts nothing of the caller\'s environment', () => {
    const set = ['LD_PRELOAD=/nowhere.so', 'LD_LIBRARY_PATH=/nowhere', 'BASH_ENV=/nowhere', 'ENV=/nowhere', 'BASH_FUNC_cd%%=() { echo from-function; }', 'PATH=/nowhere', 'HOME=/nowhere', 'NODE_OPTIONS=--require=/nowhere', 'NODE_PATH=/nowhere', 'SCRUM_STATE_DIR=/nowhere', 'SCRUM_NAME=someone', 'CLAUDE_CONFIG_DIR=/nowhere']
    const done = run('sudo', ['-n', '-u', session, '/usr/bin/env', ...set, '/usr/bin/sudo', '-n', '-u', service, ENTRY, 'check'])
    assert.equal(done.status, 0, done.stderr)
    assert.match(done.stdout, CHECKED)
  })

  it('refuses, or runs without, a limit on the size of a file that the caller set', (t) => {
    const done = run('sudo', ['-n', '-u', session, '/bin/sh', '-c', `ulimit -f 100; exec sudo -n -u ${service} ${ENTRY} check`])
    t.diagnostic(done.status === 0 ? 'sudo lifted the limit' : 'sudo kept the limit, and the entry point refused it')
    if (done.status !== 0) isRefused(done, /size of a file is limited/)
  })

  it('is started by a sudo that closes the files the caller holds open', () => {
    const held = run('/bin/sh', ['-c', `exec 7</dev/null; exec sudo -n -u ${service} /bin/sh -c 'test -e /proc/self/fd/7 && echo open || echo closed'`])
    assert.equal(held.stdout, 'closed\n', held.stderr)
  })

  it('refuses once another account could open the folder of the states or the state folder of the team', () => {
    for (const folder of [STATES, STATE]) {
      execFileSync('sudo', ['-n', 'chmod', 'g+rx', folder])
      try {
        isRefused(asSession(ACKS), /alone can open/)
      } finally {
        execFileSync('sudo', ['-n', 'chmod', 'g-rx', folder])
      }
    }
  })

  it('gives the session account no way to change the program, its configuration or the sudo rule', () => {
    for (const path of [PROGRAMS, `${PROGRAMS}/current`, ENTRY, `${PROGRAMS}/current/src/service/main.ts`, SETTINGS, CONFIG, '/etc/sudoers.d/scrum-service']) {
      // `test -w` also says no for a path that is not there.
      assert.equal(run('sudo', ['-n', 'test', '-e', path]).status, 0, path)
      assert.equal(run('sudo', ['-n', '-u', session, 'test', '-w', path]).status, 1, path)
    }
  })

  /** The placing script with a source that is not there, so that nothing is placed by a run whose checks let it go on. An argument given here replaces a usual one. */
  const placing = (...args: string[]): string[] => [
    PLACING, '--commit', '0'.repeat(40), '--source', '/nowhere', '--node', `${PROGRAMS}/current/node`, '--service-user', service, '--session-user', session,
    '--service-home', `/home/${service}`, '--state-root', STATES, '--path', '/usr/bin:/bin', ...args,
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
    sudo('chown', runner, owned)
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
    sudo('install', '-o', runner, '-m', '755', '/usr/bin/true', `${programs}/of-runner`)
    sudo('ln', '-s', `${programs}/of-runner`, `${programs}/link-of-root`)
    for (const node of [`${programs}/of-runner`, `${programs}/link-of-root`]) isPlacingRefused(root, '--node', node)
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
