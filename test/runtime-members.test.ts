import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runRuntime, type RuntimeDeps } from '../src/agency-runtime/handle.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { writeJson } from '../src/store.ts'
import { paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'scrum-members-work-'))
const launch = { tmuxSession: 'team', defaults: {}, members: { Lead: { dir }, Alice: { dir }, Bob: { dir }, Carol: { dir } } }
const config = parseConfig({ ...base, techlead: 'Lead', members: ['Alice', 'Bob', 'Carol'], launch }) as Config
const call = (op: string) => JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op })
const parse = (stdout: string) => JSON.parse(stdout) as { result?: any; error?: { status: number; message: string } }

function ask(windows: readonly string[] | null, records: { sources?: readonly object[]; standby?: readonly object[] } = {}) {
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-members-state-')))
  if (records.sources !== undefined) writeJson(p.memberSources, records.sources)
  if (records.standby !== undefined) writeJson(p.memberStandby, records.standby)
  const deps: RuntimeDeps = {
    p, config, now: NOW, spawnRefresh: () => undefined, spawnUsageIndex: () => undefined,
    ports: fakePorts({ members: { windows: () => windows, start: () => undefined, stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined } }),
  }
  return runRuntime(call('members'), deps)
}

describe('the members op', () => {
  it('answers each configured member with its four facts: running, the source it runs on, and its standby', () => {
    const output = ask(['Lead', 'Alice', 'Carol'], {
      sources: [{ name: 'Alice', source: 'acct-a', state: 'under', at: '2026-10-07T00:00:00.000Z' }, { name: 'Carol', source: '', state: 'refused', at: '2026-10-07T00:00:00.000Z', reason: 'every source is at its limit' }],
      standby: [{ name: 'Alice', reason: 'waiting for review', since: '2026-10-07T01:00:00.000Z', by: 'Lead' }],
    })
    assert.equal(output.exitCode, 0)
    assert.deepEqual(parse(output.stdout).result, {
      members: [
        { name: 'Lead', running: true, source: null, standby: null },
        { name: 'Alice', running: true, source: 'acct-a', standby: { reason: 'waiting for review', since: '2026-10-07T01:00:00.000Z' } },
        { name: 'Bob', running: false, source: null, standby: null },
        { name: 'Carol', running: true, source: null, standby: null },
      ],
      tickets: [],
    })
  })

  it('names a source only while the member runs, never one a member that stopped had', () => {
    const output = ask(['Lead'], { sources: [{ name: 'Alice', source: 'acct-a', state: 'under', at: '2026-10-07T00:00:00.000Z' }] })
    assert.deepEqual(parse(output.stdout).result.members.find((one: { name: string }) => one.name === 'Alice'), { name: 'Alice', running: false, source: null, standby: null })
  })

  it('leaves out a standby that has expired, and gives only the four fields, whatever else the record holds', () => {
    const output = ask(['Alice'], { standby: [{ name: 'Alice', reason: 'a pause', since: '2026-10-07T01:00:00.000Z', until: '2026-10-09T02:00:00.000Z', by: 'Lead', isBudgetHold: true }, { name: 'Bob', reason: 'over', since: '2026-10-06T00:00:00.000Z', until: '2026-10-06T01:00:00.000Z', by: 'Lead' }] })
    const members = parse(output.stdout).result.members as Record<string, unknown>[]
    assert.deepEqual(members.map((one) => Object.keys(one)), members.map(() => ['name', 'running', 'source', 'standby']))
    assert.deepEqual(members.find((one) => one.name === 'Bob')?.standby, null)
    assert.deepEqual(members.find((one) => one.name === 'Alice')?.standby, { reason: 'a pause', since: '2026-10-07T01:00:00.000Z' })
  })

  it('answers with nobody running when the host cannot be read and no session is known', () => {
    const output = ask(null)
    assert.deepEqual(parse(output.stdout).result.members.map((one: { running: boolean }) => one.running), [false, false, false, false])
  })

  it('is listed by describe, and takes no input', () => {
    const output = runRuntime(call('describe'), { p: paths(mkdtempSync(join(tmpdir(), 'scrum-members-state-'))), config, now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined })
    assert.ok(parse(output.stdout).result.ops.includes('members'))
  })
})
