import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tryLock } from '../src/store.ts'

const DEAD = 2147483646
const dir = (): string => mkdtempSync(join(tmpdir(), 'scrum-lock-'))
const deadOnly = (pid: number): boolean => pid !== DEAD

describe('a lock whose holder died is taken over by one process', () => {
  it('is refused while a takeover is in progress (a fresh guard), and the lock is left as it was', () => {
    const lock = join(dir(), 's.lock')
    writeFileSync(lock, String(DEAD))
    writeFileSync(`${lock}.takeover`, '4242')
    assert.equal(tryLock(lock, { pid: 1001, isAlive: deadOnly }), false)
    assert.equal(readFileSync(lock, 'utf8'), String(DEAD))
    assert.equal(readFileSync(`${lock}.takeover`, 'utf8'), '4242')
  })

  it('removes a guard left by a process that died inside the takeover, refuses that try, and takes the lock at the next', () => {
    const lock = join(dir(), 's.lock')
    writeFileSync(lock, String(DEAD))
    writeFileSync(`${lock}.takeover`, '4242')
    const old = new Date(Date.now() - 10_000)
    utimesSync(`${lock}.takeover`, old, old)
    assert.equal(tryLock(lock, { pid: 1001, isAlive: deadOnly }), false)
    assert.equal(existsSync(`${lock}.takeover`), false)
    assert.equal(tryLock(lock, { pid: 1001, isAlive: deadOnly }), true)
    assert.equal(readFileSync(lock, 'utf8'), '1001')
    assert.equal(existsSync(`${lock}.takeover`), false)
  })

  it('ends with one holder when two processes read the same dead pid: the one that comes second reads the lock again under the guard and is refused', () => {
    const lock = join(dir(), 's.lock')
    writeFileSync(lock, String(DEAD))
    const alive = (pid: number): boolean => pid !== DEAD
    let asked = 0
    // B has read the dead pid, and before it goes on A takes the lock over completely.
    const aliveForB = (pid: number): boolean => {
      asked += 1
      if (asked === 1) {
        assert.equal(tryLock(lock, { pid: 1001, isAlive: alive }), true)
        return false
      }
      return alive(pid)
    }
    assert.equal(tryLock(lock, { pid: 1002, isAlive: aliveForB }), false)
    assert.equal(readFileSync(lock, 'utf8'), '1001')
    assert.equal(existsSync(`${lock}.takeover`), false)
  })

  it('leaves no guard behind, after a takeover and after one whose write fails', () => {
    const base = dir()
    const lock = join(base, 's.lock')
    writeFileSync(lock, String(DEAD))
    assert.equal(tryLock(lock, { pid: 1001, isAlive: deadOnly }), true)
    assert.equal(existsSync(`${lock}.takeover`), false)
    // A lock path that is a directory with something in it: the file cannot be put in its place.
    const blocked = join(base, 'blocked.lock')
    mkdirSync(blocked)
    writeFileSync(join(blocked, 'x'), '')
    assert.throws(() => tryLock(blocked, { pid: 1001, isAlive: deadOnly }))
    assert.equal(existsSync(`${blocked}.takeover`), false)
  })

  it('does not change a lock held by a live process of this user, and makes a lock that is not there with wx, as before', () => {
    const base = dir()
    const held = join(base, 'held.lock')
    writeFileSync(held, String(process.ppid))
    assert.equal(tryLock(held), false)
    assert.deepEqual([readFileSync(held, 'utf8'), existsSync(`${held}.takeover`)], [String(process.ppid), false])
    const fresh = join(base, 'fresh.lock')
    assert.equal(tryLock(fresh), true)
    assert.equal(readFileSync(fresh, 'utf8'), String(process.pid))
    assert.equal(tryLock(fresh), true)
  })
})

describe('removing a takeover guard that is stale, while another process acts', () => {
  const stale = (): { readonly lock: string; readonly guard: string; readonly base: string } => {
    const base = dir()
    const lock = join(base, 's.lock')
    writeFileSync(lock, String(DEAD))
    writeFileSync(`${lock}.takeover`, '4242')
    const old = new Date(Date.now() - 10_000)
    utimesSync(`${lock}.takeover`, old, old)
    return { lock, guard: `${lock}.takeover`, base }
  }
  /** What is in the directory besides the lock and its guard: a file moved aside and not cleaned up would show here. */
  const strays = (base: string): string[] => readdirSync(base).filter((name) => name !== 's.lock' && name !== 's.lock.takeover')

  it('puts back a guard that another process made in place of the stale one while it was being looked at (it is not the file that was found old)', () => {
    const { lock, guard, base } = stale()
    const onStep = (step: string): void => {
      if (step !== 'found') return
      rmSync(guard)
      writeFileSync(guard, '5555', { flag: 'wx' })
    }
    assert.equal(tryLock(lock, { pid: 1001, isAlive: deadOnly, onStep }), false)
    assert.equal(readFileSync(guard, 'utf8'), '5555')
    assert.equal(readFileSync(lock, 'utf8'), String(DEAD))
    assert.deepEqual(strays(base), [])
  })

  it('leaves a newer guard where it is when yet another one has been made meanwhile, and keeps no file moved aside', () => {
    const { lock, guard, base } = stale()
    const onStep = (step: string): void => {
      if (step === 'found') {
        rmSync(guard)
        writeFileSync(guard, '5555', { flag: 'wx' })
      } else writeFileSync(guard, '6666', { flag: 'wx' })
    }
    assert.equal(tryLock(lock, { pid: 1001, isAlive: deadOnly, onStep }), false)
    assert.equal(readFileSync(guard, 'utf8'), '6666')
    assert.deepEqual(strays(base), [])
  })

  it('removes the stale guard itself, with nothing left aside, when it is the file that was found', () => {
    const { lock, guard, base } = stale()
    assert.equal(tryLock(lock, { pid: 1001, isAlive: deadOnly }), false)
    assert.equal(existsSync(guard), false)
    assert.deepEqual(strays(base), [])
  })
})

describe('a lock that is gone when the taker gets its guard, and a guard that is not the taker\'s any more', () => {
  const dead = (): { readonly lock: string; readonly guard: string } => {
    const lock = join(dir(), 's.lock')
    writeFileSync(lock, String(DEAD))
    return { lock, guard: `${lock}.takeover` }
  }

  it('makes the lock only with wx when nothing is there under the guard: a process that polls and made it first keeps it', () => {
    const { lock, guard } = dead()
    const onStep = (step: string): void => {
      // The taker before this one took the lock, worked and let it go, and then a process that polls made it.
      if (step === 'guarded') rmSync(lock)
      if (step === 'reread') writeFileSync(lock, '1003', { flag: 'wx' })
    }
    assert.equal(tryLock(lock, { pid: 1002, isAlive: (pid) => pid !== DEAD, onStep }), false)
    assert.equal(readFileSync(lock, 'utf8'), '1003')
    assert.equal(existsSync(guard), false)
  })

  it('takes the lock with wx when nothing is there under the guard and no one made it', () => {
    const { lock } = dead()
    const onStep = (step: string): void => {
      if (step === 'guarded') rmSync(lock)
    }
    assert.equal(tryLock(lock, { pid: 1002, isAlive: (pid) => pid !== DEAD, onStep }), true)
    assert.equal(readFileSync(lock, 'utf8'), '1002')
  })

  it('does not take a stale guard away when the file at its place has the same inode but is not old (an inode can be given again to a new file)', () => {
    const base = dir()
    const lock = join(base, 's.lock')
    writeFileSync(lock, String(DEAD))
    const guard = `${lock}.takeover`
    writeFileSync(guard, '4242')
    const old = new Date(Date.now() - 10_000)
    utimesSync(guard, old, old)
    // Another process made the guard again at once: here the same file, now new.
    const onStep = (step: string): void => {
      if (step === 'found') utimesSync(guard, new Date(), new Date())
    }
    assert.equal(tryLock(lock, { pid: 1001, isAlive: (pid) => pid !== DEAD, onStep }), false)
    assert.equal(readFileSync(guard, 'utf8'), '4242')
    assert.deepEqual(readdirSync(base).toSorted(), ['s.lock', 's.lock.takeover'])
  })

  it('does not remove a guard that holds another process\'s pid when it lets go (it stalled longer than the guard lasts)', () => {
    const { lock, guard } = dead()
    const onStep = (step: string): void => {
      if (step === 'reread') writeFileSync(guard, '7777')
    }
    assert.equal(tryLock(lock, { pid: 1001, isAlive: (pid) => pid !== DEAD, onStep }), true)
    assert.equal(readFileSync(lock, 'utf8'), '1001')
    assert.equal(readFileSync(guard, 'utf8'), '7777')
  })
})
