// Loaded into every test process (`node --import`, see the `test` script in package.json).
// The process gets a temporary folder of its own as the place for everything it creates with `os.tmpdir()`,
// and the folder is removed when the process ends, so a run of the tests leaves nothing in the system's
// temporary folder. A child process that a test starts inherits the settings and writes there too.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const parent = tmpdir()
mkdirSync(parent, { recursive: true })
// The name is short: a test makes a socket in a folder of its own inside this one, and a socket path has a limit of about a hundred characters.
const own = mkdtempSync(join(parent, 'sr-'))
process.env['TMPDIR'] = own
process.on('exit', () => rmSync(own, { recursive: true, force: true }))
// A process that is ended by a signal does not run the exit handler by itself.
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]] as const) process.on(signal, () => process.exit(code))

// A test that runs git uses no git settings of the machine it runs on: its signing program, its hooks and its credentials stay out of a test, in this process and in every child it starts.
process.env['GIT_CONFIG_GLOBAL'] = '/dev/null'
process.env['GIT_CONFIG_NOSYSTEM'] = '1'
