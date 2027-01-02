import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { parseArguments, readInput } from '../src/service/command-line.ts'
import { COMMANDS, type Command } from '../src/service/commands.ts'
import { prepare, runCommand, type ServiceDeps } from '../src/service/entry.ts'
import { CONFIG, depsOf, factsOf, file, folder, link, LINKS, NAMED } from './service-fixture.ts'

const ROOT_OF_REPOSITORY = join(import.meta.dirname, '..')
const LIMIT = { maxBytes: 20, timeoutMs: 200 }

describe('the arguments of a command', () => {
  const shape = { args: [/[a-z]+/], flags: { for: /\d+h/ } }

  it('are taken when each is there once and has the shape of the command', () => {
    assert.deepEqual(parseArguments(shape, ['app', '--for', '2h']), { args: ['app'], flags: { for: '2h' } })
    assert.deepEqual(parseArguments(shape, ['--for', '2h', 'app']), { args: ['app'], flags: { for: '2h' } })
    assert.deepEqual(parseArguments({}, []), { args: [], flags: {} })
  })

  it('are refused when one is missing, more, unknown, given twice, or of another shape', () => {
    const refused = [[], ['app'], ['--for', '2h'], ['app', 'more', '--for', '2h'], ['app', '--for'], ['app', '--for', '2h', '--for', '3h'], ['app', '--until', '2h'], ['app', '--constructor', 'x'], ['app1', '--for', '2h'], ['app', '--for', '2h '], ['app\n', '--for', '2h'], ['a'.repeat(501), '--for', '2h']]
    for (const given of refused) assert.ok('problem' in parseArguments(shape, given), JSON.stringify(given))
    assert.ok('problem' in parseArguments({}, ['x']))
    assert.ok('problem' in parseArguments({ args: [/.*/] }, ['a\u0007']))
  })
})

describe('the arguments of a command that has more flags than it needs', () => {
  const shape = { args: [/[a-z]+/], optional: { for: /\d+h/, until: /\d{4}/ }, switches: ['off'] }

  it('take a flag that may be left out, and one with no value', () => {
    assert.deepEqual(parseArguments(shape, ['app']), { args: ['app'], flags: {} })
    assert.deepEqual(parseArguments(shape, ['--off', 'app', '--until', '2027']), { args: ['app'], flags: { off: '', until: '2027' } })
  })

  it('are refused when such a flag is given twice, is unknown, has no value or another shape, or a flag with no value is given one', () => {
    const refused = [['app', '--off', '--off'], ['app', '--for', '2h', '--for', '2h'], ['app', '--all'], ['app', '--for'], ['app', '--for', '2d'], ['app', '--off', 'yes']]
    for (const given of refused) assert.ok('problem' in parseArguments(shape, given), JSON.stringify(given))
  })
})

describe('the input of a command that states its keys', () => {
  const read = (text: string) => readInput(Readable.from([text]), { maxBytes: 100, timeoutMs: 200, keys: ['reason'] })

  it('is an object of texts under those keys alone', async () => {
    assert.deepEqual(await read('{"reason":"waits"}'), { input: { reason: 'waits' } })
    assert.deepEqual(await read('{}'), { input: {} })
    for (const text of ['{"reason":"waits","by":"bob"}', '{"from":"bob"}', '{"reason":1}', '["waits"]', '"waits"', 'null']) assert.ok('problem' in (await read(text)), text)
  })

  it('says that it was cut off, where it did not come to its end', async () => {
    const open = new PassThrough()
    open.write('{')
    const cut = await readInput(open, LIMIT)
    assert.ok('problem' in cut && cut.isCut === true)
    const whole = await readInput(Readable.from(['{']), LIMIT)
    assert.ok('problem' in whole && whole.isCut === undefined)
  })
})

describe('the input of a command', () => {
  const read = (...chunks: readonly (Buffer | string)[]) => readInput(Readable.from(chunks), LIMIT)

  it('is the JSON value of standard input', async () => {
    assert.deepEqual(await read('{"a":', Buffer.from('1}')), { input: { a: 1 } })
  })

  it('is refused when it is too large, not JSON, not UTF-8, or does not end in time', async () => {
    for (const chunks of [[`"${'x'.repeat(20)}"`], ['{'], [''], [Buffer.from([0x22, 0xff, 0x22])]] as const) assert.ok('problem' in (await read(...chunks)), String(chunks))
    const open = new PassThrough()
    open.write('1')
    assert.ok('problem' in (await readInput(open, LIMIT)))
  })
})

describe('running a command of the list', () => {
  const ran = async (command: Command, args: readonly string[] = [], input = '') => {
    const prepared = prepare('fake', depsOf(), new Map([['fake', command]]))
    assert.ok('command' in prepared)
    return runCommand(prepared, { programDir: '/lib/one', args, input: Readable.from([input]) })
  }
  const echo: Command = { teamsOf: 'none', args: [/\w+/], input: LIMIT, run: ({ args, input }) => ({ status: 0, lines: [JSON.stringify([args, input])] }) }

  it('hands the command what the caller gave, once it is acceptable', async () => {
    assert.deepEqual(await ran(echo, ['one'], '{"a":1}'), { status: 0, lines: ['[["one"],{"a":1}]'] })
  })

  it('does not run it for arguments or input that are not', async () => {
    const never: Command = { teamsOf: 'none', input: LIMIT, run: () => assert.fail('it must not run') }
    assert.equal((await ran(never, ['more'], '1')).status, 2)
    assert.equal((await ran(never, [], 'not json')).status, 2)
  })

  it('answers 2 for input that it refuses, and 1 for input that was cut off', async () => {
    const never: Command = { teamsOf: 'none', input: LIMIT, run: () => assert.fail('it must not run') }
    const prepared = prepare('fake', depsOf(), new Map([['fake', never]]))
    assert.ok('command' in prepared)
    const open = new PassThrough()
    open.write('{')
    assert.equal((await runCommand(prepared, { programDir: '/lib/one', args: [], input: open })).status, 1)
    assert.equal((await ran(never, [], '{')).status, 2)
  })

  it('reads no input for a command that takes none', async () => {
    assert.deepEqual(await ran({ teamsOf: 'none', run: ({ input }) => ({ status: 0, lines: [String(input)] }) }, [], 'not json'), { status: 0, lines: ['undefined'] })
  })

  it('says nothing of what an exception says', async () => {
    const fails: Command = { teamsOf: 'none', run: () => Promise.reject(new Error('the content of a file')) }
    assert.deepEqual(await ran(fails), { status: 1, lines: ['scrum-service: the command failed'] })
  })

  it('has `check`, `acks`, `ack` and `publish` in the list', () => {
    assert.deepEqual([...COMMANDS.keys()], ['check', 'acks', 'ack', 'publish'])
  })
})

describe('the folders the service account relies on', () => {
  const refusalOf = (change: Partial<ServiceDeps>): string => {
    const prepared = prepare('check', depsOf(change))
    return 'refusal' in prepared ? prepared.refusal : ''
  }

  it('refuses a folder of the states that another account can open, or that is not the service account\'s own folder', () => {
    for (const state of [folder(0o750, 900), folder(0o701, 900), folder(0o700), folder(0o700, 501), file(0o600, 900), link()])
      assert.notEqual(refusalOf({ facts: factsOf({ ...NAMED, '/srv/state': state }, { ...LINKS, '/srv/state': '/opt' }) }), '', JSON.stringify(state))
    assert.match(refusalOf({ facts: factsOf({ ...NAMED, '/srv': folder(0o755, 501) }, LINKS) }), /\/srv/)
    assert.equal(refusalOf({ facts: factsOf({ ...NAMED, '/srv': folder(0o700, 900) }, LINKS) }), '')
  })

  it('refuses a home folder of the service account that another account can open, or that is not that account\'s own folder', () => {
    for (const home of [folder(0o750, 900), folder(0o700), folder(0o700, 501), file(0o600, 900)]) assert.match(refusalOf({ facts: factsOf({ ...NAMED, '/home/svc': home }, LINKS) }), /\/home\/svc/, JSON.stringify(home))
  })

  it('refuses a search path with a folder that another account than root can change, or that is not there', () => {
    assert.match(refusalOf({ facts: factsOf({ ...NAMED, '/usr/bin': folder(0o775) }, LINKS) }), /\/usr\/bin/)
    assert.match(refusalOf({ facts: factsOf({ ...NAMED, '/bin': folder(0o755, 900) }, LINKS) }), /\/bin/)
    assert.match(refusalOf({ readText: () => JSON.stringify({ ...CONFIG, path: '/usr/bin:/nowhere' }) }), /nowhere does not exist/)
  })
})

describe('the team of a command', () => {
  const prepared = (args: readonly string[], change: Partial<ServiceDeps> = {}, name = 'acks') => prepare(name, depsOf(change), COMMANDS, args)
  const withTeam = (entry: ReturnType<typeof folder>, links: Readonly<Record<string, string>> = {}) => ({ facts: factsOf({ ...NAMED, '/srv/state/loom': entry }, { ...LINKS, ...links }) })

  it('is named by `--team`, and is the one the command runs for', () => {
    for (const [name, ...flags] of [['acks'], ['publish', '--in-use', 'no'], ['publish', '--in-use', 'yes']] as const) {
      const ready = prepared([...flags, '--team', 'loom'], {}, name)
      assert.ok('command' in ready, JSON.stringify(ready))
      assert.equal(ready.team, 'loom')
    }
  })

  it('is taken from no path, and from no name that is not a team\'s', () => {
    const refused = [[], ['loom'], ['--team'], ['--team', ''], ['--team', '.'], ['--team', '..'], ['--team', '../state'], ['--team', 'loom/..'], ['--team', '/srv/state/loom'], ['--team', 'Loom'], ['--team', '-loom'], ['--team', 'a'.repeat(33)], ['--team', 'loom', '--team', 'loom'], ['--team', 'loom', 'more'], ['--state', 'loom']]
    for (const args of refused) assert.ok('usage' in prepared(args), JSON.stringify(args))
  })

  it('has `publish` say whether the sessions run the program yet', () => {
    for (const args of [['--team', 'loom'], ['--team', 'loom', '--in-use'], ['--team', 'loom', '--in-use', 'maybe']]) assert.ok('usage' in prepared(args, {}, 'publish'), JSON.stringify(args))
  })

  it('has a folder of its own under the folder of the states: a folder, not a link, that the service account alone can open', () => {
    const problemOf = (done: ReturnType<typeof prepared>): string => ('refusal' in done ? done.refusal : '')
    assert.match(problemOf(prepared(['--team', 'seal'])), /\/srv\/state\/seal does not exist/)
    for (const entry of [folder(0o750, 900), folder(0o701, 900), folder(0o700), folder(0o700, 501), file(0o600, 900)]) {
      assert.match(problemOf(prepared(['--team', 'loom'], withTeam(entry))), /\/srv\/state\/loom/, JSON.stringify(entry))
    }
    assert.match(problemOf(prepared(['--team', 'loom'], withTeam(link(900), { '/srv/state/loom': '/home/svc' }))), /not a folder that the service account alone can open/)
  })

  it('is asked of the caller only after the caller is known', () => {
    const done = prepared(['--team', 'seal'], { uid: 501 })
    assert.match('refusal' in done ? done.refusal : '', /service account/)
  })

  it('is each of them for `check`, which says what is wrong with a folder and ends with a failure', async () => {
    const facts = factsOf({ ...NAMED, '/srv/state/seal': folder(0o750, 900), '/srv/state/Notes': folder(0o700, 900) }, LINKS)
    const ready = prepare('check', depsOf({ facts }))
    assert.ok('command' in ready)
    const done = await runCommand(ready, { programDir: '/lib/abc', args: [], input: Readable.from([]) })
    assert.equal(done.status, 1)
    assert.match(done.lines[0] ?? '', /^not ok, /)
    assert.deepEqual(done.lines.filter((line) => line.startsWith('team ')), [
      'team "Notes": this is not the name of a team',
      'team loom: ok',
      'team seal: /srv/state/seal is not a folder that the service account alone can open',
    ])
  })
})

describe('bin/scrum-service', () => {
  it('runs nothing for a caller that limits the size of a file', () => {
    const placed = mkdtempSync(join(tmpdir(), 'scrum-service-limit-'))
    mkdirSync(join(placed, 'bin'))
    mkdirSync(join(placed, 'src', 'service'), { recursive: true })
    copyFileSync(join(ROOT_OF_REPOSITORY, 'bin', 'scrum-service'), join(placed, 'bin', 'scrum-service'))
    chmodSync(join(placed, 'bin', 'scrum-service'), 0o755)
    symlinkSync(process.execPath, join(placed, 'node'))
    writeFileSync(join(placed, 'src', 'service', 'main.ts'), 'process.stdout.write("ran\\n")\n')
    const limited = spawnSync('/bin/sh', ['-c', 'ulimit -f 100; exec "$0" check', join(placed, 'bin', 'scrum-service')], { encoding: 'utf8' })
    assert.equal(limited.status, 1, limited.stdout)
    assert.match(limited.stderr, /size of a file is limited/)
    assert.equal(limited.stdout, '')
    assert.equal(spawnSync(join(placed, 'bin', 'scrum-service'), ['check'], { encoding: 'utf8' }).stdout, 'ran\n')
  })
})

describe('what the entry point loads before it has its environment', () => {
  it('is its own folder and what stands in `trust` alone: a command loads the harness when it runs', () => {
    const work = mkdtempSync(join(tmpdir(), 'scrum-service-loaded-'))
    const recorder = join(work, 'record.mjs')
    writeFileSync(recorder, "import { registerHooks } from 'node:module'\nconst seen = []\nregisterHooks({ resolve: (specifier, context, next) => { const found = next(specifier, context); seen.push(found.url); return found } })\nprocess.on('exit', () => process.stdout.write(JSON.stringify(seen)))\n")
    const source = join(ROOT_OF_REPOSITORY, 'src', 'service')
    const run = spawnSync(process.execPath, ['--no-warnings', '--import', recorder, join(source, 'main.ts'), 'nothing'], { encoding: 'utf8' })
    assert.match(run.stderr, /unknown command/)
    const files = (JSON.parse(run.stdout) as string[]).filter((url) => url.startsWith('file:'))
    assert.ok(files.some((url) => url.endsWith('/src/service/commands.ts')), run.stdout)
    // These read nothing of the environment, and the writer of the copy uses them too, so they stand outside the folder. Each is named, so that another is seen.
    const shared = ['ownership.ts', 'team-id.ts'].map((name) => pathToFileURL(join(ROOT_OF_REPOSITORY, 'src', 'trust', name)).href)
    assert.deepEqual(files.filter((url) => !shared.includes(url) && !url.startsWith(pathToFileURL(`${source}/`).href)), [])
  })
})

describe('the program that is placed', () => {
  it('holds every module that `acks` loads', () => {
    const placed = mkdtempSync(join(tmpdir(), 'scrum-service-placed-'))
    for (const name of ['bin', 'src', 'package.json']) cpSync(join(ROOT_OF_REPOSITORY, name), join(placed, name), { recursive: true })
    writeFileSync(join(placed, 'acks.json'), JSON.stringify([{ rule: 'B-BLOCK-STALE', subject: 'app#1', until: '2099-01-01T00:00:00.000Z', reason: 'made for the test', at: '2026-01-01T00:00:00.000Z' }]))
    const load = "const { COMMANDS } = await import('./src/service/commands.ts'); const done = await COMMANDS.get('acks').run({}); process.stdout.write(done.lines.join())"
    const run = spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', load], { cwd: placed, env: { HOME: placed, SCRUM_STATE_DIR: placed }, encoding: 'utf8' })
    assert.equal(run.stdout, 'B-BLOCK-STALE app#1 until 2099-01-01T00:00:00.000Z: made for the test', run.stderr)
  })
})

describe('scripts/service-sudoers.sh', () => {
  const printed = (...args: readonly string[]) => spawnSync('sh', [join(ROOT_OF_REPOSITORY, 'scripts', 'service-sudoers.sh'), ...args], { encoding: 'utf8' })
  const ENTRY = '/usr/local/libexec/scrum-harness/current/bin/scrum-service'

  it('prints the rule for the entry point alone, without a password and without the environment', () => {
    assert.equal(printed('alice', 'svc').stdout, `Defaults!${ENTRY} env_reset, !setenv\nalice ALL=(svc) NOPASSWD:NOSETENV: ${ENTRY}\n`)
  })

  it('prints nothing for a name that is not an account\'s', () => {
    for (const args of [[], ['alice'], ['alice', 'svc', 'more'], ['root', 'svc'], ['alice', 'root'], ['alice', 'alice'], ['ALL', 'svc'], ['alice', 'svc) ALL'], ['a\nb', 'svc'], ['%wheel', 'svc']]) {
      const done = printed(...args)
      assert.equal(done.status, 2, JSON.stringify(args))
      assert.equal(done.stdout, '')
    }
  })
})
