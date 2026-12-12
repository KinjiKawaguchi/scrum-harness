import { statfsSync } from 'node:fs'
import { cpus, loadavg } from 'node:os'
import type { MachineProbe } from '../../ports/machine-load.ts'

const MIB = 1024 * 1024

/** What both systems answer the same way: the disk's free space and the load. Only the free memory is told differently, so each system gives it. */
export function machineProbe(freeMemoryMB: () => number | null): MachineProbe {
  return {
    read: (diskPath) => {
      const memory = freeMemoryMB()
      if (memory === null) return null
      try {
        const disk = statfsSync(diskPath)
        return { freeMemoryMB: memory, freeDiskMB: Math.floor((disk.bavail * disk.bsize) / MIB), loadPerCpu: (loadavg()[0] ?? 0) / Math.max(1, cpus().length) }
      } catch {
        return null
      }
    },
  }
}
