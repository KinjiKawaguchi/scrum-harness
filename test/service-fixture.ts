/** A machine in memory on which the entry point of the service account accepts a call. */
import type { ServiceDeps } from '../src/service/entry.ts'
import type { FixedConfig } from '../src/service/fixed-config.ts'
import type { Entry, FileFacts } from '../src/trust/ownership.ts'

export const CONFIG: FixedConfig = { serviceUser: 'svc', sessionUser: 'alice', node: '/opt/node/bin/node', path: '/usr/bin:/bin', serviceHome: '/home/svc', stateRoot: '/srv/state' }

export const folder = (mode = 0o755, uid = 0): Entry => ({ uid, mode, kind: 'folder' })
export const file = (mode = 0o644, uid = 0): Entry => ({ uid, mode, kind: 'file' })
export const link = (uid = 0): Entry => ({ uid, mode: 0o777, kind: 'link' })

/** A file system in memory: every folder above a named path is root's unless it is named itself. */
export function factsOf(named: Readonly<Record<string, Entry>>, links: Readonly<Record<string, string>> = {}): FileFacts {
  const above = Object.keys(named).flatMap((path) => path.split('/').slice(1, -1).map((_part, at, parts) => `/${parts.slice(0, at + 1).join('/')}`))
  const all: Readonly<Record<string, Entry>> = { '/': folder(), ...Object.fromEntries(above.map((path) => [path, folder()])), ...named }
  return {
    entry: (path) => all[path] ?? null,
    linkTarget: (path) => links[path] ?? '',
    names: (parent) => Object.keys(all).flatMap((path) => (path.startsWith(`${parent}/`) && !path.slice(parent.length + 1).includes('/') ? [path.slice(parent.length + 1)] : [])),
  }
}

export const LINKS: Readonly<Record<string, string>> = { '/lib/one/node': '/opt/node/bin/node' }

export const NAMED: Readonly<Record<string, Entry>> = {
  '/etc/fixed.json': file(),
  '/lib/one/node': link(),
  '/lib/one/src/main.ts': file(),
  '/opt/node/bin/node': file(0o755),
  '/usr/bin': folder(),
  '/bin': folder(),
  '/srv/state': folder(0o700, 900),
  '/srv/state/loom': folder(0o700, 900),
  '/home/svc': folder(0o700, 900),
}

export const depsOf = (change: Partial<ServiceDeps> = {}): ServiceDeps => ({
  configPath: '/etc/fixed.json',
  programDir: '/lib/one',
  readText: () => JSON.stringify(CONFIG),
  facts: factsOf(NAMED, LINKS),
  accountUid: (name) => ({ svc: 900, alice: 501 })[name] ?? null,
  uid: 900,
  callerUid: '501',
  ...change,
})
