/** How much of this machine is free: what a session that is about to start would have to share with the ones that run. */
export type MachineLoad = {
  /** Memory that can be given to a new program without pushing others out (MiB) */
  readonly freeMemoryMB: number
  /** Space left on the disk that holds the path asked about (MiB) */
  readonly freeDiskMB: number
  /** The load per CPU: the runnable processes of the user the harness runs as, and when they cannot be listed the load average of the last minute of the whole machine */
  readonly loadPerCpu: number
}

/** Reads how loaded this machine is. */
export type MachineProbe = {
  /** null when it cannot be read (then nothing is known, and a caller does not start more work on a guess). `diskPath` is a folder on the disk to measure. */
  readonly read: (diskPath: string) => MachineLoad | null
}
