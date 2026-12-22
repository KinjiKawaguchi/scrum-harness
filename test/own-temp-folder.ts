// Loaded into every test process (`node --import`, see the `test` script in package.json).
// The process gets a temporary folder of its own as the place for everything it creates with `os.tmpdir()`,
// and the folder is removed when the process ends, so a run of the tests leaves nothing in the system's
// temporary folder. A child process that a test starts inherits the setting and writes there too.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const parent = tmpdir()
mkdirSync(parent, { recursive: true })
const own = mkdtempSync(join(parent, 'scrum-test-run-'))
process.env['TMPDIR'] = own
process.on('exit', () => rmSync(own, { recursive: true, force: true }))
