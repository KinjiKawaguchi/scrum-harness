import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeCodeLauncher } from '../src/adapters/claude-code/launch.ts'
import { codexLauncher } from '../src/adapters/codex/launch.ts'
import type { Config } from '../src/config.ts'
import { memberCommand } from '../src/members/command.ts'
import { parseLaunch } from '../src/members/config.ts'
import { mcpServerOf } from '../src/members/mcp.ts'
import { planMember } from '../src/members/plan.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base } from './helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'scrum-member-mcp-'))
const brief = join(dir, 'brief.txt')
writeFileSync(brief, 'You are on the team.\n')
const launchWith = (mcp?: unknown) => parseLaunch({ tmuxSession: 'team', ...(mcp === undefined ? {} : { mcp }), members: { SWE1: { dir, brief }, SWE2: { dir, brief, product: 'codex' } } })
const configWith = (mcp?: unknown): Config => ({ ...base, techlead: 'TechLead', members: ['SWE1', 'SWE2'], launch: launchWith(mcp) })
const ON = { org: 'acme', team: 'app' }
const ports = fakePorts({ members: { windows: () => ['home'], start: () => undefined, stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined }, launchers: { 'claude-code': claudeCodeLauncher, codex: codexLauncher } })
const argvOf = (config: Config, name: string): readonly string[] => {
  const planned = planMember(config, name, '/state', '/usr/bin', ports.launchers)
  if ('problem' in planned) throw new Error(planned.problem)
  return planned.plan.argv
}

describe('launch.mcp', () => {
  it('reads an org and a team, and the program, which is agency unless named', () => {
    assert.deepEqual(launchWith(ON)?.mcp, { org: 'acme', team: 'app', command: 'agency' })
    assert.equal(launchWith({ ...ON, command: '/opt/agency/bin/agency' })?.mcp?.command, '/opt/agency/bin/agency')
    assert.equal(launchWith({ ...ON, command: '~/bin/agency' })?.mcp?.command, '~/bin/agency')
    assert.equal(launchWith()?.mcp, undefined)
  })

  it('turns the node\'s MCP off for what does not fit, and keeps the rest of the section', () => {
    const bad: unknown[] = [{ org: 'acme' }, { team: 'app' }, { ...ON, org: 'Acme' }, { ...ON, team: 'a b' }, { ...ON, org: 'x'.repeat(41) }, { ...ON, org: '' }, { ...ON, command: 'two words' }, { ...ON, command: 'rel/agency' }, { ...ON, command: '' }, { ...ON, command: 5 }, { ...ON, extra: 1 }, 'acme', [], null]
    for (const mcp of bad) assert.deepEqual([launchWith(mcp)?.tmuxSession, launchWith(mcp)?.mcp], ['team', undefined], JSON.stringify(mcp))
  })
})

describe('the entry a member is started with', () => {
  it('is the node\'s MCP server with the member\'s own name for --as, and for each member its own', () => {
    assert.deepEqual(mcpServerOf(configWith(ON), 'SWE1'), { command: 'agency', args: ['mcp', '--org', 'acme', '--team', 'app', '--as', 'SWE1'] })
    assert.deepEqual(mcpServerOf(configWith(ON), 'SWE2')?.args.slice(-2), ['--as', 'SWE2'])
    assert.equal(mcpServerOf(configWith(), 'SWE1'), null)
  })

  it('names the program by its absolute path when it is given under the home directory', () => {
    const command = mcpServerOf(configWith({ ...ON, command: '~/bin/agency' }), 'SWE1')?.command ?? ''
    assert.equal(command.startsWith('/'), true)
    assert.equal(command.endsWith('/bin/agency'), true)
  })

  it('goes to a Claude Code member as --mcp-config, before -n so that the brief is never read as a file, and the brief stays last', () => {
    const argv = argvOf(configWith({ ...ON, command: '/opt/agency/bin/agency' }), 'SWE1')
    const at = argv.indexOf('--mcp-config')
    assert.ok(at > 0)
    assert.deepEqual(JSON.parse(argv[at + 1] ?? ''), { mcpServers: { agency: { command: '/opt/agency/bin/agency', args: ['mcp', '--org', 'acme', '--team', 'app', '--as', 'SWE1'] } } })
    assert.equal(argv[at + 2]?.startsWith('-'), true)
    assert.equal(argv.at(-1), 'You are on the team.')
    assert.equal(argv.filter((word) => word === '--mcp-config').length, 1)
  })

  it('goes to a Codex member as -c mcp_servers.agency, a TOML inline table, beside the hooks', () => {
    const argv = argvOf(configWith(ON), 'SWE2')
    const at = argv.findIndex((word) => word.startsWith('mcp_servers.agency='))
    assert.equal(argv[at - 1], '-c')
    assert.equal(argv[at], 'mcp_servers.agency={command="agency",args=["mcp","--org","acme","--team","app","--as","SWE2"]}')
    // The hooks themselves, each under its event's name; `hooks.state`, which says they are on, is a setting beside them.
    assert.equal(argv.filter((word) => /^hooks\.[A-Z]/.test(word)).length, 6)
    assert.equal(argv.at(-1), 'You are on the team.')
  })

  it('is not there without launch.mcp, for either product', () => {
    // The words that give a session the server: Claude Code's `--mcp-config`, and Codex's `mcp_servers.agency` setting. A word that only has "mcp" in a path (the folder of a checkout) is not one.
    for (const name of ['SWE1', 'SWE2']) assert.equal(argvOf(configWith(), name).some((word) => word === '--mcp-config' || word.startsWith('mcp_servers.')), false)
  })

  it('is shown by start --dry-run for each member, with its own name and no other', () => {
    const text = memberCommand(configWith(ON), ports, ['start', 'SWE1', 'SWE2'], { 'dry-run': true })
    const [first = '', second = ''] = text.split(/^(?=SWE\d: in )/m)
    assert.match(first, /^SWE1: [\s\S]*--mcp-config [\s\S]*"--as","SWE1"/)
    assert.match(second, /^SWE2: [\s\S]*mcp_servers\.agency=[\s\S]*"--as","SWE2"/)
    assert.doesNotMatch(first, /SWE2/)
    assert.doesNotMatch(second.replace(/SCRUM_NAME=SWE2/, ''), /SWE1/)
  })
})

describe('scrum member mcp', () => {
  const run = (config: Config, ...words: string[]) => memberCommand(config, ports, ['mcp', ...words], {})

  it('prints the one line a session adds the entry to itself with, for the product it runs', () => {
    assert.equal(run(configWith(ON), 'SWE1'), 'claude mcp add --scope local agency -- agency mcp --org acme --team app --as SWE1')
    assert.equal(run(configWith(ON), 'SWE2'), `codex -c 'mcp_servers.agency={command="agency",args=["mcp","--org","acme","--team","app","--as","SWE2"]}'`)
  })

  it('gives a Codex session the flag that starts it with the entry, and never `codex mcp add`, which would keep one name in ~/.codex for every session', () => {
    const line = run(configWith(ON), 'SWE2')
    assert.doesNotMatch(line, /mcp add/)
    assert.match(line, /^codex -c /)
    const argv = argvOf(configWith(ON), 'SWE2')
    assert.equal(line.slice('codex -c '.length), `'${argv.find((word) => word.startsWith('mcp_servers.agency='))}'`)
  })

  it('works for the lead, who is not among the members, and quotes what a shell would split', () => {
    assert.equal(run(configWith({ ...ON, command: '/opt/my tools/agency' }), 'TechLead'), "claude mcp add --scope local agency -- '/opt/my tools/agency' mcp --org acme --team app --as TechLead")
  })

  it('says so when there is nothing to add, a name that is not the team\'s, or no name', () => {
    assert.match(run(configWith(), 'SWE1'), /launch\.mcp is not set/)
    assert.match(run(configWith(ON), 'stranger'), /no such member or lead/)
    assert.equal(run(configWith(ON)), 'usage: scrum member mcp <name>')
  })

  it('writes nothing and starts nothing', () => {
    const calls: string[] = []
    const watching = fakePorts({ members: { windows: () => (calls.push('windows'), []), start: () => void calls.push('start'), stop: () => void calls.push('stop'), screen: () => null, say: () => void calls.push('say'), press: () => void calls.push('press') } })
    memberCommand(configWith(ON), watching, ['mcp', 'SWE1'], {})
    assert.deepEqual(calls, [])
  })
})
