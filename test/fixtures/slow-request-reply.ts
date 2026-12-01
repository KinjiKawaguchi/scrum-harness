import { reply } from '../../src/requests/model.ts'
import { readRequest, withRequestLock, writeRequest } from '../../src/requests/store.ts'
import { paths } from '../../src/store.ts'

/** A writer that is slow between its read and its write: the reply that `scrum request reply` makes, with a pause where the other writer gets its chance. */
const [dir = '', id = '', holdMs = '0'] = process.argv.slice(2)
const p = paths(dir)
withRequestLock(p, id, () => {
  const stored = readRequest(p, id)
  if (stored === null) throw new Error('no such request')
  process.stdout.write('read\n')
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(holdMs))
  writeRequest(p, reply(stored, 'TechLead', 'Port 4100 works.', new Date()))
})
