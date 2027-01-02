import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FixedConfig } from '../src/service/fixed-config.ts'
import { markerProblems, viewReport, type Account } from '../src/service/view-check.ts'
import { CONFIG } from './service-fixture.ts'

const ME = process.getuid?.() ?? 0
const OWNER: Account = { uid: ME, gids: [process.getgid?.() ?? 0], groups: ['views'] }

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
    const report = viewReport(config, { marker, teams: [], session: { uid: ME + 1, gids: [], groups: ['views'] } })
    assert.equal(report.isSound, false)
    assert.match(report.lines.join(), /the session account cannot pass through \//)
    assert.match(viewReport(config, { marker, teams: [], session: null }).lines.join(), /cannot be told/)
  })

  it('is a session account that is not in the group of the copies, or cannot pass through their folder', () => {
    const { viewRoot, config, marker } = machine((roots) => roots)
    const out = viewReport(config, { marker, teams: [], session: { ...OWNER, groups: ['other'] } })
    assert.deepEqual([out.isSound, out.lines], [false, ['copies: the session account is not in the group views, which reads the copies']])
    // Its owner may list it and may not pass through it, which every folder above allows.
    chmodSync(viewRoot, 0o600)
    const closed = viewReport(config, { marker, teams: [], session: OWNER })
    chmodSync(viewRoot, 0o700)
    assert.match(closed.lines.join(), /cannot pass through \S+\/view, on the way to the copies/)
  })

  it('takes two spellings of one folder for the same', { skip: !existsSync(tmpdir().toUpperCase()) && 'this file system tells letters of another case apart' }, () => {
    const { config, marker } = machine(({ stateRoot, viewRoot }) => ({ stateRoot: stateRoot.toUpperCase(), viewRoot: viewRoot.toUpperCase() }))
    assert.deepEqual(markerProblems(marker, config), [])
  })

  it('holds the folders a program is placed with against the marker, where there is one', () => {
    const { config, marker } = machine((roots) => roots)
    assert.deepEqual(markerProblems(marker, config), [])
    assert.match(markerProblems(marker, { ...config, viewRoot: `${config.viewRoot}-other` }).join(), /as `viewRoot`, and the configuration/)
    assert.deepEqual(markerProblems(machine(null).marker, config), [])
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
