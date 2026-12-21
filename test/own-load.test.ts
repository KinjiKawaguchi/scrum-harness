import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { machineProbe } from '../src/adapters/system/machine-load.ts'
import { ownLoadPerCpu, ownRunnableProcesses } from '../src/adapters/system/own-load.ts'
import type { Run } from '../src/adapters/run.ts'

/** A `ps` that answers with the rows given (`parent state`), and records how it was asked. */
function psWith(rows: readonly string[], status: number | null = 0): { readonly run: Run; readonly asked: string[][] } {
  const asked: string[][] = []
  const run: Run = (command, args) => {
    asked.push([command, ...args])
    return { status, stdout: rows.map((row) => `  ${row}\n`).join(''), stderr: '' }
  }
  return { run, asked }
}

describe('the load of the user the harness runs as', () => {
  it('counts the processes that run or wait on the disk (`D` of Linux, `U` of macOS), and not the ones that sleep or stop', () => {
    const { run, asked } = psWith(['1 Ss', '100 R+', '100 D', '100 S', '100 T', '200 Rl', '300 Z', '300 I', '300 U', '300 U+'])
    assert.equal(ownRunnableProcesses(run, 1001, 4242), 5)
    assert.deepEqual(asked, [['ps', '-U', '1001', '-o', 'ppid=,stat=']])
  })

  it('leaves out the ps the call starts, which runs while it is listed', () => {
    assert.equal(ownRunnableProcesses(psWith(['4242 R+', '1 R', '1 S']).run, 1001, 4242), 1)
  })

  it('is null when ps fails or lists nothing, so that the load of the machine is read instead', () => {
    assert.equal(ownRunnableProcesses(psWith(['1 R'], 1).run, 1001, 4242), null)
    assert.equal(ownRunnableProcesses(psWith(['1 R'], null).run, 1001, 4242), null)
    assert.equal(ownRunnableProcesses(psWith([]).run, 1001, 4242), null)
  })

  it('is per CPU', () => {
    assert.equal(ownLoadPerCpu(psWith(['1 R', '1 R', '1 R', '1 R']).run, 1001, 4242, 8), 0.5)
    assert.equal(ownLoadPerCpu(psWith(['1 R']).run, 1001, 4242, 0), 1)
  })
})

describe('the load the probe of a machine gives', () => {
  const dir = mkdtempSync(`${tmpdir()}/scrum-own-load-`)

  it('is the load of the own processes when they can be listed, however loaded the machine is with others', () => {
    assert.equal(machineProbe(() => 4096, () => 0.25).read(dir)?.loadPerCpu, 0.25)
    assert.equal(machineProbe(() => 4096, () => 5).read(dir)?.loadPerCpu, 5)
  })

  it('is the load average of the machine when they cannot', () => {
    const load = machineProbe(() => 4096, () => null).read(dir)?.loadPerCpu
    assert.ok(load !== undefined && load >= 0)
    assert.ok((machineProbe(() => 4096).read(dir)?.loadPerCpu ?? -1) >= 0)
  })
})
