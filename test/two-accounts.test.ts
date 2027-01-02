import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readDropJson, readTeamUid } from '../src/store.ts'
import { readShellRuns } from '../src/team/shell-wait.ts'

// Two real accounts are needed to show that the user cannot reach the harness user's files: set SCRUM_TWO_ACCOUNTS=<harness user>:<team user> and
// SCRUM_TWO_ACCOUNTS_STATE=<the state folder the script made>. The `team-user` job of the workflow makes both with the script, with `--apply`, and runs this.
const accounts = process.env.SCRUM_TWO_ACCOUNTS?.split(':')
const state = process.env.SCRUM_TWO_ACCOUNTS_STATE
const checkout = process.env.SCRUM_TWO_ACCOUNTS_CHECKOUT ?? ''
const tools = process.env.SCRUM_TWO_ACCOUNTS_TOOLS ?? ''
const script = join(import.meta.dirname, '..', 'scripts', 'setup-team-user.sh')

describe('the team\'s user on a machine set up by the script', { skip: accounts?.length !== 2 || state === undefined || checkout === '' || tools === '' }, () => {
  const [lead = '', team = ''] = accounts ?? []
  const root = state ?? ''
  const asTeam = (...command: string[]): number | null => spawnSync('sudo', ['-n', '-u', team, '--', ...command], { encoding: 'utf8' }).status
  const lay = (relative: string, text: string): string => {
    const path = join(root, relative)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, text, { mode: 0o640 })
    return path
  }
  const setUp = () => spawnSync('sudo', ['-n', 'sh', script, '--user', team, '--lead-user', lead, '--state-dir', root, '--tools-dir', tools, '--checkout', checkout, '--apply'], { encoding: 'utf8' })
  /** What a test left in the drop folders is taken away, as the harness's user, which owns them. */
  const clearDrop = (): void => {
    for (const folder of ['shell-runs', 'auth-refusals', 'identity', 'sessions', 'shown', 'replies', 'inbox']) for (const name of readdirSync(join(root, 'drop', folder))) rmSync(join(root, 'drop', folder, name), { recursive: true, force: true })
  }
  const report = (name: string) => JSON.stringify({ sessionId: name, name: 'app-42', pid: null, run: { since: new Date().toISOString(), command: 'pnpm' } })

  beforeEach(clearDrop)

  it('is an account that is locked, with no password to guess', () => {
    const status = spawnSync('sudo', ['-n', 'passwd', '-S', team], { encoding: 'utf8' }).stdout.trim().split(/\s+/)
    assert.equal(status[1], 'L', `passwd -S: ${status.join(' ')}`)
    const shadow = spawnSync('sudo', ['-n', 'getent', 'shadow', team], { encoding: 'utf8' }).stdout.trim().split(':')[1] ?? ''
    assert.ok(shadow.startsWith('!'), 'the field of the password is locked')
    assert.ok(!shadow.includes('$'), 'and holds no hash')
  })

  it('cannot write, rename, remove or link over the harness user\'s files: the configuration, the records, the shell patterns, the messages, the mark of the script', () => {
    const files = ['config.json', 'cache/ticket-sessions.json', 'cache/shell-patterns', 'talk/inbox.json'].map((name) => lay(name, 'original'))
    files.push(join(root, '.scrum-team-state'))
    for (const file of files) {
      const before = readFileSync(file, 'utf8')
      assert.notEqual(asTeam('sh', '-c', `echo x > '${file}'`), 0, `write ${file}`)
      assert.notEqual(asTeam('mv', file, `${file}.moved`), 0, `mv ${file}`)
      assert.notEqual(asTeam('rm', file), 0, `rm ${file}`)
      assert.notEqual(asTeam('ln', '-sf', '/etc/passwd', file), 0, `ln -sf ${file}`)
      assert.notEqual(asTeam('ln', file, `${file}.hard`), 0, `ln ${file}`)
      assert.equal(readFileSync(file, 'utf8'), before, file)
    }
    for (const folder of ['', 'cache', 'log', 'drop']) assert.notEqual(asTeam('touch', join(root, folder, 'planted')), 0, `touch in ${folder}`)
    assert.notEqual(asTeam('mv', join(root, 'cache'), join(root, 'cache2')), 0)
  })

  it('writes what it reports in the drop folders, and cannot rename or remove the harness user\'s file there', () => {
    const ours = lay('drop/shell-runs/l-owned.json', '{}')
    assert.notEqual(asTeam('mv', ours, `${ours}.moved`), 0)
    assert.notEqual(asTeam('rm', ours), 0)
    assert.notEqual(asTeam('sh', '-c', `echo x > '${ours}'`), 0)
    const note = join(root, 'drop', 'shell-runs', 'u1.json')
    assert.equal(asTeam('sh', '-c', `printf '%s' '${report('u1')}' > '${note}'`), 0)
    const marker = join(root, 'drop', 'team-uid')
    const teamUid = Number(spawnSync('id', ['-u', team], { encoding: 'utf8' }).stdout.trim())
    assert.equal(readTeamUid(marker), teamUid, 'the setup wrote the id of the team\'s user')
    assert.notEqual(asTeam('sh', '-c', `echo 0 > '${marker}'`), 0, 'and the user cannot change it')
    assert.deepEqual(readShellRuns(join(root, 'drop', 'shell-runs'), new Date(), true, new Set(['app-42']), process.getuid?.(), teamUid).map((one) => one.name), ['app-42'])
    // A note of another account than the one written is not counted, and is taken away.
    assert.deepEqual(readShellRuns(join(root, 'drop', 'shell-runs'), new Date(), true, new Set(['app-42']), process.getuid?.(), teamUid + 1, () => undefined), [])
    assert.equal(existsSync(note), false)
    assert.equal(asTeam('sh', '-c', `printf '%s' '${report('u1')}' > '${note}'`), 0)
    assert.equal(asTeam('rm', note), 0)
    assert.equal(asTeam('sh', '-c', `echo x >> '${join(root, 'log', 'errors.log')}'`), 0)
    assert.notEqual(asTeam('rm', join(root, 'log', 'errors.log')), 0)
  })

  it('cannot make the harness user read a link, or a second name of a file, as a report, or write through one', () => {
    const secret = lay('cache/secret.json', report('secret').replace('app-42', 'leaked'))
    const drop = join(root, 'drop', 'shell-runs')
    assert.equal(asTeam('ln', '-s', secret, join(drop, 'soft.json')), 0, 'a link to the harness user\'s file can be made')
    assert.notEqual(asTeam('ln', secret, join(drop, 'hard-of-secret.json')), 0, 'a second name of that file cannot')
    assert.equal(asTeam('sh', '-c', `printf '%s' '${report('own')}' > '${join(drop, 'own.json')}'`), 0)
    assert.equal(asTeam('ln', join(drop, 'own.json'), join(drop, 'second-name.json')), 0, 'a second name of its own file can be made')
    for (const name of ['soft.json', 'own.json', 'second-name.json']) assert.equal(readDropJson(join(drop, name), null), null, name)
    assert.equal(readShellRuns(drop, new Date(), true, new Set(['app-42', 'leaked']), process.getuid?.(), undefined, () => undefined).some((one) => one.sessionId === 'secret'), false, 'the harness user\'s file is never taken as a report')
    assert.equal(readFileSync(secret, 'utf8').includes('leaked'), true, 'the file is as it was')
    assert.equal(existsSync(join(drop, 'soft.json')), false, 'a link is removed')
  })

  it('prints the frame the harness user left for it once, leaves what it said for the harness user to read, and cannot add, change or remove a frame', () => {
    const teamUid = Number(spawnSync('id', ['-u', team], { encoding: 'utf8' }).stdout.trim())
    const name = `${new Date().toISOString().replaceAll(':', '-')}-0123456789ab.json`
    const frame = lay(`drop/inbox/swe1/${name}`, JSON.stringify({ frame: 'a frame for the member', expiresAt: new Date(Date.now() + 600_000).toISOString() }))
    assert.notEqual(asTeam('sh', '-c', `echo x > '${frame}'`), 0, 'write the frame')
    assert.notEqual(asTeam('mv', frame, `${frame}.moved`), 0, 'rename the frame')
    assert.notEqual(asTeam('rm', frame), 0, 'remove the frame')
    assert.notEqual(asTeam('touch', join(root, 'drop', 'inbox', 'swe1', 'planted.json')), 0, 'add a frame')
    assert.notEqual(asTeam('mkdir', join(root, 'drop', 'inbox', 'other')), 0, 'add a folder of frames')
    assert.notEqual(asTeam('mv', join(root, 'drop', 'inbox'), join(root, 'drop', 'inbox2')), 0, 'move the folder away')
    const url = (file: string): string => JSON.stringify(new URL(`file://${join(tools, 'scrum-harness', 'src', file)}`).href)
    const program = `import { paths } from ${url('store.ts')}; import { takeDropFrames, writeDropReply } from ${url('talk/drop-session.ts')}; const p = paths(${JSON.stringify(root)}, ${JSON.stringify(join(root, 'drop'))}); const now = new Date(); console.log(JSON.stringify([takeDropFrames(p, 'swe1', 'sid-1', now), takeDropFrames(p, 'swe1', 'sid-1', now)])); writeDropReply(p, 'sid-1', 'what the member said', new Date())`
    const run = spawnSync('sudo', ['-n', '-u', team, '--', join(tools, 'bin', 'node'), '--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', program], { encoding: 'utf8', timeout: 20_000 })
    assert.equal(run.stdout.trim(), JSON.stringify(['a frame for the member', null]), run.stderr)
    assert.equal(statSync(join(root, 'drop', 'shown', `swe1--${name}`)).uid, teamUid, 'the mark that it was taken is the team user\'s file')
    // The harness user reads them with the group of the team's user that the setup gave it: a process of the harness user started after the setup has it, and the one running this test was started before.
    const here = (file: string): string => JSON.stringify(new URL(`../src/${file}`, import.meta.url).href)
    const reading = `import { readDropJson } from ${here('store.ts')}; import { replyNoteOf, sessionNoteOf } from ${here('talk/drop-session.ts')}; const read = (name) => readDropJson(${JSON.stringify(join(root, 'drop'))} + '/' + name, null, process.getuid(), undefined, ${teamUid}); console.log(JSON.stringify([typeof sessionNoteOf(read('sessions/swe1.json'))?.takenAt, replyNoteOf(read('replies/sid-1.json'))?.text]))`
    const read = spawnSync('sudo', ['-n', '-u', lead, '--', process.execPath, '--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', reading], { encoding: 'utf8', timeout: 20_000 })
    assert.equal(read.stdout.trim(), JSON.stringify(['string', 'what the member said']), `the harness user reads when the frame was taken and what the member said: ${read.stderr}`)
  })

  it('cannot hold the reading of the drop folder with a pipe, or break it with a folder', () => {
    const drop = join(root, 'drop', 'shell-runs')
    assert.equal(asTeam('mkfifo', join(drop, 'pipe.json')), 0)
    assert.equal(asTeam('mkdir', join(drop, 'dir.json')), 0)
    const program = `import { readShellRuns } from ${JSON.stringify(new URL('../src/team/shell-wait.ts', import.meta.url).href)}; console.log(readShellRuns(${JSON.stringify(drop)}, new Date(), true, new Set(['app-42'])).length)`
    const read = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', program], { encoding: 'utf8', timeout: 10_000 })
    assert.equal(read.stdout.trim(), '0', read.stderr)
    assert.ok(existsSync(join(drop, 'dir.json')), 'a folder is left where it is')
    assert.equal(asTeam('rm', '-rf', join(drop, 'pipe.json'), join(drop, 'dir.json')), 0)
  })

  it('is not set up under a home folder that is closed to the team\'s user, and is outside it', () => {
    const home = `/home/${lead}`
    const before = statSync(home).mode & 0o777
    const inside = join(home, 'zz-state')
    chmodSync(home, 0o750)
    try {
      const refused = spawnSync('sudo', ['-n', 'sh', script, '--user', team, '--lead-user', lead, '--state-dir', inside, '--checkout', checkout, '--apply'], { encoding: 'utf8' })
      assert.notEqual(refused.status, 0, refused.stdout)
      assert.match(refused.stderr, new RegExp(`${team} cannot reach ${home}`))
      assert.equal(existsSync(inside), false, 'nothing is made under a folder the user cannot enter')
    } finally {
      chmodSync(home, before)
      spawnSync('sudo', ['-n', 'rm', '-rf', inside])
    }
    const outside = setUp()
    assert.equal(outside.status, 0, outside.stderr)
    assert.equal(asTeam('test', '-x', root), 0, 'the user reaches the state folder outside the home')
    assert.equal(asTeam('test', '-x', join(checkout, 'bin', 'scrum')), 0, 'and the checkout')
  })

  it('is not set up when a path the machine\'s entry names is closed to the team\'s user, a program that cannot read its own code included, and is when they are all open', () => {
    const home = `/home/${lead}`
    const before = statSync(home).mode & 0o777
    const closed = join(home, 'zz-agency')
    const open = mkdtempSync('/var/tmp/scrum-needs-')
    chmodSync(open, 0o755)
    writeFileSync(join(open, 'data.json'), '{}\n', { mode: 0o644 })
    const unreadable = mkdtempSync('/var/tmp/scrum-closed-code-')
    spawnSync('cp', ['-r', join(checkout, 'bin'), join(checkout, 'src'), join(checkout, 'package.json'), unreadable])
    spawnSync('chmod', ['-R', 'a+rX', unreadable])
    chmodSync(unreadable, 0o755)
    chmodSync(join(unreadable, 'src'), 0o700)
    mkdirSync(closed, { mode: 0o755 })
    chmodSync(home, 0o750)
    const run = (...extra: string[]) => spawnSync('sudo', ['-n', 'sh', script, '--user', team, '--lead-user', lead, '--state-dir', root, '--checkout', checkout, ...extra, '--apply'], { encoding: 'utf8' })
    try {
      const needs = run('--needs', closed)
      assert.notEqual(needs.status, 0, needs.stdout)
      assert.match(needs.stderr, new RegExp(`${team} cannot reach ${closed}`))
      const reads = run('--reads', join(closed, 'data.json'))
      assert.notEqual(reads.status, 0, reads.stdout)
      assert.match(reads.stderr, new RegExp(`${team} cannot reach ${closed}/data.json`))
      const code = spawnSync('sudo', ['-n', 'sh', script, '--user', team, '--lead-user', lead, '--state-dir', root, '--checkout', unreadable, '--apply'], { encoding: 'utf8' })
      assert.notEqual(code.status, 0, code.stdout)
      assert.match(code.stderr, new RegExp(`${team} cannot run ${unreadable}/bin/scrum`))
      const fine = run('--needs', open, '--reads', join(open, 'data.json'))
      assert.equal(fine.status, 0, fine.stderr)
    } finally {
      chmodSync(home, before)
      for (const folder of [closed, open, unreadable]) spawnSync('sudo', ['-n', 'rm', '-rf', folder])
    }
  })

  it('finds the programs of the tools folder first, in sessions that run as it and in no other, cannot change them, and runs the checkout there with them', () => {
    // Earlier rows set the account up again with other options, and the rule is what the options of the last run say.
    const reset = setUp()
    assert.equal(reset.status, 0, reset.stderr)
    const pathOf = (...as: string[]): string => spawnSync('sudo', ['-n', ...as, 'sh', '-c', 'printf %s "$PATH"'], { encoding: 'utf8' }).stdout
    assert.ok(pathOf('-u', team, '--').startsWith(`${tools}/bin:`), pathOf('-u', team, '--'))
    assert.ok(pathOf('-H', '-u', team, '--').includes(`/home/${team}/.local/bin`), 'the user\'s own programs follow')
    // The path is the team's user's alone: sudo as root, and sudo as the harness's user, find the system's programs and not the user's or the tools folder.
    for (const as of [[], ['-u', lead]]) {
      const path = pathOf(...as, '--')
      assert.equal(path.includes(tools), false, `sudo ${as.join(' ')}: ${path}`)
      assert.equal(path.includes(`/home/${team}`), false, `sudo ${as.join(' ')}: ${path}`)
    }
    const systemPath = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
    const rule = spawnSync('sudo', ['-n', 'cat', `/etc/sudoers.d/scrum-team-${team}`], { encoding: 'utf8' }).stdout
    assert.equal(rule, `${lead} ALL=(${team}) NOPASSWD: ALL\nDefaults>${team} secure_path="${tools}/bin:/home/${team}/.local/bin:/home/${team}/.cargo/bin:${systemPath}"\n`, 'the file is the two lines and no others')
    const version = spawnSync('sudo', ['-n', '-H', '-u', team, '--', 'node', '--version'], { encoding: 'utf8' })
    assert.equal(version.stdout.trim(), process.version, version.stderr)
    const help = spawnSync('sudo', ['-n', '-H', '-u', team, '--', join(checkout, 'bin', 'scrum'), 'help'], { encoding: 'utf8' })
    assert.equal(help.status, 0, help.stderr)
    assert.notEqual(asTeam('sh', '-c', `echo x > '${tools}/bin/node'`), 0, 'a program there is not the user\'s to change')
    assert.notEqual(asTeam('sh', '-c', `echo x > '${tools}/bin/evil'`), 0, 'nor is the folder')
    assert.equal(statSync(join(tools, 'bin', 'node')).uid, process.getuid?.(), 'the harness user\'s own file')
    // The copy of the harness's checkout in the folder is run by the harness's user (the node's ssh command names it) as well as by the team's user: nothing in it, nor the link, nor the folder, is the team's to change.
    const copy = readlinkSync(join(tools, 'scrum-harness'))
    assert.match(copy, /^checkouts\//)
    const attempts: ReadonlyArray<readonly [string, readonly string[]]> = [
      ['write the program of the checkout', ['sh', '-c', `echo x >> '${tools}/scrum-harness/bin/scrum'`]],
      ['write a source file of it', ['sh', '-c', `echo x >> '${tools}/scrum-harness/src/cli.ts'`]],
      ['make a file in its source folder', ['touch', `${tools}/scrum-harness/src/planted.ts`]],
      ['make a file in its folder', ['touch', `${tools}/${copy}/planted`]],
      ['make a file among the checkouts', ['touch', `${tools}/checkouts/planted`]],
      ['make a folder among the checkouts', ['mkdir', `${tools}/checkouts/planted`]],
      ['point the link elsewhere', ['ln', '-sfn', '/tmp', `${tools}/scrum-harness`]],
      ['remove the link', ['rm', '-f', `${tools}/scrum-harness`]],
      ['make a file in the tools folder', ['touch', `${tools}/planted`]],
    ]
    for (const [what, command] of attempts) assert.notEqual(asTeam(...command), 0, `the team's user cannot ${what}`)
    assert.equal(readlinkSync(join(tools, 'scrum-harness')), copy, 'the link is where it was')
  })

  it('does not publish as root, and refuses a tools folder under a folder that others can write', () => {
    const publish = join(import.meta.dirname, '..', 'scripts', 'publish-team-tools.sh')
    const asRoot = spawnSync('sudo', ['-n', 'sh', publish, '--tools-dir', tools, '--checkout', checkout, '--apply'], { encoding: 'utf8' })
    assert.equal(asRoot.status, 2, asRoot.stderr)
    const open = mkdtempSync(join(tmpdir(), 'scrum-tools-open-'))
    chmodSync(open, 0o777)
    const refused = spawnSync('sh', [script, '--user', 'team-ancestor', '--lead-user', lead, '--tools-dir', join(open, 'tools')], { encoding: 'utf8' })
    assert.equal(refused.status, 2, refused.stderr)
    assert.match(refused.stderr, /can be written by the group or others/)
    chmodSync(open, 0o755)
    assert.equal(spawnSync('sh', [script, '--user', 'team-ancestor', '--lead-user', lead, '--tools-dir', join(open, 'tools')], { encoding: 'utf8' }).status, 0)
  })

  it('is not set up again over a pipe, a folder, a link or a second name in a drop folder, and is once they are gone', () => {
    const drop = join(root, 'drop', 'auth-refusals')
    const own = join(drop, 'own.json')
    const odd: ReadonlyArray<readonly [string, readonly string[]]> = [
      ['pipe', ['mkfifo', join(drop, 'pipe.json')]],
      ['folder', ['mkdir', join(drop, 'dir.json')]],
      ['link', ['ln', '-s', '/etc', join(drop, 'link.json')]],
      ['second name', ['sh', '-c', `printf x > '${own}' && ln '${own}' '${join(drop, 'second.json')}'`]],
    ]
    for (const [what, make] of odd) {
      assert.equal(asTeam(...make), 0, `makes a ${what}`)
      const again = setUp()
      assert.notEqual(again.status, 0, `${what}: ${again.stderr}`)
      assert.match(again.stderr, /not a plain file with one name/, what)
      assert.equal(asTeam('sh', '-c', `rm -rf '${join(drop, 'pipe.json')}' '${join(drop, 'dir.json')}' '${join(drop, 'link.json')}' '${join(drop, 'second.json')}' '${own}'`), 0)
    }
    const done = setUp()
    assert.equal(done.status, 0, done.stderr)
  })

  it('runs its hooks for every event with what they report in the drop folders, and writes nothing else of the harness\'s', () => {
    // The owner's file, as an editor makes it: closed, and of the owner's own group. The setup gives it the group of the team's user and the mode that group reads.
    const config = join(root, 'config.json')
    rmSync(config, { force: true })
    writeFileSync(config, readFileSync(join(import.meta.dirname, '..', 'config.example.json'), 'utf8'), { mode: 0o600 })
    assert.equal(spawnSync('chgrp', [lead, config]).status, 0)
    assert.notEqual(asTeam('cat', config), 0, 'the user cannot read it before')
    const set = setUp()
    assert.equal(set.status, 0, set.stderr)
    assert.equal(spawnSync('stat', ['-c', '%G:%a', config], { encoding: 'utf8' }).stdout.trim(), `${team}:640`)
    assert.equal(asTeam('cat', config), 0, 'and can read it after')
    const cli = join(checkout, 'src', 'cli.ts')
    const env = ['env', `SCRUM_STATE_DIR=${root}`, `SCRUM_DROP_DIR=${join(root, 'drop')}`, 'SCRUM_NAME=SWE1']
    for (const event of ['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'Notification', 'Stop']) {
      const done = spawnSync('sudo', ['-n', '-u', team, ...env, process.execPath, '--experimental-strip-types', '--no-warnings', cli, 'hook', event], { encoding: 'utf8', input: JSON.stringify({ session_id: 'u-session', hook_event_name: event, tool_name: 'Read', tool_input: {}, stop_hook_active: false }), timeout: 30_000 })
      assert.equal(done.status, 0, `${event}: ${done.stderr}`)
      assert.doesNotMatch(done.stderr, /EACCES|permission denied/i, event)
    }
    const errors = existsSync(join(root, 'log', 'errors.log')) ? readFileSync(join(root, 'log', 'errors.log'), 'utf8') : ''
    assert.deepEqual(readdirSync(join(root, 'drop', 'identity')), ['u-session.json'], `its identity is kept where it can write; the log of errors: ${errors}`)
    assert.equal(existsSync(join(root, 'cache', 'heartbeats')), false, 'no heartbeat is written in the harness\'s folders')
  })

  it('has a start folder it can write and empty, and a folder above it it cannot write; and its key folder is closed to the harness user as to any other account', () => {
    const start = `/var/lib/scrum-start/${team}`
    assert.equal(asTeam('sh', '-c', `echo x > '${start}/probe.sh' && rm '${start}/probe.sh'`), 0)
    assert.notEqual(asTeam('touch', '/var/lib/scrum-start/planted'), 0)
    const keys = `/home/${team}/.local/share/agency/agent-keys`
    assert.equal(asTeam('sh', '-c', `echo key > '${keys}/probe.key'`), 0)
    assert.throws(() => readdirSync(keys), /EACCES/)
    assert.equal(asTeam('rm', `${keys}/probe.key`), 0)
  })
})
