import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const script = join(import.meta.dirname, '..', 'scripts', 'publish-team-tools.sh')
const isRoot = process.getuid?.() === 0

describe('the publishing of the programs a team\'s user runs', { skip: isRoot }, () => {
  let area: string
  let tools: string
  let source: string
  const run = (...args: string[]) => spawnSync('sh', [script, '--tools-dir', tools, '--checkout', source, ...args], { encoding: 'utf8' })
  const program = (name: string, text: string): string => {
    const path = join(area, name)
    writeFileSync(path, text, { mode: 0o700 })
    return path
  }

  beforeEach(() => {
    area = mkdtempSync(join(tmpdir(), 'scrum-publish-'))
    tools = join(area, 'tools')
    mkdirSync(join(tools, 'bin'), { recursive: true })
    source = join(area, 'checkout')
    mkdirSync(join(source, 'bin'), { recursive: true })
    mkdirSync(join(source, 'src'), { recursive: true })
    mkdirSync(join(source, 'test'), { recursive: true })
    writeFileSync(join(source, 'bin', 'scrum'), '#!/bin/sh\necho scrum\n', { mode: 0o755 })
    writeFileSync(join(source, 'src', 'cli.ts'), 'export {}\n')
    writeFileSync(join(source, 'test', 'x.test.ts'), 'secret-test\n')
    writeFileSync(join(source, 'package.json'), '{}\n')
  })

  it('says what it would do and changes nothing without --apply', () => {
    const lines = run('--tool', `node=${program('node', '#!/bin/sh\necho v1\n')}`).stdout
    assert.match(lines, /cp -L .*\/node .*\.node\.new/)
    assert.match(lines, /published: node/)
    assert.equal(existsSync(join(tools, 'bin', 'node')), false)
    assert.equal(existsSync(join(tools, 'scrum-harness')), false)
  })

  it('copies a program whole, executable by all, and leaves it alone when it did not change', () => {
    const node = program('node', '#!/bin/sh\necho v1\n')
    assert.match(run('--apply', '--tool', `node=${node}`).stdout, /published: node/)
    const target = join(tools, 'bin', 'node')
    assert.equal(readFileSync(target, 'utf8'), '#!/bin/sh\necho v1\n')
    assert.equal(statSync(target).mode & 0o777, 0o755)
    assert.match(run('--apply', '--tool', `node=${node}`).stdout, /unchanged: node/)
    writeFileSync(node, '#!/bin/sh\necho v2\n')
    assert.match(run('--apply', '--tool', `node=${node}`).stdout, /published: node/)
    assert.equal(readFileSync(target, 'utf8'), '#!/bin/sh\necho v2\n')
    assert.deepEqual(readdirSync(join(tools, 'bin')), ['node'], 'no half-written file is left')
  })

  it('copies the file a link points at, not the link', () => {
    const real = program('real-gh', '#!/bin/sh\necho gh\n')
    const link = join(area, 'gh')
    symlinkSync(real, link)
    run('--apply', '--tool', `gh=${link}`)
    assert.equal(lstatSync(join(tools, 'bin', 'gh')).isSymbolicLink(), false)
    assert.equal(readFileSync(join(tools, 'bin', 'gh'), 'utf8'), '#!/bin/sh\necho gh\n')
  })

  it('copies bin, src and package.json of the checkout (and nothing else) to a folder of its own and points scrum-harness at it', () => {
    const made = run('--apply')
    assert.equal(made.status, 0, made.stderr)
    const link = join(tools, 'scrum-harness')
    assert.equal(lstatSync(link).isSymbolicLink(), true)
    assert.match(readlinkSync(link), /^checkouts\/nogit-[0-9]+$/)
    assert.deepEqual(readdirSync(link).sort(), ['bin', 'package.json', 'src'])
    assert.equal(statSync(join(link, 'bin', 'scrum')).mode & 0o111, 0o111)
    assert.equal(spawnSync(join(link, 'bin', 'scrum'), { encoding: 'utf8' }).stdout, 'scrum\n')
    for (const path of [link, join(link, 'bin'), join(link, 'bin', 'scrum'), join(link, 'src'), join(link, 'src', 'cli.ts'), join(link, 'package.json')]) {
      assert.equal(statSync(path).mode & 0o022, 0, `${path} is not writable by the group or others`)
    }
    assert.match(run('--apply').stdout, /unchanged: checkout/)
  })

  it('names the folder of a checkout for its commit, and keeps the one in use and the three before it', () => {
    spawnSync('git', ['init', '-q'], { cwd: source })
    const stamps: string[] = []
    for (let index = 0; index < 6; index += 1) {
      writeFileSync(join(source, 'src', 'cli.ts'), `export const n = ${index}\n`)
      spawnSync('git', ['add', '-A'], { cwd: source })
      spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', `c${index}`], { cwd: source })
      const made = run('--apply')
      assert.equal(made.status, 0, made.stderr)
      stamps.push(readlinkSync(join(tools, 'scrum-harness')).replace('checkouts/', ''))
      assert.match(stamps[index] ?? '', /^[0-9a-f]{12}-[0-9]+$/)
      // The folders have different times, so the newest are the last made.
      spawnSync('touch', ['-d', `@${1_700_000_000 + index * 10}`, join(tools, 'checkouts', stamps[index] ?? '')])
    }
    assert.equal(new Set(stamps).size, 6)
    assert.deepEqual(readdirSync(join(tools, 'checkouts')).sort(), stamps.slice(2).sort())
    assert.equal(readFileSync(join(tools, 'scrum-harness', 'src', 'cli.ts'), 'utf8'), 'export const n = 5\n')
  })

  it('gives the same commit with other files a folder of its own and moves the link in one step, so that the folder a call runs from is never replaced', () => {
    spawnSync('git', ['init', '-q'], { cwd: source })
    spawnSync('git', ['add', '-A'], { cwd: source })
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'c'], { cwd: source })
    run('--apply')
    const first = readlinkSync(join(tools, 'scrum-harness'))
    writeFileSync(join(source, 'src', 'cli.ts'), 'export const changed = 1\n')
    const made = run('--apply')
    assert.equal(made.status, 0, made.stderr)
    const second = readlinkSync(join(tools, 'scrum-harness'))
    assert.notEqual(second, first)
    assert.equal(first.split('-')[0], second.split('-')[0], 'the same commit')
    assert.equal(readFileSync(join(tools, first, 'src', 'cli.ts'), 'utf8'), 'export {}\n', 'the folder of before is as it was')
    assert.equal(readFileSync(join(tools, 'scrum-harness', 'src', 'cli.ts'), 'utf8'), 'export const changed = 1\n')
    assert.deepEqual(readdirSync(tools).sort(), ['bin', 'checkouts', 'scrum-harness'], 'no name for the link is left')
    assert.match(run().stdout, /ln -s checkouts\/\S+ \S*\.scrum-harness\.new/, 'without --apply, the way it is done is shown')
  })

  it('keeps the checkout in use when it is the oldest folder', () => {
    run('--apply')
    const current = readlinkSync(join(tools, 'scrum-harness')).replace('checkouts/', '')
    spawnSync('touch', ['-d', '@1600000000', join(tools, 'checkouts', current)])
    for (let index = 0; index < 4; index += 1) {
      mkdirSync(join(tools, 'checkouts', `other${index}`))
      spawnSync('touch', ['-d', `@${1_700_000_000 + index * 10}`, join(tools, 'checkouts', `other${index}`)])
    }
    assert.equal(run('--apply').status, 0)
    assert.deepEqual(readdirSync(join(tools, 'checkouts')).sort(), [current, 'other1', 'other2', 'other3'].sort())
  })

  it('refuses a tools folder that is a link', () => {
    const linked = join(area, 'linked')
    symlinkSync(tools, linked)
    assert.equal(spawnSync('sh', [script, '--tools-dir', linked, '--checkout', source, '--apply'], { encoding: 'utf8' }).status, 2)
  })

  it('refuses what is not a program of its own to put there: a relative path, a name with a slash, a missing file, no folder, a checkout that is none', () => {
    const node = program('node', 'x')
    const cases: ReadonlyArray<readonly string[]> = [['--tool', 'node=relative/node'], ['--tool', `a/b=${node}`], ['--tool', `node=${join(area, 'missing')}`], ['--tool', 'node'], ['--tool', `=${node}`]]
    for (const args of cases) assert.equal(run('--apply', ...args).status, 2, args.join(' '))
    assert.equal(spawnSync('sh', [script, '--tools-dir', join(area, 'none'), '--checkout', source, '--apply'], { encoding: 'utf8' }).status, 2)
    assert.equal(spawnSync('sh', [script, '--tools-dir', 'tools', '--apply'], { encoding: 'utf8' }).status, 2)
    const empty = mkdtempSync(join(tmpdir(), 'scrum-publish-empty-'))
    assert.equal(spawnSync('sh', [script, '--tools-dir', tools, '--checkout', empty, '--apply'], { encoding: 'utf8' }).status, 2)
    chmodSync(tools, 0o555)
    try {
      assert.equal(run('--apply').status, 2, 'a folder that is not the user\'s to write')
    } finally {
      chmodSync(tools, 0o755)
    }
  })
})
