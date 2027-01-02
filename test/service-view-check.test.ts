import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FixedConfig } from '../src/service/fixed-config.ts'
import { viewReport, type Account } from '../src/service/view-check.ts'
import { CONFIG } from './service-fixture.ts'

const ME = process.getuid?.() ?? 0
const OWNER: Account = { uid: ME, gids: [process.getgid?.() ?? 0] }

function machine(marked: ((roots: { stateRoot: string; viewRoot: string }) => unknown) | null) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'scrum-view-check-')))
  const [stateRoot, viewRoot] = [join(top, 'state'), join(top, 'view')]
  for (const folder of [stateRoot, viewRoot]) mkdirSync(folder)
  const path = join(top, 'view.json')
  if (marked !== null) writeFileSync(path, JSON.stringify(marked({ stateRoot, viewRoot })), { mode: 0o644 })
  const config: FixedConfig = { ...CONFIG, stateRoot, viewRoot, viewGroup: 'views' }
  return { top, viewRoot, config, marker: { path, owners: [ME] } }
}

describe('what `check` says of the copies', () => {
  it('is nothing on a machine with no marker and no folder of copies', () => {
    const { config, marker } = machine(null)
    const { viewRoot: _root, viewGroup: _group, ...without } = config
    assert.deepEqual(viewReport(without, { marker, teams: ['loom'], session: null }), { isSound: true, lines: [] })
  })

  it('is that they are not switched on while there is no marker', () => {
    const { config, marker } = machine(null)
    assert.deepEqual(viewReport(config, { marker, teams: [], session: OWNER }), { isSound: true, lines: ['copies: not switched on (there is no view.json)'] })
  })

  it('is ok where the marker and the configuration name the same folders', () => {
    const { config, marker } = machine((roots) => roots)
    assert.deepEqual(viewReport(config, { marker, teams: [], session: OWNER }), { isSound: true, lines: ['copies: ok'] })
  })

  it('is each folder that the two name apart, and a configuration with no folder of copies', () => {
    const { top, config, marker } = machine((roots) => ({ ...roots, viewRoot: `${roots.viewRoot}-other` }))
    const report = viewReport(config, { marker, teams: [], session: OWNER })
    assert.deepEqual([report.isSound, report.lines], [false, [`copies: view.json names ${top}/view-other as \`viewRoot\`, and the configuration ${top}/view`]])
    const { viewRoot: _root, viewGroup: _group, ...without } = config
    assert.match(viewReport(without, { marker, teams: [], session: OWNER }).lines.join(), /names no `viewRoot`/)
  })

  it('is a marker that cannot be read', () => {
    const { config, marker } = machine(() => 'no folders')
    assert.match(viewReport(config, { marker, teams: [], session: OWNER }).lines.join(), /does not name the folder of the states/)
  })

  it('is a folder above the states that the session account cannot pass through, and an account that is not known', () => {
    const { top, config, marker } = machine((roots) => roots)
    chmodSync(top, 0o700)
    const report = viewReport(config, { marker, teams: [], session: { uid: ME + 1, gids: [] } })
    assert.equal(report.isSound, false)
    assert.match(report.lines.join(), /the session account cannot pass through \//)
    assert.match(viewReport(config, { marker, teams: [], session: null }).lines.join(), /cannot be told/)
  })

  it('names the copies of no team, which stay', () => {
    const { viewRoot, config, marker } = machine((roots) => roots)
    for (const name of ['loom', 'gone']) mkdirSync(join(viewRoot, name))
    const report = viewReport(config, { marker, teams: ['loom'], session: OWNER })
    assert.deepEqual([report.isSound, report.lines.length, report.lines[0]], [true, 2, 'copies: ok'])
    assert.match(report.lines[1] ?? '', /^copy "gone": no team has a state folder of this name/)
    assert.ok(existsSync(join(viewRoot, 'gone')))
  })
})
