import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The POSIX `cksum` of a text (its UTF-8 bytes): the CRC-32 with the polynomial 0x04C11DB7, over the bytes and then over the length written as the fewest little-endian
 * bytes, complemented. `bin/scrum` makes the name of the socket's directory with the `cksum` command, and this is the same number, so that both name the same place.
 */
export function posixCksum(text: string): number {
  let crc = 0
  const update = (byte: number): void => {
    crc = (crc ^ (byte << 24)) >>> 0
    for (let bit = 0; bit < 8; bit += 1) crc = ((crc & 0x80000000) === 0 ? crc << 1 : (crc << 1) ^ 0x04c11db7) >>> 0
  }
  const bytes = Buffer.from(text, 'utf8')
  for (const byte of bytes) update(byte)
  for (let length = bytes.length; length > 0; length = Math.floor(length / 256)) update(length % 256)
  return ~crc >>> 0
}

/**
 * The directory the runtime server keeps its socket, its lock and its marks in, unless `SCRUM_RUNTIME_SOCKET` says another place: one the harness makes itself, with
 * mode 0700, for each checkout (named by the `cksum` of the checkout's real path), under `$XDG_RUNTIME_DIR` or else `~/.cache`. It is not next to the source: a checkout
 * made under a `umask` of 002 has group-writable directories, which a socket's directory must not be, and no `umask` can open a directory that is made as 0700.
 */
export function defaultSocketDirectory(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const source = realpathSync(fileURLToPath(new URL('..', import.meta.url)))
  const base = env.XDG_RUNTIME_DIR !== undefined && env.XDG_RUNTIME_DIR !== '' ? env.XDG_RUNTIME_DIR : join(env.HOME ?? homedir(), '.cache')
  return join(base, 'scrum-harness', String(posixCksum(source)))
}

/** Where the runtime server listens: in `defaultSocketDirectory`, unless `SCRUM_RUNTIME_SOCKET` says another place. */
export const runtimeSocketPath = (): string => process.env.SCRUM_RUNTIME_SOCKET ?? join(defaultSocketDirectory(), '.runtime.sock')
