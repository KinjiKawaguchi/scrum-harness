import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FixedConfig } from '../src/service/fixed-config.ts'
import { markerProblems, viewReport as reportOf, type Account, type ViewFacts } from '../src/service/view-check.ts'
import { CONFIG } from './service-fixture.ts'

const ME = process.getuid?.() ?? 0
const OWNER: Account = { uid: ME, gids: [process.getgid?.() ?? 0], groups: ['views'] }

type Marked = { readonly stateRoot: string; readonly viewRoot: string; readonly dropRoot: string; readonly serviceUid: number }

/** `check` as the service account of the test runs it, which is the account of the test. */
const viewReport = (config: FixedConfig, facts: Omit<ViewFacts, 'service'> & { readonly service?: number }) => reportOf(config, { service: ME, ...facts })

function machine(marked: ((roots: Marked) => unknown) | null) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'scrum-view-check-')))
  const [stateRoot, viewRoot, dropRoot] = [join(top, 'state'), join(top, 'view'), join(top, 'drop')]
  for (const folder of [stateRoot, viewRoot, dropRoot, join(dropRoot, 'loom')]) mkdirSync(folder)
  for (const name of ['shell-runs', 'auth-refusals', 'identity', 'sessions', 'shown', 'replies', 'log', 'timeline']) mkdirSync(join(dropRoot, 'loom', name))
  const path = join(top, 'view.json')
  if (marked !== null) writeFileSync(path, JSON.stringify(marked({ stateRoot, viewRoot, dropRoot, serviceUid: ME })), { mode: 0o644 })
  const shellRoots = join(top, 'view-roots')
  writeFileSync(shellRoots, `${stateRoot}\n${viewRoot}\n`)
  const config: FixedConfig = { ...CONFIG, stateRoot, viewRoot, viewGroup: 'views' }
  return { top, viewRoot, dropRoot, shellRoots, config, marker: { path, owners: [ME] } }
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
    const { top, shellRoots, config, marker } = machine((roots) => ({ ...roots, viewRoot: `${roots.viewRoot}-other` }))
    // Root's file for `bin/scrum` goes with the marker.
    writeFileSync(shellRoots, `${top}/state\n${top}/view-other\n`)
    const report = viewReport(config, { marker, teams: [], session: OWNER })
    assert.deepEqual([report.isSound, report.lines], [false, [`copies: view.json names ${top}/view-other as \`viewRoot\`, and the configuration ${top}/view`]])
    const { viewRoot: _root, viewGroup: _group, ...without } = config
    assert.match(viewReport(without, { marker, teams: [], session: OWNER }).lines.join(), /names no `viewRoot`/)
  })

  it('is a marker that cannot be read', () => {
    const { config, marker } = machine(() => 'no folders')
    assert.match(viewReport(config, { marker, teams: [], session: OWNER }).lines.join(), /does not name the folder of the states.*each tool call on this machine/)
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

  it('is a marker that the service account reads and the session account cannot', () => {
    const { config, marker } = machine((roots) => roots)
    // A folder every account can reach, as the one of the marker is: the test's own temporary folder is closed to others.
    const open = realpathSync(mkdtempSync('/tmp/scrum-marker-'))
    const path = join(open, 'view.json')
    const other: Account = { uid: ME + 1, gids: [], groups: ['views'] }
    const said = (folderMode: number, fileMode: number): readonly string[] => {
      chmodSync(open, folderMode)
      chmodSync(path, fileMode)
      return viewReport(config, { marker: { path, owners: [ME] }, teams: [], session: other }).lines.filter((line) => line.includes('view.json: '))
    }
    try {
      writeFileSync(path, readFileSync(marker.path))
      assert.deepEqual(said(0o755, 0o644), [])
      assert.match(said(0o755, 0o600).join(), /^copies: the session account cannot read \S+view\.json: until it is mended, each tool call on this machine/)
      assert.match(said(0o700, 0o644).join(), /^copies: the session account cannot pass through \S+, on the way to view\.json: until it is mended/)
    } finally {
      rmSync(open, { recursive: true, force: true })
    }
  })

  it('is a marker that does not give the number of the account that writes the copies, or gives another', () => {
    for (const marked of [({ serviceUid: _uid, ...roots }: Marked) => roots, (roots: Marked) => ({ ...roots, serviceUid: ME + 1 })]) {
      const { config, marker } = machine(marked)
      const report = viewReport(config, { marker, teams: ['loom'], session: OWNER })
      assert.equal(report.isSound, false)
      assert.match(report.lines.join(), /`serviceUid`.*each tool call of a team that is judged from a copy is refused where node is asked about it/)
    }
  })

  it('is a marker that names no folder the sessions write in, and a team with no folder below it', () => {
    const unnamed = machine(({ dropRoot: _drop, ...roots }) => roots)
    assert.match(viewReport(unnamed.config, { marker: unnamed.marker, teams: ['loom'], session: OWNER }).lines.join(), /names no `dropRoot`/)
    const { dropRoot, config, marker } = machine((roots) => roots)
    const report = viewReport(config, { marker, teams: ['loom', 'seal'], session: OWNER })
    assert.deepEqual([report.isSound, report.lines.filter((line) => line.startsWith('copies:'))], [false, [`copies: the folder ${dropRoot}/seal, which the sessions of a team write in, cannot be found`]])
  })

  it('is a folder of a team that the session account cannot write in, or that is not there', () => {
    const { dropRoot, config, marker } = machine((roots) => roots)
    chmodSync(join(dropRoot, 'loom', 'shown'), 0o500)
    rmSync(join(dropRoot, 'loom', 'log'), { recursive: true })
    const report = viewReport(config, { marker, teams: ['loom'], session: OWNER })
    chmodSync(join(dropRoot, 'loom', 'shown'), 0o700)
    assert.deepEqual([report.isSound, report.lines], [false, [`copies: in ${dropRoot}/loom, these are not folders the session account can write in: shown, log`]])
  })

  it('is a file of root for `bin/scrum` that another account can write, although it names the folders', () => {
    const { shellRoots, config, marker } = machine((roots) => roots)
    chmodSync(shellRoots, 0o666)
    const report = viewReport(config, { marker, teams: [], session: OWNER })
    assert.equal(report.isSound, false)
    assert.match(report.lines.join(), /view-roots/)
  })

  it('is a file of root for `bin/scrum` that names other folders, and says where there is none, which stops nothing', () => {
    const { top, shellRoots, config, marker } = machine((roots) => roots)
    writeFileSync(shellRoots, `${top}/state\n${top}/elsewhere\n`)
    const other = viewReport(config, { marker, teams: [], session: OWNER })
    assert.deepEqual([other.isSound, other.lines], [false, [`copies: ${shellRoots} does not name the folders that view.json names`]])
    rmSync(shellRoots)
    const without = viewReport(config, { marker, teams: [], session: OWNER })
    assert.deepEqual([without.isSound, without.lines[0], without.lines.length], [true, 'copies: ok', 2])
    assert.match(without.lines[1] ?? '', /there is no \S+view-roots, so each tool call/)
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
