import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { Readable } from 'node:stream'
import { prepare, replaceEnvironment, runCommand, type ServiceDeps } from '../src/service/entry.ts'
import { environmentOf, parseFixedConfig } from '../src/service/fixed-config.ts'
import { pathProblem, treeProblem, type FileFacts } from '../src/trust/ownership.ts'
import { CONFIG, depsOf, factsOf, file, folder, link, LINKS, NAMED } from './service-fixture.ts'

const ROOT_OF_REPOSITORY = join(import.meta.dirname, '..')
describe('the fixed configuration of the service account', () => {
  const parse = (change: Readonly<Record<string, unknown>>) => parseFixedConfig(JSON.stringify({ ...CONFIG, ...change }))

  it('is read when every field is known and acceptable', () => {
    assert.deepEqual(parse({}), { config: CONFIG })
  })

  it('takes the folder of the copies and its group, both or neither, apart from the folder of the states', () => {
    const copy = { viewRoot: '/srv/view', viewGroup: 'scrum-view' }
    assert.deepEqual(parse(copy), { config: { ...CONFIG, ...copy } })
    const refused = [{ viewRoot: '/srv/view' }, { viewGroup: 'scrum-view' }, { ...copy, viewRoot: 'view' }, { ...copy, viewGroup: 'root' }, { ...copy, viewGroup: 'a group' }, { ...copy, viewRoot: null }, ...['/srv/state', '/srv/state/', '/srv/state/view', '/srv', '/', '/srv/./state', '/srv//state/view', '//srv/state', '/home/svc', '/home/svc/view', '/home/./svc//view', '/home'].map((viewRoot) => ({ ...copy, viewRoot }))]
    for (const change of refused) assert.ok('problem' in parse(change), JSON.stringify(change))
    assert.ok('config' in parse({ ...copy, viewRoot: '/srv/state-view' }), 'a name that only starts like the folder of the states is a folder apart')
  })

  it('keeps the folder of the states apart from the home folder of the service account', () => {
    for (const stateRoot of ['/home/svc', '/home/svc/state', '/home', '/', '/home/./svc//state']) assert.ok('problem' in parse({ stateRoot }), stateRoot)
  })

  it('takes folders that differ in the case of their letters alone for one', () => {
    for (const change of [{ stateRoot: '/Home/svc/state' }, { viewRoot: '/SRV/state/view', viewGroup: 'scrum-view' }]) assert.ok('problem' in parse(change), JSON.stringify(change))
  })

  it('is refused as a whole for an unknown field, a missing one, or a value that is not acceptable', () => {
    const refused = [{ extra: 'x' }, { node: undefined }, { node: 'bin/node' }, { stateRoot: '/srv/../tmp' }, { path: '/usr/bin:.' }, { path: '' }, { serviceHome: '/home/svc\n' }, { serviceUser: 'root' }, { sessionUser: 'svc' }, { sessionUser: 'a b' }, { stateRoot: 7 }, { stateRoot: undefined }, { stateDir: '/srv/state' }]
    for (const change of refused) assert.ok('problem' in parse(change), JSON.stringify(change))
    for (const text of ['', 'not json', '[]', 'null']) assert.ok('problem' in parseFixedConfig(text), text)
  })

  it('is the whole environment that the entry point gives', () => {
    const target: Record<string, string | undefined> = { NODE_OPTIONS: '--require /tmp/x', HOME: '/home/alice', SCRUM_NAME: 'x', GH_TOKEN: 'x', GH_HOST: 'x', GH_CONFIG_DIR: '/tmp/x', GH_PATH: '/tmp/x', GIT_DIR: '/tmp/x', GIT_EXEC_PATH: '/tmp/x', GIT_CONFIG_GLOBAL: '/tmp/x', GIT_SSH_COMMAND: 'x' }
    replaceEnvironment(target, environmentOf(CONFIG, 'loom'))
    assert.deepEqual(target, { PATH: '/usr/bin:/bin', HOME: '/home/svc', SCRUM_STATE_DIR: '/srv/state/loom' })
    replaceEnvironment(target, environmentOf(CONFIG, null))
    assert.deepEqual(target, { PATH: '/usr/bin:/bin', HOME: '/home/svc' })
  })
})

describe('what root alone can change', () => {
  it('is a path whose every name is root\'s and closed to others, through links', () => {
    const facts = factsOf({ '/opt/current': link(), '/opt/one/tool': file(0o755) }, { '/opt/current': 'one' })
    assert.equal(pathProblem('/opt/current/tool', facts), null)
  })

  it('may stand below a sticky folder that a group writes, but is not such a folder itself', () => {
    const facts = factsOf({ '/store': folder(0o1775), '/store/pkg/node': file(0o555) })
    assert.equal(pathProblem('/store/pkg/node', facts), null)
    assert.match(pathProblem('/store', facts) ?? '', /written/)
    const through = factsOf({ '/opt/tool': link(), '/store': folder(0o1777), '/store/pkg': folder() }, { '/opt/tool': '/store/pkg/..' })
    assert.match(pathProblem('/opt/tool', through) ?? '', /written/)
  })

  it('is not a path with a name that another account owns or may write', () => {
    const cases: readonly FileFacts[] = [
      factsOf({ '/opt/x': folder(0o775), '/opt/x/tool': file() }),
      factsOf({ '/opt/x': folder(0o757), '/opt/x/tool': file() }),
      factsOf({ '/opt/x': folder(0o755, 501), '/opt/x/tool': file() }),
      factsOf({ '/opt/x/tool': file(0o666) }),
      factsOf({ '/opt/x/tool': file(0o644, 501) }),
      factsOf({ '/opt/x/tool': link(), '/tmp': folder(0o1777), '/tmp/real': file(0o644, 501) }, { '/opt/x/tool': '/tmp/real' }),
      factsOf({ '/opt/x/tool': link() }, { '/opt/x/tool': '/opt/x/tool' }),
      factsOf({ '/opt/x': folder() }),
    ]
    for (const [at, facts] of cases.entries()) assert.notEqual(pathProblem('/opt/x/tool', facts), null, `case ${at}`)
  })

  it('covers each file of a folder', () => {
    assert.equal(treeProblem('/lib', factsOf({ '/lib/a/b.ts': file() })), null)
    assert.match(treeProblem('/lib', factsOf({ '/lib/a/b.ts': file(0o664) })) ?? '', /b\.ts/)
  })
})

describe('preparing a command of the service account', () => {
  const refusalOf = (change: Partial<ServiceDeps>, name = 'check'): string => {
    const prepared = prepare(name, depsOf(change))
    return 'refusal' in prepared ? prepared.refusal : ''
  }

  it('runs `check` for the session account as the service account', async () => {
    const prepared = prepare('check', depsOf())
    assert.ok('command' in prepared)
    const given = (args: readonly string[]) => ({ programDir: '/lib/abc', args, input: Readable.from([]) })
    const done = await runCommand(prepared, given([]))
    assert.equal(done.status, 0)
    assert.match(done.lines.join('\n'), /^ok: alice may call, svc runs,[^\n]*\ncommit: abc\ncompile cache: none for node [^\n]*\nenvironment: [^\n]*PATH[^\n]*\nenvironment of a child: [^\n]*PATH[^\n]*\nteam loom: ok$/)
    assert.equal((await runCommand(prepared, given(['more']))).status, 2)
  })

  it('refuses a command that is not in the list', () => {
    assert.match(refusalOf({}, 'decide'), /unknown command/)
    assert.match(refusalOf({}, ''), /unknown command/)
    assert.match(refusalOf({}, 'constructor'), /unknown command/)
  })

  it('refuses another account, another caller, and a configuration or program that another account can change', () => {
    assert.match(refusalOf({ uid: 501 }), /service account/)
    for (const callerUid of [undefined, '', '502', '501x']) assert.match(refusalOf({ callerUid }), /session account/)
    assert.match(refusalOf({ readText: () => null }), /no configuration/)
    assert.match(refusalOf({ facts: factsOf({ ...NAMED, '/etc/fixed.json': file(0o666) }, LINKS) }), /fixed\.json/)
    assert.match(refusalOf({ facts: factsOf({ ...NAMED, '/lib/one/src/main.ts': file(0o644, 501) }, LINKS) }), /main\.ts/)
    assert.match(refusalOf({ facts: factsOf(NAMED, { '/lib/one/node': '/tmp/node' }) }), /node of the program/)
  })
})

describe('bin/scrum-service', () => {
  it('hands the program nothing of the caller\'s environment but the caller\'s user id', () => {
    const placed = mkdtempSync(join(tmpdir(), 'scrum-service-'))
    mkdirSync(join(placed, 'bin'))
    mkdirSync(join(placed, 'src', 'service'), { recursive: true })
    copyFileSync(join(ROOT_OF_REPOSITORY, 'bin', 'scrum-service'), join(placed, 'bin', 'scrum-service'))
    chmodSync(join(placed, 'bin', 'scrum-service'), 0o755)
    symlinkSync(process.execPath, join(placed, 'node'))
    writeFileSync(join(placed, 'package.json'), '{"type":"module"}')
    writeFileSync(join(placed, 'src', 'service', 'main.ts'), 'process.stdout.write(JSON.stringify({ env: process.env, argv: process.argv.slice(2), cwd: process.cwd(), umask: process.umask() }))\n')
    writeFileSync(join(placed, 'startup'), 'echo from-startup\n')
    const env = { PATH: '/nowhere', HOME: '/nowhere', NODE_OPTIONS: '--require /nowhere', NODE_PATH: '/nowhere', SCRUM_STATE_DIR: '/nowhere', BASH_ENV: join(placed, 'startup'), ENV: join(placed, 'startup'), 'BASH_FUNC_cd%%': '() { echo from-function; }', SHELLOPTS: 'xtrace', CDPATH: '/', SUDO_UID: '501' }
    const run = spawnSync(join(placed, 'bin', 'scrum-service'), ['check', 'a b'], { env, cwd: placed, encoding: 'utf8' })
    assert.equal(run.status, 0, run.stderr)
    const seen = JSON.parse(run.stdout) as { env: Record<string, string>; argv: string[]; cwd: string; umask: number }
    assert.equal(seen.cwd, '/')
    assert.equal(seen.umask, 0o077)
    // macOS gives every process this one, whatever starts it.
    const { __CF_USER_TEXT_ENCODING: _fromSystem, ...given } = seen.env
    assert.deepEqual(given, { SUDO_UID: '501' })
    assert.deepEqual(seen.argv, ['check', 'a b'])
  })

  it('refuses an unknown command as a process', () => {
    const run = spawnSync(process.execPath, ['--no-warnings', join(ROOT_OF_REPOSITORY, 'src', 'service', 'main.ts'), 'nothing'], { encoding: 'utf8' })
    assert.equal(run.status, 2)
    assert.match(run.stderr, /refused: unknown command/)
  })
})

describe('what is in use', () => {
  const sourceFiles = (dir: string): readonly string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? sourceFiles(join(dir, entry.name)) : [join(dir, entry.name)]))

  it('does not load the service account\'s entry point, which only the adapter that calls it names', () => {
    const source = join(ROOT_OF_REPOSITORY, 'src')
    const outside = [...sourceFiles(source).filter((path) => !relative(source, path).startsWith('service/')), join(ROOT_OF_REPOSITORY, 'bin', 'scrum')]
    const holding = (text: RegExp): readonly string[] => outside.filter((path) => text.test(readFileSync(path, 'utf8'))).map((path) => relative(source, path))
    assert.deepEqual(holding(/service\/(entry|main|fixed-config|commands|command-line)\.ts/), [])
    assert.deepEqual(holding(/scrum-service/), ['adapters/sudo/service-entry.ts'])
  })
})
