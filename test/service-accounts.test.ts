import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync, type SpawnSyncReturns } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { parseConfig } from '../src/config.ts'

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
const REPOSITORY = join(import.meta.dirname, '..')
const PLACING = join(REPOSITORY, 'scripts', 'place-service-entry.sh')

describe('the entry point of the service account, with two real accounts', { skip: ACCOUNTS === undefined && 'needs the two accounts that the CI job makes' }, () => {
  const [session = '', service = ''] = (ACCOUNTS ?? '').split(':')
  const runner = userInfo().username
  // Node's account of its compile cache runs to megabytes, and `spawnSync` ends a run that says more than it was told to take.
  const run = (command: string, args: readonly string[], cwd = '/'): SpawnSyncReturns<string> => spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  /** Why a run that was to succeed did not: what ended it before it answered, if anything did, and the end of what it said. */
  const failureOf = (done: SpawnSyncReturns<string>): string => `${done.error?.message ?? done.signal ?? ''}\n${done.stderr?.slice(-4000) ?? ''}`
  const asService = (args: readonly string[]): SpawnSyncReturns<string> => run('sudo', ['-n', '-u', service, ...args])
  /** What the session account gets from `sudo -u <service account>`, which the sudo rule alone allows it. */
  const asSession = (args: readonly string[], cwd = '/'): SpawnSyncReturns<string> => run('sudo', ['-n', '-u', session, 'sudo', '-n', '-u', service, ...args], cwd)
  /** The entry point ends with 2 for what it refused; its shell script, which refuses before node starts, ends with 1. */
  const isRefused = (done: SpawnSyncReturns<string>, why: RegExp, status = 2): void => {
    assert.equal(done.status, status, done.stdout)
    assert.match(done.stderr, why)
  }
  const CHECKED = /^ok: [^\n]+\ncommit: [0-9a-f]{40}\ncompile cache: there\nenvironment: HOME PATH\nenvironment of a child: HOME PATH\nteam loom: ok\ncopies: not switched on \(there is no view\.json\)\n$/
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
    const set = ['LD_PRELOAD=/nowhere.so', 'LD_LIBRARY_PATH=/nowhere', 'BASH_ENV=/nowhere', 'ENV=/nowhere', 'BASH_FUNC_cd%%=() { echo from-function; }', 'PATH=/nowhere', 'HOME=/nowhere', 'NODE_OPTIONS=--require=/nowhere', 'NODE_PATH=/nowhere', 'SCRUM_STATE_DIR=/nowhere', 'SCRUM_NAME=someone', 'CLAUDE_CONFIG_DIR=/nowhere', 'GH_TOKEN=nothing', 'GH_HOST=nowhere', 'GH_CONFIG_DIR=/nowhere', 'GH_PATH=/nowhere', 'GIT_DIR=/nowhere', 'GIT_EXEC_PATH=/nowhere', 'GIT_CONFIG_GLOBAL=/nowhere', 'GIT_SSH_COMMAND=false']
    const done = run('sudo', ['-n', '-u', session, '/usr/bin/env', ...set, '/usr/bin/sudo', '-n', '-u', service, ENTRY, 'check'])
    assert.equal(done.status, 0, done.stderr)
    assert.match(done.stdout, CHECKED)
  })

  it('refuses, or runs without, a limit on the size of a file that the caller set', (t) => {
    const done = run('sudo', ['-n', '-u', session, '/bin/sh', '-c', `ulimit -f 100; exec sudo -n -u ${service} ${ENTRY} check`])
    t.diagnostic(done.status === 0 ? 'sudo lifted the limit' : 'sudo kept the limit, and the entry point refused it')
    if (done.status !== 0) isRefused(done, /size of a file is limited/, 1)
  })

  it('is started by a sudo that closes the files the caller holds open', () => {
    const held = run('/bin/sh', ['-c', `exec 7</dev/null; exec sudo -n -u ${service} /bin/sh -c 'test -e /proc/self/fd/7 && echo open || echo closed'`])
    assert.equal(held.stdout, 'closed\n', held.stderr)
  })

  it('is ended by a signal that the session account sends to the sudo it started, as one is sent to a call that ran out of time', () => {
    // The input is left open, so that the command would wait out the 5 seconds it gives its input if the signal did not arrive.
    const script = `const started = Date.now()
const call = require('node:child_process').spawn('/usr/bin/sudo', ['-n', '-u', '${service}', '${ENTRY}', 'ack', 'B-BLOCK-STALE', 'app#9', '--for', '2h', '--team', 'loom', '--caller', 'TechLead'], { stdio: ['pipe', 'ignore', 'inherit'] })
setTimeout(() => call.kill('SIGTERM'), 1500)
call.on('exit', () => { console.log(Date.now() - started); process.exit(0) })`
    const done = run('sudo', ['-n', '-u', session, `${PROGRAMS}/current/node`, '-e', script])
    assert.equal(done.status, 0, failureOf(done))
    const took = Number(done.stdout)
    assert.ok(took >= 1500 && took < 4500, `${done.stdout}${done.stderr}`)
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

  const DEBUG = 'NODE_DEBUG_NATIVE=COMPILE_CACHE'

  it('placed a compile cache that the session account reads, which another account made', () => {
    const done = run('sudo', ['-n', '-H', '-u', session, '/usr/bin/env', `NODE_COMPILE_CACHE=${PROGRAMS}/current/cache`, DEBUG, `${PROGRAMS}/current/node`, '--no-warnings', `${PROGRAMS}/current/src/cli.ts`, 'help', '--help'])
    assert.equal(done.status, 0, failureOf(done))
    assert.match(done.stderr, /code cache for ESM [^\n]* was accepted/)
    assert.doesNotMatch(done.stderr, /saving transpilation cache|writing cache for/)
    assert.equal(run('sudo', ['-n', '-u', session, 'test', '-w', `${PROGRAMS}/current/cache`]).status, 1)
  })

  it('takes the placed cache for a team whose state the account cannot open, whatever the environment says, and only for it', () => {
    const other = `/tmp/scrum-try-own-cache-${process.pid}`
    const calls = (program = `${PROGRAMS}/current`): string => {
      const done = run('sudo', ['-n', '-H', '-u', session, '/usr/bin/env', `SCRUM_STATE_DIR=${STATE}`, `NODE_COMPILE_CACHE=${other}`, DEBUG, `PATH=${PROGRAMS}/current:/usr/bin:/bin`, '/bin/sh', `${program}/bin/scrum`, 'help', '--help'])
      assert.equal(done.status, 0, failureOf(done))
      return done.stderr
    }
    assert.ok(calls().includes(other), 'without the file of root, what the environment says is taken')
    // A copy of the program that the account can write, with no cache placed, as a checkout is.
    const checkout = `/tmp/scrum-try-checkout-${process.pid}`
    sudo('-u', session, '/bin/sh', '-c', 'mkdir "$1" && cp -R "$2/bin" "$2/src" "$2/package.json" "$1/"', 'copy', checkout, `${PROGRAMS}/current`)
    sudo('install', '-o', 'root', '-m', '644', '/dev/null', `${SETTINGS}/view.json`)
    try {
      const said = calls()
      assert.match(said, new RegExp(`reading cache from ${PROGRAMS}/`))
      assert.ok(!said.includes(other), said.slice(0, 600))
      const fromCheckout = calls(checkout)
      assert.doesNotMatch(fromCheckout, /reading cache from|writing cache for/)
      assert.equal(run('sudo', ['-n', 'test', '-e', `${checkout}/cache`]).status, 1)
    } finally {
      sudo('rm', `${SETTINGS}/view.json`)
    }
  })

  /** What a run of the placing script does with what the service account made, by a program of root that stands in for node. */
  const placedWith = (name: string, makes: string): { done: SpawnSyncReturns<string>; target: string } => {
    const work = mkdtempSync(join(tmpdir(), 'scrum-cache-'))
    const source = join(work, 'source')
    const git = (...args: string[]): string => execFileSync('git', ['-C', source, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim()
    for (const path of ['bin', 'src']) mkdirSync(join(source, path), { recursive: true })
    for (const path of ['bin/scrum', 'src/cli.ts', 'package.json']) writeFileSync(join(source, path), '')
    execFileSync('git', ['init', '-q', '-b', 'main', source])
    git('add', '.')
    git('commit', '-q', '-m', 'one')
    const commit = git('rev-parse', 'HEAD')
    git('bundle', 'create', join(work, 'source.bundle'), 'main')
    const [root, folder] = [`/srv/scrum-try-cache-${name}`, `/srv/scrum-try-cache-node-${name}`]
    // It says no version to root, so that a cache is placed only when root never runs it.
    writeFileSync(join(work, 'node'), `#!/bin/sh\nif [ "$1" = --version ]; then [ "$(id -u)" -ne 0 ] || exit 1; echo v99.0.0; exit 0; fi\nmade="$NODE_COMPILE_CACHE/v99.0.0-any-0000-$(id -u)"\n${makes}\n`)
    sudo('mkdir', '-p', root, folder)
    sudo('install', '-o', 'root', '-m', '755', join(work, 'node'), `${folder}/node`)
    const done = run('sudo', ['-n', 'sh', ...placing('--root', root, '--apply', '--commit', commit, '--source', join(work, 'source.bundle'), '--node', `${folder}/node`)])
    return { done, target: `${root}/usr/local/libexec/scrum-harness/${commit}` }
  }
  const cacheOf = (target: string): string => sudo('find', target, '-path', `${target}/cache*`, '-type', 'f')

  it('places the cache under the number of the session account, as files of root that no other account can write', () => {
    const { done, target } = placedWith('plain', 'mkdir "$made" && id -un >"$made/0000abcd"')
    assert.equal(done.status, 0, done.stderr)
    const uid = execFileSync('id', ['-u', session], { encoding: 'utf8' }).trim()
    assert.equal(cacheOf(target), `${target}/cache/v99.0.0-any-0000-${uid}/0000abcd\n`)
    assert.equal(sudo('cat', `${target}/cache/v99.0.0-any-0000-${uid}/0000abcd`), 'nobody\n')
    assert.equal(sudo('stat', '-c', '%U %a', `${target}/cache/v99.0.0-any-0000-${uid}/0000abcd`), 'root 644\n')
    assert.equal(sudo('stat', '-c', '%U %a', `${target}/cache`), 'root 755\n')
  })

  it('places the cache where the number in the name of the folder is negative', () => {
    const { done, target } = placedWith('negative', 'made="$NODE_COMPILE_CACHE/v99.0.0-any-0000--2"; mkdir "$made" && echo made >"$made/0000abcd"')
    assert.equal(done.status, 0, done.stderr)
    const uid = execFileSync('id', ['-u', session], { encoding: 'utf8' }).trim()
    assert.equal(cacheOf(target), `${target}/cache/v99.0.0-any-0000-${uid}/0000abcd\n`)
  })

  it('takes no link, second name of a file, pipe, folder, or name of another shape, and says so after it placed the program', () => {
    const secret = '/srv/scrum-try-secret'
    sudo('install', '-o', 'root', '-m', '600', '/etc/hostname', secret)
    const cases = [
      ['link', `mkdir "$made" && ln -s ${secret} "$made/0000abcd"`],
      ['twice', 'mkdir "$made" && echo made >"$made/0000abcd" && ln "$made/0000abcd" "$made/0000abce"'],
      ['folder', 'mkdir "$made" "$made/inner"'],
      ['name', 'mkdir "$NODE_COMPILE_CACHE/elsewhere"'],
      ['pipe', 'mkdir "$made" && mkfifo "$made/0000abcd"'],
      ['file-line', 'mkdir "$made" && echo made >"$made/0000\nabcd"'],
      ['folder-line', 'mkdir "$made\nmore"'],
    ] as const
    for (const [name, makes] of cases) {
      const { done, target } = placedWith(name, makes)
      assert.equal(done.status, 1, `${name}: ${done.stderr}`)
      assert.match(done.stderr, /no compile cache is placed: /, name)
      assert.match(done.stdout, /^placed commit /m, name)
      assert.equal(cacheOf(target), '', name)
    }
    assert.equal(sudo('stat', '-c', '%U %a', secret), 'root 600\n')
  })

  it('places the program when the cache cannot be made, and only says so', () => {
    const { done, target } = placedWith('fails', 'exit 1')
    assert.equal(done.status, 0, done.stderr)
    assert.match(done.stdout, /^no compile cache: the program did not run as /m)
    assert.equal(cacheOf(target), '')
  })

  /** A commit of the program of this checkout, which the placing script has not placed yet. */
  const programCommit = (): { commit: string; bundle: string } => {
    const work = mkdtempSync(join(tmpdir(), 'scrum-switched-'))
    const source = join(work, 'source')
    const git = (...args: string[]): string => execFileSync('git', ['-C', source, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim()
    mkdirSync(source)
    for (const name of ['bin', 'src', 'package.json']) cpSync(join(REPOSITORY, name), join(source, name), { recursive: true })
    execFileSync('git', ['init', '-q', '-b', 'main', source])
    git('add', '.')
    git('commit', '-q', '-m', 'switched on')
    git('bundle', 'create', join(work, 'source.bundle'), 'main')
    return { commit: git('rev-parse', 'HEAD'), bundle: join(work, 'source.bundle') }
  }

  it('with the copies switched on, writes the copy of a team before it points at a program and after a command, for the session account to read alone', () => {
    const [views, marker, teamConfig] = ['/srv/scrum-svc-view', `${SETTINGS}/view.json`, `${STATE}/config.json`]
    const { commit, bundle } = programCommit()
    const switching = ['--apply', '--commit', commit, '--source', bundle, '--node', '/usr/local/libexec/scrum-ci-node/node']
    const place = (...args: string[]) => run('sudo', ['-n', 'sh', ...placing(...switching, ...args)])
    const copies = ['--view-root', views, '--view-group', 'scrum-views']
    const current = (): string => sudo('readlink', `${PROGRAMS}/current`).trim()
    const before = current()
    const written = join(mkdtempSync(join(tmpdir(), 'scrum-marker-')), 'view.json')
    const drops = '/srv/scrum-svc-drop'
    const serviceUid = Number(execFileSync('id', ['-u', service], { encoding: 'utf8' }).trim())
    writeFileSync(written, JSON.stringify({ stateRoot: STATES, viewRoot: views, dropRoot: drops, serviceUid }))
    sudo('install', '-o', 'root', '-m', '644', written, marker)
    // Made when the machine is set up: the group of the two accounts passes through, and writes in what the sessions write in.
    const drop = (mode: string, ...folders: string[]): string => sudo('install', '-d', '-o', service, '-g', 'scrum-views', '-m', mode, ...folders)
    drop('2750', drops, `${drops}/loom`)
    drop('3770', ...['shell-runs', 'auth-refusals', 'identity', 'sessions', 'shown', 'replies', 'log', 'timeline'].map((name) => `${drops}/loom/${name}`))
    const shellRoots = `${SETTINGS}/view-roots`
    writeFileSync(`${written}-roots`, `${STATES}\n${views}\n`)
    sudo('install', '-o', 'root', '-m', '644', `${written}-roots`, shellRoots)
    try {
      const fixed = sudo('cat', CONFIG)
      const unchanged = (done: SpawnSyncReturns<string>, why: RegExp): void => {
        assert.equal(done.status, 2, done.stdout)
        assert.match(done.stderr, why)
        assert.deepEqual([current(), sudo('cat', CONFIG)], [before, fixed])
      }
      unchanged(place(), /the copies are switched on on this machine/)
      unchanged(place(...copies), /no folder under \S+ holds the configuration of a team/)

      // An empty configuration is a team whose copy cannot be written.
      sudo('install', '-o', service, '-m', '600', '/dev/null', teamConfig)
      unchanged(place('--view-root', `${views}-other`, '--view-group', 'scrum-views'), /view\.json is to name the folders given/)
      assert.equal(run('sudo', ['-n', 'test', '-e', `${views}-other`]).status, 1)
      // Each failing run is given another `--path` than the one in use, so that a fixed.json left as the run wrote it is told from the one before.
      const otherPath = ['--path', '/usr/bin:/bin:/usr/sbin']
      unchanged(place(...copies, ...otherPath), /the copy of team loom was not written/)

      // A run that was cut off left its fixed.json in place and, beside it, the one before: that one is what the next failing run goes back to.
      const cutOff = join(mkdtempSync(join(tmpdir(), 'scrum-cut-off-')), 'fixed.json')
      writeFileSync(cutOff, fixed.replace('"path":"/usr/bin:/bin"', '"path":"/usr/bin:/bin:/sbin"'))
      sudo('cp', '-p', CONFIG, `${CONFIG}.before-${before}`)
      sudo('install', '-o', 'root', '-m', '644', cutOff, CONFIG)
      unchanged(place(...copies, ...otherPath), /the copy of team loom was not written/)

      // Read here too, so that a team of this example that cannot be read is told of by the file and what is wrong with it.
      const example = join(REPOSITORY, 'config.example.json')
      assert.notEqual(parseConfig(JSON.parse(readFileSync(example, 'utf8'))), null, `${example}: a value a team needs is missing`)
      sudo('install', '-o', service, '-m', '600', example, teamConfig)
      const done = place(...copies)
      assert.equal(done.status, 0, failureOf(done))
      assert.match(done.stdout, /^written\nplaced commit /m)
      // Before `current` points at the program, right after, and after the server of the program before has ended.
      assert.equal(done.stdout.match(/^written$/gm)?.length, 3, done.stdout)
      assert.equal(current(), commit)
      assert.doesNotMatch(sudo('ls', SETTINGS), /before/)

      const files = sudo('ls', `${views}/loom`).trim().split('\n').toSorted()
      assert.deepEqual(files.map((name) => name.split('-')[0]), ['board', 'settings', 'shell'])
      assert.equal(files[2], `shell-patterns-${commit}`)
      for (const folder of [views, `${views}/loom`]) assert.equal(sudo('stat', '-c', '%U %G %a', folder), `${service} scrum-views 2750\n`)
      for (const path of [views, `${views}/loom`, ...files.map((name) => `${views}/loom/${name}`)]) assert.equal(run('sudo', ['-n', '-u', session, 'test', '-w', path]).status, 1, path)
      const settings = `${views}/loom/${files[1]}`
      const writtenAt = (): string => (JSON.parse(run('sudo', ['-n', '-u', session, 'cat', settings]).stdout) as { writtenAt: string }).writtenAt

      const first = writtenAt()
      const command = asService(['env', `SCRUM_STATE_DIR=${STATE}`, `HOME=/home/${service}`, `PATH=${PROGRAMS}/current:/usr/bin:/bin`, `${PROGRAMS}/current/bin/scrum`, 'acks'])
      assert.equal(command.status, 0, failureOf(command))
      assert.notEqual(writtenAt(), first, 'the end of a command writes the copy again')

      const checked = asSession([ENTRY, 'check'])
      assert.equal(checked.status, 0, checked.stderr)
      assert.match(checked.stdout, /^copies: ok$/m)
      assert.doesNotMatch(checked.stdout, /^copies: (?!ok$)/m, 'nothing else is said of them')

      // A command that records goes from the session account to the placed program, which writes what that account cannot even read.
      const recorded = (): string => sudo('cat', `${STATE}/acks.json`)
      const ackAs = (subject: string, ...name: string[]) =>
        run('sudo', ['-n', '-u', session, 'env', `SCRUM_STATE_DIR=${STATE}`, `PATH=${PROGRAMS}/current:/usr/bin:/bin`, ...name, `${PROGRAMS}/current/bin/scrum`, 'ack', 'B-BLOCK-STALE', subject, '--for', '2h', '--reason', `asked for ${subject}`])
      const sent = ackAs('app#2', 'SCRUM_NAME=TechLead')
      assert.equal(sent.status, 0, failureOf(sent))
      assert.match(sent.stdout, /^Acknowledged: B-BLOCK-STALE app#2 /)
      assert.match(recorded(), /asked for app#2/)
      for (const [subject, name, why] of [['app#3', [], /SCRUM_NAME/], ['app#4', ['SCRUM_NAME=Nobody'], /is not the lead, a member or an org lead/]] as const) {
        const refused = ackAs(subject, ...name)
        assert.notEqual(refused.status, 0, subject)
        assert.match(refused.stderr, why)
        assert.doesNotMatch(recorded(), new RegExp(`asked for ${subject}`))
      }
      // What only reads takes no name.
      const listed = run('sudo', ['-n', '-u', session, 'env', `SCRUM_STATE_DIR=${STATE}`, `PATH=${PROGRAMS}/current:/usr/bin:/bin`, `${PROGRAMS}/current/bin/scrum`, 'acks'])
      assert.equal(listed.status, 0, failureOf(listed))
      assert.match(listed.stdout, /^B-BLOCK-STALE app#2 until [^\n]+: asked for app#2$/m)
    } finally {
      sudo('rm', '-f', shellRoots, marker, teamConfig)
    }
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
