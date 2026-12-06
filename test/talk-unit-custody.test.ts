import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseRuntime } from '../src/agency-runtime/config.ts'
import { runRuntime, type RuntimeDeps } from '../src/agency-runtime/handle.ts'
import type { Config } from '../src/config.ts'
import { paths, type Paths } from '../src/store.ts'
import { verifiedDefinition } from '../src/talk/definition.ts'
import { deliverQueued } from '../src/talk/deliver.ts'
import { raiseHighestVersion, readMessage, writeDefinition } from '../src/talk/store.ts'
import { verifyMessage } from '../src/talk/verify.ts'
import { fakePorts } from './fake-ports.ts'
import { config as baseConfig } from './helpers.ts'
import { queue, stored, world, type World } from './talk-fixture.ts'
import { createMessage } from '../src/talk/store.ts'

/** What the definition says for the unit `app`: nothing, or a value in `units[].team.talk.custody`. */
type Says = { readonly kind: 'nothing' } | { readonly kind: 'value'; readonly value: unknown }
const NOTHING: Says = { kind: 'nothing' }
const says = (value: unknown): Says => ({ kind: 'value', value })

const DEVICE_CUSTODIES = ['hardware', 'browser', 'software', null] as const
const UNIT_SAYS: readonly Says[] = [NOTHING, says([]), says(['hardware']), says(['browser']), says(['hardware', 'browser']), says(['hardware', 5]), says('hardware'), says({ 0: 'hardware' })]
const CONFIGURED: readonly (readonly string[])[] = [['hardware'], ['browser'], ['hardware', 'browser'], ['software']]

const isList = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every((one) => typeof one === 'string')

/** The definition of the world with the unit `app` saying `unit`, and another unit `other` saying `elsewhere`. */
function definitionWith(w: World, unit: Says, elsewhere: Says = NOTHING): Record<string, unknown> {
  const team = (says_: Says) => ({ node: 'https://alice.example', ...(says_.kind === 'nothing' ? {} : { talk: { custody: says_.value } }) })
  return { ...w.definition, units: [{ id: 'other', label: 'Other', team: team(elsewhere) }, { id: 'app', label: 'App', team: team(unit) }] }
}

const result = (deviceCustody: string | null, unit: Says, configured: readonly string[], elsewhere: Says = NOTHING) => {
  const w = world({ custody: deviceCustody })
  return verifyMessage(w.message(), w.signedDefinition(definitionWith(w, unit, elsewhere)), { ...w.context, custody: configured })
}
const isTaken = (deviceCustody: string | null, unit: Says, configured: readonly string[], elsewhere: Says = NOTHING): boolean => result(deviceCustody, unit, configured, elsewhere).ok

describe('the custody a team takes messages from: the definition first, the configuration while it says nothing', () => {
  it('reads units[].team.talk.custody of the unit, and a value that is not a list of words as the empty list', () => {
    const w = world()
    const read = (unit: Says) => verifiedDefinition(w.signedDefinition(definitionWith(w, unit)), w.root.publicKey, 0)?.units.find((one) => one.id === 'app')?.talkCustody
    assert.equal(read(NOTHING), null)
    assert.deepEqual(read(says(['hardware', 'browser'])), ['hardware', 'browser'])
    assert.deepEqual(read(says([])), [])
    for (const bad of [['hardware', 5], 'hardware', { 0: 'hardware' }, [''], null]) assert.deepEqual(read(says(bad)), [], JSON.stringify(bad))
    const talkWithoutCustody = { ...w.definition, units: [{ id: 'app', team: { node: 'https://alice.example', talk: {} } }] }
    assert.equal(verifiedDefinition(w.signedDefinition(talkWithoutCustody), w.root.publicKey, 0)?.units[0]?.talkCustody, null)
  })

  it('property: when the definition lists custody for the unit, the configuration changes nothing', () => {
    for (const device of DEVICE_CUSTODIES) {
      for (const unit of UNIT_SAYS.filter((one) => one.kind === 'value')) {
        const outcomes = new Set(CONFIGURED.map((configured) => isTaken(device, unit, configured)))
        assert.equal(outcomes.size, 1, `${device} ${JSON.stringify(unit)}`)
      }
    }
  })

  it('property: when the definition says nothing, the answer is the configuration\'s alone', () => {
    for (const device of DEVICE_CUSTODIES) {
      for (const configured of CONFIGURED) {
        assert.equal(isTaken(device, NOTHING, configured), device !== null && configured.includes(device), `${device} ${configured.join()}`)
      }
    }
  })

  it('property: a device is taken when the list in force holds its custody, and refused as custody otherwise; a device with no custody is never taken', () => {
    for (const device of DEVICE_CUSTODIES) {
      for (const unit of UNIT_SAYS) {
        for (const configured of CONFIGURED) {
          const taken = result(device, unit, configured)
          const inForce = unit.kind === 'nothing' ? configured : isList(unit.value) ? unit.value : []
          const expected = device !== null && inForce.includes(device)
          assert.equal(taken.ok, expected, `${device} ${JSON.stringify(unit)} ${configured.join()}`)
          if (!taken.ok) assert.equal(taken.reason, 'custody')
        }
      }
    }
  })

  it('property: a setting that is there and malformed never lets a device in, whatever the configuration allows', () => {
    for (const bad of [says(['hardware', 5]), says('hardware'), says({ 0: 'hardware' })]) {
      for (const device of DEVICE_CUSTODIES) assert.equal(isTaken(device, bad, ['hardware', 'browser', 'software']), false, `${device} ${JSON.stringify(bad)}`)
    }
  })

  it('property: the setting of another unit never counts', () => {
    for (const device of DEVICE_CUSTODIES) {
      for (const unit of UNIT_SAYS) {
        for (const elsewhere of UNIT_SAYS) {
          assert.equal(isTaken(device, unit, ['hardware'], elsewhere), isTaken(device, unit, ['hardware']), `${device} ${JSON.stringify(unit)} ${JSON.stringify(elsewhere)}`)
        }
      }
    }
  })

  it('the unit is the one whose id is the team the message is for: another unit never counts, and a team with no unit has the configuration\'s list', () => {
    const w = world({ custody: 'browser' })
    const definition = w.signedDefinition({ ...w.definition, units: [{ id: 'app', team: { node: 'x', talk: { custody: ['hardware'] } } }, { id: 'web', team: { node: 'x', talk: { custody: ['browser'] } } }] })
    assert.equal(verifyMessage(w.message(), definition, w.context).ok, false)
    const elsewhere = w.signedDefinition({ ...w.definition, units: [{ id: 'web', team: { node: 'x', talk: { custody: ['browser'] } } }] })
    assert.equal(verifyMessage(w.message(), elsewhere, w.context).ok, false, 'the unit web is not the team app: the configuration (hardware) decides')
    assert.equal(verifyMessage(w.message(), elsewhere, { ...w.context, custody: ['browser'] }).ok, true)
  })
})

describe('the message op and the check at delivery follow the definition', () => {
  let p: Paths
  let w: World
  let config: Config
  const talkDir = (): string => join(p.dir, 'talk')
  const deps = (): RuntimeDeps => ({ p, config, now: new Date('2026-11-29T12:00:00Z'), ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined })
  let counter = 0
  /** Each call is a message of its own: the same id again answers {} and changes nothing. */
  const send = (definition: Record<string, unknown>) => {
    counter += 1
    const id = `00112233445566778899aabbccdd${counter.toString(16).padStart(4, '0')}`
    return JSON.parse(runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'message', signed: w.message({ to: 'SWE1', id }), definition: w.signedDefinition(definition) }), deps()).stdout) as { error?: { message: string } }
  }

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-unit-custody-')))
    w = world({ custody: 'browser' })
    config = { ...baseConfig, runtime: parseRuntime({ talk: { enabled: true, rootKey: w.root.publicKey, owner: 'owner', org: 'acme', team: 'app' } }) } as Config
  })

  it('takes a browser device when the definition lists browser for the unit, though the configuration lists hardware only', () => {
    assert.equal(send(definitionWith(w, NOTHING)).error?.message, 'custody')
    assert.equal(send(definitionWith(w, says(['hardware', 'browser']))).error, undefined)
  })

  it('refuses a browser device when the definition lists hardware only, though the configuration lists browser', () => {
    const wide = { ...config, runtime: parseRuntime({ talk: { enabled: true, rootKey: w.root.publicKey, owner: 'owner', org: 'acme', team: 'app', custody: ['hardware', 'browser'] } }) } as Config
    config = wide
    assert.equal(send(definitionWith(w, NOTHING)).error, undefined)
    assert.equal(send(definitionWith(w, says(['hardware']))).error?.message, 'custody')
  })

  it('reads the unit of the team, not the one orgUnit names, in the op and at delivery', () => {
    const split = { ...config, orgUnit: 'web' } as Config
    const definition = { ...w.definition, units: [{ id: 'app', team: { node: 'x', talk: { custody: ['hardware'] } } }, { id: 'web', team: { node: 'x', talk: { custody: ['browser'] } } }] }
    config = split
    assert.equal(send(definition).error?.message, 'custody', 'the browser device is refused: the unit app lists hardware only')
    createMessage(talkDir(), stored(w, { id: '00112233445566778899aabbccddff01' }))
    writeDefinition(talkDir(), 4, w.signedDefinition({ ...definition, version: 4 }))
    raiseHighestVersion(talkDir(), 4)
    assert.equal(deliverQueued(talkDir(), split, 'SWE1', new Date('2026-11-29T12:00:00Z'), 'sid-1'), null)
    assert.equal(readMessage(talkDir(), '00112233445566778899aabbccddff01')?.refusedBecause, 'custody')
    const allowing = { ...definition, version: 5, units: [{ id: 'app', team: { node: 'x', talk: { custody: ['browser'] } } }, { id: 'web', team: { node: 'x', talk: { custody: ['hardware'] } } }] }
    assert.equal(send(allowing).error, undefined, 'the unit app lists browser: taken, though orgUnit names a unit that lists hardware only')
  })

  it('checks a queued message again at delivery against the newest definition kept: a browser taken out since is refused', () => {
    const wide = { ...config, runtime: parseRuntime({ talk: { enabled: true, rootKey: w.root.publicKey, owner: 'owner', org: 'acme', team: 'app', custody: ['hardware', 'browser'] } }) } as Config
    queue(w, talkDir())
    const newest = w.signedDefinition({ ...definitionWith(w, says(['hardware'])), version: 4 })
    writeDefinition(talkDir(), 4, newest)
    raiseHighestVersion(talkDir(), 4)
    assert.equal(deliverQueued(talkDir(), wide, 'SWE1', new Date('2026-11-29T12:00:00Z'), 'sid-1'), null)
    assert.equal(readMessage(talkDir(), '00112233445566778899aabbccddeeff')?.refusedBecause, 'custody')
  })

  it('delivers it when the newest definition lists browser, whatever the configuration lists', () => {
    createMessage(talkDir(), stored(w))
    writeDefinition(talkDir(), 4, w.signedDefinition({ ...definitionWith(w, says(['hardware', 'browser'])), version: 4 }))
    raiseHighestVersion(talkDir(), 4)
    assert.match(deliverQueued(talkDir(), config, 'SWE1', new Date('2026-11-29T12:00:00Z'), 'sid-1') ?? '', /Agency message/)
  })
})
