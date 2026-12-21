import { statfsSync } from 'node:fs'
import { cpus, loadavg } from 'node:os'
import type { MachineProbe } from '../../ports/machine-load.ts'

const MIB = 1024 * 1024

/**
 * What both systems answer the same way: the disk's free space and the load. Only the free memory is told differently, so each system gives it. The load is the one of the
 * user's own processes when `ownLoadPerCpu` can tell it (what other users run on a shared machine is not ours to hold back for), else the machine's load average.
 */
export function machineProbe(freeMemoryMB: () => number | null, ownLoadPerCpu: () => number | null = () => null): MachineProbe {
  return {
    read: (diskPath) => {
      const memory = freeMemoryMB()
      if (memory === null) return null
      try {
        const disk = statfsSync(diskPath)
        return { freeMemoryMB: memory, freeDiskMB: Math.floor((disk.bavail * disk.bsize) / MIB), loadPerCpu: ownLoadPerCpu() ?? (loadavg()[0] ?? 0) / Math.max(1, cpus().length) }
      } catch {
        return null
      }
    },
  }
}
