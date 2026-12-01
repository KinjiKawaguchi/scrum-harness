import { execFileSync } from 'node:child_process'

/** The command line of a running process (`ps -o args=`), or null when there is none or it cannot be read. */
export function commandLineOf(pid: number): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null
  try {
    const text = execFileSync('ps', ['-o', 'args=', '-p', String(pid)], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    return text === '' ? null : text
  } catch {
    return null
  }
}

/** Whether a Claude Code command line carries the node's MCP entry (`--mcp-config` with a server named `agency`). */
export const hasAgencyEntry = (commandLine: string): boolean => /--mcp-config\b/.test(commandLine) && /"agency"\s*:/.test(commandLine)
