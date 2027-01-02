import { before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseFixedConfig } from '../src/service/fixed-config.ts'

const SCRIPT = join(import.meta.dirname, '..', 'scripts', 'place-service-entry.sh')
/** A program that root alone can change on every machine these tests run on. */
const NODE = '/usr/bin/true'
const VALUES = ['--service-user', 'svc', '--session-user', 'alice', '--service-home', '/home/svc', '--state-root', '/srv/state', '--path', '/usr/bin:/bin']

describe('scripts/place-service-entry.sh', () => {
  const work = mkdtempSync(join(tmpdir(), 'scrum-place-'))
  const source = join(work, 'source')
  let commit = ''
  let aside = ''

  const git = (...args: string[]): string => execFileSync('git', ['-C', source, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim()
  /** The script with the usual values, each of which an argument given after it replaces. */
  const place = (root: string, args: readonly string[], env: NodeJS.ProcessEnv = process.env) =>
    spawnSync('sh', [SCRIPT, '--source', source, '--node', NODE, ...VALUES, '--root', root, '--commit', commit, ...args], { env, encoding: 'utf8' })
  const programsOf = (root: string): string => join(root, 'usr', 'local', 'libexec', 'scrum-harness')
  const configOf = (root: string): string => join(root, 'etc', 'scrum-harness', 'fixed.json')

  before(() => {
    for (const path of ['bin', 'src', 'other']) mkdirSync(join(source, path), { recursive: true })
    writeFileSync(join(source, 'bin', 'scrum-service'), '#!/bin/sh\n', { mode: 0o755 })
    writeFileSync(join(source, 'src', 'a.ts'), 'export {}\n')
    writeFileSync(join(source, 'other', 'left-out'), '')
    writeFileSync(join(source, 'package.json'), '{}')
    execFileSync('git', ['init', '-q', '-b', 'main', source])
    git('add', '.')
    git('commit', '-q', '-m', 'one')
    commit = git('rev-parse', 'HEAD')
    git('checkout', '-q', '-b', 'side')
    git('commit', '-q', '--allow-empty', '-m', 'aside')
    aside = git('rev-parse', 'HEAD')
    git('checkout', '-q', 'main')
  })

  it('makes nothing without --apply, and shows the configuration and what its checks find', () => {
    const root = join(work, 'dry')
    const run = place(root, [])
    assert.equal(run.status, 0, run.stderr)
    assert.match(run.stdout, /^fixed\.json: \{"serviceUser":"svc",/m)
    assert.match(run.stdout, /^\/usr\/bin\/true: only root can change it$/m)
    // The folder of temporary files is one that other accounts can write, or is reached through a link.
    assert.match(run.stdout, /libexec\/scrum-harness: as root it would place nothing/)
    assert.equal(existsSync(root), false)
  })

  it('places the program of the commit, the link to node, and a configuration that the entry point accepts', () => {
    const root = join(work, 'placed')
    const run = place(root, ['--apply'])
    assert.equal(run.status, 0, run.stderr)
    const programs = programsOf(root)
    assert.equal(readlinkSync(join(programs, 'current')), commit)
    assert.equal(readlinkSync(join(programs, 'current', 'node')), NODE)
    assert.equal(statSync(join(programs, commit, 'bin', 'scrum-service')).mode & 0o777, 0o755)
    assert.equal(statSync(join(programs, commit, 'src', 'a.ts')).mode & 0o777, 0o644)
    assert.equal(existsSync(join(programs, commit, 'other')), false)
    assert.deepEqual(parseFixedConfig(readFileSync(configOf(root), 'utf8')), {
      config: { serviceUser: 'svc', sessionUser: 'alice', node: NODE, path: '/usr/bin:/bin', serviceHome: '/home/svc', stateRoot: '/srv/state' },
    })
    assert.equal(place(root, ['--apply']).status, 0, 'a second run leaves the folder as it is')
  })

  it('puts fixed.json back when the run ends before `current` points at the commit', { skip: process.getuid?.() === 0 && 'root writes into a folder of any mode' }, () => {
    const root = join(work, 'put-back')
    assert.equal(place(root, ['--apply']).status, 0)
    const fixed = readFileSync(configOf(root), 'utf8')
    // The link cannot be replaced, which is the step after fixed.json is written.
    chmodSync(programsOf(root), 0o555)
    const failed = place(root, ['--apply', '--path', '/usr/bin:/bin:/usr/sbin'])
    chmodSync(programsOf(root), 0o755)
    assert.notEqual(failed.status, 0, failed.stdout)
    assert.equal(readFileSync(configOf(root), 'utf8'), fixed)
    assert.deepEqual(readdirSync(join(root, 'etc', 'scrum-harness')), ['fixed.json'])
  })

  it('places the program without a compile cache where none can be made, and says so', () => {
    const root = join(work, 'no-cache')
    assert.match(place(root, []).stdout, /^would make the compile cache as nobody and place it in /m)
    const run = place(root, ['--apply'])
    assert.equal(run.status, 0, run.stderr)
    assert.match(run.stdout, /^no compile cache: \/usr\/bin\/true does not say its version; each call of alice compiles the program$/m)
    assert.equal(existsSync(join(programsOf(root), commit, 'cache')), false)
    assert.equal(readlinkSync(join(programsOf(root), 'current')), commit)
  })

  it('does not say it placed a commit that is there with another node', () => {
    const root = join(work, 'other-node')
    assert.equal(place(root, ['--apply']).status, 0)
    const written = readFileSync(configOf(root), 'utf8')
    const run = place(root, ['--apply', '--node', '/usr/bin/false'])
    assert.equal(run.status, 2, run.stdout)
    assert.match(run.stderr, /with another node/)
    assert.equal(readFileSync(configOf(root), 'utf8'), written)
  })

  it('refuses a node that another account than root can change, and makes nothing', () => {
    const root = join(work, 'own-node')
    const node = join(work, 'node')
    writeFileSync(node, '#!/bin/sh\n', { mode: 0o755 })
    const run = place(root, ['--apply', '--node', node])
    assert.equal(run.status, 2, run.stdout)
    assert.match(run.stderr, /nothing is placed/)
    assert.equal(existsSync(root), false)
  })

  it('takes no file of configuration, and refuses a value that is not acceptable', () => {
    const root = join(work, 'values')
    const refused = [
      ['--config', '/etc/hosts'], ['--service-user', 'root'], ['--service-user', 'nobody'], ['--session-user', 'nobody'], ['--service-user', 'a b'], ['--session-user', 'svc'], ['--session-user', 'a","node":"/x'],
      ['--node', 'bin/node'], ['--service-home', '/home/"svc"'], ['--service-home', '/home/s\\vc'], ['--state-root', '/srv/../state'], ['--state-root', '/srv/state\n'],
      ['--state-dir', '/srv/state'], ['--state-root', '/home/svc/state'], ['--state-root', '/home'], ['--state-root', '/'], ['--service-home', '/srv/state/home/'],
      ['--path', '/usr/bin:'], ['--path', '/usr/bin:bin'], ['--path', '/usr/bin:/a"b'],
      ['--state-root', '/home//svc/state'], ['--state-root', '/home/./svc/state'], ['--state-root', '//'], ['--state-root', '/home/.'], ['--service-home', '/home/svc/.'],
    ]
    for (const args of refused) assert.equal(place(root, ['--apply', ...args]).status, 2, JSON.stringify(args))
    assert.equal(existsSync(root), false)
  })

  it('gives git and its temporary files nothing of the caller\'s environment', () => {
    const root = join(work, 'environment')
    const env = { ...process.env, GIT_EXEC_PATH: '/nowhere', GIT_DIR: '/nowhere', DEVELOPER_DIR: '/nowhere', TMPDIR: '/nowhere', CDPATH: '/' }
    const run = place(root, ['--apply'], env)
    assert.equal(run.status, 0, run.stderr)
    assert.equal(existsSync(join(programsOf(root), commit, 'src', 'a.ts')), true)
  })

  it('takes the folder of the copies and its group both or neither, apart from the other folders', () => {
    const root = join(work, 'copies-values')
    const group = ['--view-group', 'views']
    const refused = [
      ['--view-root', '/srv/view'], group, ['--view-root', 'view', ...group], ['--view-root', '/srv/view', '--view-group', 'a b'], ['--view-root', '/srv/view', '--view-group', 'root'],
      ...['/srv/state', '/srv/state/view', '/srv', '/SRV/State/view', '/Home/svc/view'].map((viewRoot) => ['--view-root', viewRoot, ...group]),
    ]
    for (const args of refused) assert.equal(place(root, ['--apply', ...args]).status, 2, JSON.stringify(args))
    assert.equal(place(root, ['--apply', '--state-root', '/HOME/svc/state']).status, 2)
    assert.equal(existsSync(root), false)
  })

  it('places nothing while the two accounts are not in the group of the copies, and makes no group', () => {
    const root = join(work, 'copies-group')
    const args = ['--view-root', '/srv/view', '--view-group', 'scrum-no-such-group']
    assert.match(place(root, args).stdout, /^as it is, nothing would be placed: svc is not in the group scrum-no-such-group/m)
    const run = place(root, ['--apply', ...args])
    assert.equal(run.status, 2, run.stdout)
    assert.match(run.stderr, /nothing is placed: svc is not in the group scrum-no-such-group: make the group/)
    assert.equal(existsSync(root), false)
  })

  it('refuses a commit that is not on the branch, and a name that is not a commit', () => {
    const root = join(work, 'refused')
    const run = place(root, ['--apply', '--commit', aside])
    assert.notEqual(run.status, 0)
    assert.match(run.stderr, /is not on main/)
    assert.equal(existsSync(join(programsOf(root), aside)), false)
    for (const name of ['main', commit.slice(0, 12), `${commit.slice(0, 39)}/`]) assert.equal(place(root, ['--apply', '--commit', name]).status, 2, name)
  })
})
