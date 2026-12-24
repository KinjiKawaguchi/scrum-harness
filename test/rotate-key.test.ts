import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { parseConfig, type Config } from '../src/config.ts'
import { paths } from '../src/store.ts'
import { lintWorkerKeys } from '../src/tickets/grants.ts'
import { isAddress, MOST_FROMS, oldGrantsOf, rotationScript } from '../src/tickets/rotate-key.ts'
import { rotateKeyCommand } from '../src/tickets/rotate-key-command.ts'
import { config as base, NOW } from './helpers.ts'
import { world as talkWorld } from './talk-fixture.ts'

const PUBLIC = Buffer.alloc(32, 7).toString('base64')

/** A configuration of a team `epic-9` whose Worker's key is made on the machine `box` (hostname `box-1`), with its keys in `keysDir`. */
function teamConfig(keysDir: string, nodeDir?: string, user?: string): Config {
  return parseConfig({
    ...base,
    techlead: 'Lead',
    members: ['Alice'],
    orgUnit: 'epic-9',
    upperLead: { team: 'core', name: 'CoreLead' },
    runtime: { talk: { enabled: true, rootKey: talkWorld().root.publicKey, owner: 'alice', org: 'acme', team: 'epic-9' } },
    launch: { tmuxSession: 'team', members: { Lead: { dir: '/x' }, Alice: { dir: '/x' } }, ticket: { worktrees: '/w', repos: { 'example-org/app': '/r' }, agent: 'Epic9Worker', maxSessions: 4, machines: { box: { hostname: 'box-1', keys: { agency: '/opt/agency/bin/agency', dir: keysDir, ...(nodeDir === undefined ? {} : { nodeDir }) }, ...(user === undefined ? {} : { user }) } } } },
  }) as Config
}

const grant = (fingerprint: string, extra: object = {}) => ({ fingerprint, team: 'acme/epic-9', agent: 'Epic9Worker', state: 'active', expiresAt: '2027-01-19T00:00:00Z', ...extra })

describe('the steps that replace the key of a Worker', () => {
  const rotation = (extra: object = {}) => ({ config: teamConfig('/keys/agent-keys', '/srv/node/data'), configPath: '/teams/epic-9/config.json', machine: 'box', froms: ['127.0.0.1', '203.0.113.7'], stamp: '20261221', old: ['0123456789abcdef'], ...extra })
  const scriptOf = (extra: object = {}): string => {
    const made = rotationScript(rotation(extra))
    assert.ok('script' in made, JSON.stringify(made))
    return made.script
  }

  it('make the key in a new folder, grant it from each address, point the configuration at it, test it, and only then end the old grant', () => {
    const script = scriptOf()
    const at = (text: string): number => script.indexOf(text)
    const order = ['agent-key new', 'agent-key add', 'cp -p "$CONFIG"', 'send-message', 'agent-key revoke']
    assert.deepEqual(order.map(at).toSorted((a, b) => a - b), order.map(at), 'in that order')
    assert.ok(order.every((text) => at(text) > 0))
    assert.match(script, /NEW='\/keys\/agent-keys-20261221'/)
    assert.match(script, /--org 'acme' --team 'epic-9' --as 'Epic9Worker' --key "\$PUB" --days 30 --from '127.0.0.1' --from '203.0.113.7'/)
    assert.match(script, /agent-key add --org/)
    assert.match(script, /--dir '\/srv\/node\/data' agent-key send-message/)
    assert.match(script, /--to-team 'core' --to 'CoreLead'/)
    assert.match(script, /revoke '0123456789abcdef'/)
    assert.ok(at('revoke') > at('send-message') && /then\n[^]*revoke[^]*\nelse/.test(script), 'the old grant is ended only in the branch where the test was taken')
  })

  it('reads the public half only: the key file is named to make, test and find, and never printed or read', () => {
    const script = scriptOf()
    for (const line of script.split('\n').filter((one) => one.includes('$KEY') && !one.startsWith('#'))) assert.match(line, /^(KEY=|if ! as_owner test -e "\$KEY"|  PUB=.*--out "\$KEY"|if .*--key "\$KEY")/, line)
    assert.doesNotMatch(script, /\bcat\b|\bbase64 -d\b.*KEY/)
    assert.match(script, /sed -n 's\/\^Its public key: \/\/p'/)
  })

  it('says when no old grant is named, and why it stops with the old grant kept when the test is not taken', () => {
    const none = scriptOf({ old: [] })
    assert.match(none, /No old grant of this Worker was named/)
    assert.match(scriptOf(), /The node did not take the test message\. The old grant is kept\./)
  })

  it('refuses without addresses (a key takes calls from those only), a team with no lead to test with, or a machine with no keys', () => {
    for (const froms of [[], ['not-an-address'], ['127.0.0.1', '']]) assert.match((rotationScript(rotation({ froms })) as { problem: string }).problem, /--from/)
    assert.match((rotationScript(rotation({ config: { ...teamConfig('/k'), upperLead: undefined } })) as { problem: string }).problem, /names no lead/)
    assert.match((rotationScript(rotation({ machine: 'nowhere' })) as { problem: string }).problem, /launch\.ticket\.machines\.nowhere\.keys is not set/)
    const many = (count: number) => Array.from({ length: count }, (_, index) => `10.0.0.${index + 1}`)
    assert.equal('script' in rotationScript(rotation({ froms: many(MOST_FROMS) })), true)
    assert.match((rotationScript(rotation({ froms: many(MOST_FROMS + 1) })) as { problem: string }).problem, /16 addresses at most/)
    assert.deepEqual([isAddress('127.0.0.1'), isAddress('::1'), isAddress('fe80::1'), isAddress('a;b'), isAddress('1')], [true, true, true, false, false])
  })

  it('name the active grants of the Worker of the team as the ones to end', () => {
    const grants = [grant('aaaaaaaaaaaaaaaa'), grant('bbbbbbbbbbbbbbbb', { state: 'revoked' }), grant('cccccccccccccccc', { agent: 'Other' }), grant('dddddddddddddddd', { team: 'acme/other' })]
    assert.deepEqual(oldGrantsOf(grants, teamConfig('/k')), ['aaaaaaaaaaaaaaaa'])
  })
})

type RunOptions = {
  readonly publicKey?: string
  readonly backup?: string
  /** The account that owns the old key folder, as `stat` names it; none: the account that runs the script */
  readonly owner?: string
  /** `launch.ticket.machines.box.user` */
  readonly user?: string
  /** What the program that stands for `sudo` refuses: every command, or `mkdir` */
  readonly refused?: 'all' | 'mkdir'
  /** Changes the folders before the script runs */
  readonly prepare?: (folders: { readonly old: string; readonly made: string }) => void
}

const program = (path: string, lines: readonly string[]): void => {
  writeFileSync(path, ['#!/bin/bash', ...lines, ''].join('\n'))
  chmodSync(path, 0o755)
}

const linesOf = (file: string): string[] => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [])

/**
 * A folder of programs that stand for `sudo` and, when the old key folder is another account's, for `stat`, so that no second account is needed. The `sudo` records
 * what it is asked, runs it as this account, and notes a folder it makes as the other account's.
 */
function standIns(root: string, keys: string, options: RunOptions): string {
  const path = join(root, 'path')
  mkdirSync(path)
  const refusal = { all: 'exit 1', mkdir: '[ "$1" != mkdir ] || exit 1' }
  program(join(path, 'sudo'), [
    `echo "$*" >> '${join(root, 'sudo.log')}'`,
    'user=$4; shift 5',
    ...(options.refused === undefined ? [] : [refusal[options.refused]]),
    '[ "$1" != mkdir ] || [ -e "${@: -1}" ] || echo "$user" > "${@: -1}.owner"',
    'RUNS_AS=$user exec "$@"',
  ])
  if (options.owner !== undefined) {
    writeFileSync(`${keys}.owner`, options.owner)
    program(join(path, 'stat'), ['folder="${@: -1}"', '[ -d "$folder" ] || exit 1', 'echo "$(cat "$folder.owner" 2>/dev/null || id -un) 700"'])
  }
  return path
}

/** Runs the printed script with a fake `agency` that records what it is asked and as which account, takes or refuses the test message, and prints a public key for `new`. */
function run(isTaken: boolean, options: RunOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), 'scrum-rotate-'))
  const bin = join(root, 'agency')
  const log = join(root, 'calls.log')
  const answer = isTaken ? 'echo \'{"id":"m1","state":"delivered"}\'' : 'exit 1'
  program(bin, [`echo "$@" >> '${log}'`, `echo "$2 \${RUNS_AS:-self}" >> '${join(root, 'accounts.log')}'`, `case "$2" in new) echo "Its public key: ${options.publicKey ?? PUBLIC}";; send-message) ${answer};; esac`])
  const keys = join(root, 'agent-keys')
  const newKeys = `${keys}-20261221`
  mkdirSync(keys, { mode: 0o700 })
  const path = standIns(root, keys, options)
  options.prepare?.({ old: keys, made: newKeys })
  const config = teamConfig(keys, undefined, options.user)
  const configPath = join(root, 'config.json')
  const raw = JSON.parse(JSON.stringify(config)) as Record<string, unknown>
  writeFileSync(configPath, JSON.stringify(raw))
  const machines = (raw.launch as { ticket: { machines: { box: { keys: { agency: string } } } } }).ticket.machines
  machines.box.keys.agency = bin
  writeFileSync(configPath, JSON.stringify(raw))
  if (options.backup !== undefined) writeFileSync(`${configPath}.bak-new-key`, options.backup)
  const before = readFileSync(configPath, 'utf8')
  const made = rotationScript({ config: parseConfigOf(raw), configPath, machine: 'box', froms: ['127.0.0.1'], stamp: '20261221', old: ['0123456789abcdef'] })
  assert.ok('script' in made)
  const result = spawnSync('bash', ['-c', made.script], { encoding: 'utf8', env: { ...process.env, PATH: `${path}:${process.env['PATH']}` } })
  return { root, newKeys, configPath, before, result, calls: linesOf(log), accounts: linesOf(join(root, 'accounts.log')), sudo: linesOf(join(root, 'sudo.log')) }
}
const parseConfigOf = (raw: unknown): Config => parseConfig(raw) as Config

describe('the printed script, run against a program that stands for the node', () => {
  it('ends the old grant and points the configuration at the new folder when the test message is taken', () => {
    const { root, configPath, result, calls } = run(true)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(calls.map((call) => call.split(' ').slice(0, 2).join(' ')), ['agent-key new', 'agent-key add', 'agent-key send-message', 'agent-key revoke'])
    const written = JSON.parse(readFileSync(configPath, 'utf8')) as { launch: { ticket: { machines: { box: { keys: { dir: string } } } } } }
    assert.equal(written.launch.ticket.machines.box.keys.dir, join(root, 'agent-keys-20261221'))
    assert.ok(existsSync(`${configPath}.bak-new-key`))
    assert.equal(existsSync(join(root, 'agent-keys-20261221', 'acme@epic-9@Epic9Worker.key')), false, 'the harness and the script never write the key file themselves: the program does')
  })

  it('leaves the old grant and stops, naming how to undo, when the test message is not taken', () => {
    const { result, calls } = run(false)
    assert.equal(result.status, 1)
    assert.equal(calls.some((call) => call.includes('revoke') && !call.includes('agent-key new')), false, 'the old grant is not ended')
    assert.match(result.stdout, /The old grant is kept/)
    assert.match(result.stdout, /To undo: cp -p/)
    assert.match(result.stdout, /agency agent-key revoke [0-9a-f]{16}/)
  })

  it('stops before it grants anything when no public half was printed', () => {
    const { configPath, before, result, calls } = run(true, { publicKey: '' })
    assert.equal(result.status, 1)
    assert.match(result.stdout, /no public key was printed; stopped/)
    assert.deepEqual(calls.map((call) => call.split(' ').slice(0, 2).join(' ')), ['agent-key new'], 'no grant, no test, no end of the old grant')
    assert.equal(readFileSync(configPath, 'utf8'), before, 'the configuration is not touched')
    assert.equal(existsSync(`${configPath}.bak-new-key`), false)
  })

  it('keeps a backup of the configuration that is there already: a second run does not write over the first one', () => {
    const { configPath, result } = run(true, { backup: 'THE FIRST COPY' })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(readFileSync(`${configPath}.bak-new-key`, 'utf8'), 'THE FIRST COPY')
  })

  it('changes keys.dir of the machine and nothing else of the configuration', () => {
    const { root, configPath, before, result } = run(true)
    assert.equal(result.status, 0, result.stderr)
    const expected = JSON.parse(before) as { launch: { ticket: { machines: { box: { keys: { dir: string } } } } } }
    expected.launch.ticket.machines.box.keys.dir = join(root, 'agent-keys-20261221')
    assert.deepEqual(JSON.parse(readFileSync(configPath, 'utf8')), expected)
    assert.equal(readFileSync(`${configPath}.bak-new-key`, 'utf8'), before, 'the backup is the configuration as it was')
  })
})

describe('the folder the printed script makes the new key in', () => {
  const stoppedFirst = (ran: ReturnType<typeof run>, why: RegExp): void => {
    assert.equal(ran.result.status, 1, ran.result.stderr)
    assert.match(ran.result.stdout, why)
    assert.match(ran.result.stdout, /This run made no key and granted nothing\./)
    assert.deepEqual(ran.calls, [], 'no key is made and no grant is written')
    assert.equal(readFileSync(ran.configPath, 'utf8'), ran.before)
  }

  it('is made by the running account, closed to others, when the old folder is its own', () => {
    for (const user of [undefined, 'team-app']) {
      const ran = run(true, { ...(user === undefined ? {} : { user }), prepare: ({ old }) => chmodSync(old, 0o755) })
      assert.equal(ran.result.status, 0, ran.result.stderr)
      assert.equal(statSync(ran.newKeys).mode & 0o777, 0o700)
      assert.deepEqual(ran.sudo, [])
      assert.deepEqual(ran.accounts, ['new self', 'add self', 'send-message self', 'revoke self'])
    }
  })

  it('and its key are made as the user of the machine when the old folder is that user\'s, who also sends the test message', () => {
    const ran = run(true, { owner: 'team-app', user: 'team-app' })
    assert.equal(ran.result.status, 0, ran.result.stdout + ran.result.stderr)
    assert.deepEqual(ran.accounts, ['new team-app', 'add self', 'send-message team-app', 'revoke self'])
    const asked = ran.sudo.join('\n')
    assert.ok(ran.sudo.every((line) => line.startsWith('-n -H -u team-app -- ')), asked)
    assert.ok(ran.sudo.includes(`-n -H -u team-app -- mkdir -p -m 700 ${ran.newKeys}`), asked)
    assert.ok(ran.sudo.includes(`-n -H -u team-app -- test -e ${join(ran.newKeys, 'acme@epic-9@Epic9Worker.key')}`), 'the folder is closed to the running account, so its owner looks for the key')
  })

  it('is not made when the old folder is of an account the configuration does not name, and no account is taken on', () => {
    for (const user of [undefined, 'other-app']) {
      const ran = run(true, { owner: 'team-app', ...(user === undefined ? {} : { user }) })
      stoppedFirst(ran, /belongs to team-app, which is neither .+ nor the user of the entry of this machine\. Run this as team-app, or, .+ set launch\.ticket\.machines\.box\.user to it/)
      assert.equal(existsSync(ran.newKeys), false)
      assert.deepEqual(ran.sudo, [])
    }
  })

  it('is not made when the running account may not act as the owner', () => {
    const ran = run(true, { owner: 'team-app', user: 'team-app', refused: 'all' })
    stoppedFirst(ran, new RegExp(`${userInfo().username} may not run commands as team-app without a password`))
    assert.equal(existsSync(ran.newKeys), false)
  })

  it('stops the script when the owner cannot make it, or the old folder cannot be looked at', () => {
    stoppedFirst(run(true, { owner: 'team-app', user: 'team-app', refused: 'mkdir' }), /team-app cannot make the folder/)
    stoppedFirst(run(true, { prepare: ({ old }) => rmdirSync(old) }), /cannot look at the key folder/)
  })

  it('stops the script when it is there already and is open to others or of another account', () => {
    stoppedFirst(run(true, { prepare: ({ made }) => { mkdirSync(made); chmodSync(made, 0o750) } }), /is not a folder of .+ closed to the group and others/)
    const anothers = run(true, { owner: 'team-app', user: 'team-app', prepare: ({ made }) => { mkdirSync(made); writeFileSync(`${made}.owner`, 'someone') } })
    stoppedFirst(anothers, /is not a folder of team-app/)
  })
})

describe('scrum epic-team rotate-key', () => {
  function folders() {
    const parent = mkdtempSync(join(tmpdir(), 'scrum-rotate-teams-'))
    for (const [name, config] of [['mine', teamConfig('/keys/mine')], ['epic-9', teamConfig('/keys/agent-keys')]] as const) {
      mkdirSync(join(parent, name, 'cache'), { recursive: true })
      writeFileSync(join(parent, name, 'config.json'), JSON.stringify(config))
    }
    writeFileSync(join(parent, 'epic-9', 'cache', 'agent-grants.json'), JSON.stringify({ at: NOW.toISOString(), grants: [grant('aaaaaaaaaaaaaaaa')] }))
    return paths(join(parent, 'mine'))
  }
  const call = (p: ReturnType<typeof paths>, words: string[], flags: Record<string, string | true>, local = 'box-1') => rotateKeyCommand(p, words, flags, local, NOW)

  it('prints the steps for the team beside this one, naming the active grants of its Worker', () => {
    const made = call(folders(), ['rotate-key', 'epic-9'], { from: '127.0.0.1, 203.0.113.7' })
    assert.equal(made.isOk, true, made.text)
    assert.match(made.text, /revoke 'aaaaaaaaaaaaaaaa'/)
    assert.match(made.text, /--from '127\.0\.0\.1' --from '203\.0\.113\.7'/)
    assert.match(made.text, /CONFIG='.*\/epic-9\/config\.json'/)
    assert.match(made.text, new RegExp(`NEW='/keys/agent-keys-${NOW.toISOString().slice(0, 10).replace(/-/g, '')}'`))
  })

  it('refuses without --from, for a team that is not there, or on a machine that is not the machine of the keys', () => {
    const p = folders()
    assert.match(call(p, ['rotate-key', 'epic-9'], {}).text, /^usage: scrum epic-team rotate-key/)
    assert.match(call(p, ['rotate-key', 'epic-7'], { from: '127.0.0.1' }).text, /no team epic-7/)
    assert.match(call(p, ['rotate-key', 'epic-9'], { from: '127.0.0.1' }, 'elsewhere').text, /none of the machines with keys \(box\) is this machine/)
    assert.match(call(p, ['rotate-key', 'epic-9'], { from: '127.0.0.1', machine: 'box' }, 'elsewhere').text, /box is not this machine: run this on box/)
    assert.match(call(p, ['rotate-key', 'epic-9'], { from: '127.0.0.1', machine: 'other' }).text, /other has no launch\.ticket\.machines\.other\.keys/)
  })
})

describe('M-WORKER-KEY-EXPIRES names the command that prints the steps', () => {
  it('in its fix, with the machine the key was made on when the grant file says', () => {
    const config = teamConfig('/keys/agent-keys')
    const soon = grant('aaaaaaaaaaaaaaaa', { expiresAt: new Date(NOW.getTime() + 5 * 86_400_000).toISOString() })
    const [finding] = lintWorkerKeys({ at: NOW.toISOString(), grants: [soon] }, config, NOW, [{ machine: 'box', publicKey: PUBLIC, fingerprint: 'aaaaaaaaaaaaaaaa' }])
    assert.match(finding?.fix ?? '', /On box: `.*scrum epic-team rotate-key epic-9 --from <the addresses its calls come from> --machine box`/)
    assert.match(finding?.fix ?? '', /end the old grant aaaaaaaaaaaaaaaa/)
  })
})
