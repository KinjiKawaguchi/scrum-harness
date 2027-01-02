/** A command of the service account that records a decision: the name it is given under, and `ack` on the state of a team. */
import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { COMMANDS, type Command } from '../src/service/commands.ts'
import { prepare, runCommand } from '../src/service/entry.ts'
import { depsOf } from './service-fixture.ts'

const EXAMPLE = JSON.parse(readFileSync(new URL('../config.example.json', import.meta.url), 'utf8')) as { readonly techlead: string; readonly members: readonly string[] }
const ORG_LEAD = 'OrgLead'

const state = mkdtempSync(join(tmpdir(), 'scrum-service-ack-'))
writeFileSync(join(state, 'config.json'), JSON.stringify({ ...EXAMPLE, freeze: { leads: [ORG_LEAD] } }))
const before = { state: process.env.SCRUM_STATE_DIR, name: process.env.SCRUM_NAME }
process.env.SCRUM_STATE_DIR = state
after(() => {
  for (const [key, value] of [['SCRUM_STATE_DIR', before.state], ['SCRUM_NAME', before.name]] as const) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

const ran = async (command: Command, args: readonly string[], input = '') => {
  const prepared = prepare('fake', depsOf(), new Map([['fake', { ...command, teamsOf: 'none' as const }]]))
  assert.ok('command' in prepared)
  return runCommand(prepared, { programDir: '/lib/one', args, input: Readable.from([input]) })
}

const recorded = (): string => {
  try {
    return readFileSync(join(state, 'acks.json'), 'utf8')
  } catch {
    return ''
  }
}

describe('a command that records a decision', () => {
  const named: Command = { teamsOf: 'none', caller: true, run: () => ({ status: 0, lines: [process.env.SCRUM_NAME ?? ''] }) }

  it('runs under the name of the lead, of a member or of an org lead', async () => {
    for (const name of [EXAMPLE.techlead, EXAMPLE.members[0] ?? '', `${EXAMPLE.techlead} (2)`, ORG_LEAD]) {
      assert.deepEqual(await ran(named, ['--caller', name]), { status: 0, lines: [name] })
    }
  })

  it('does not run without a name, with an empty one or with one the team does not know', async () => {
    const never: Command = { teamsOf: 'none', caller: true, run: () => assert.fail('it must not run') }
    for (const args of [[], ['--caller'], ['--caller', ''], ['--caller', 'Nobody'], ['--caller', ' '], ['--caller', 'a\nb'], ['--caller', 'x'.repeat(81)], ['--caller', EXAMPLE.techlead, '--caller', EXAMPLE.techlead]]) {
      assert.equal((await ran(never, args)).status, 2, JSON.stringify(args))
    }
  })
})

describe('`ack` of the service account', () => {
  const ack = COMMANDS.get('ack') as Command
  const asked = ['B-BLOCK-STALE', 'app#1', '--caller', EXAMPLE.techlead]

  it('records nothing for input that is not a reason alone', async () => {
    for (const input of ['{"reason":"waits","by":"Nobody"}', '{"reason":1}', '"waits"']) {
      assert.equal((await ran(ack, [...asked, '--for', '2h'], input)).status, 2, input)
    }
    assert.match((await ran(ack, [...asked, '--for', '2h'], '{}')).lines[0] ?? '', /^Usage: /)
    assert.match((await ran(ack, asked, '{"reason":"waits"}')).lines[0] ?? '', /^Usage: /)
    assert.equal(recorded(), '')
  })

  it('records what the command line records, with the reason from its input', async () => {
    const done = await ran(ack, [...asked, '--until', '2099-01-01T00:00:00Z'], '{"reason":"made for the test"}')
    assert.deepEqual(done, { status: 0, lines: ['Acknowledged: B-BLOCK-STALE app#1 (until 2099-01-01T00:00:00.000Z) made for the test'] })
    assert.match(recorded(), /"reason":\s*"made for the test"/)
  })
})
