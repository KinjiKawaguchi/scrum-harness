import { fileURLToPath } from 'node:url'

/** Where the runtime server listens: next to the source it runs from (so a checkout has its own), unless `SCRUM_RUNTIME_SOCKET` says another place. */
export const runtimeSocketPath = (): string => process.env.SCRUM_RUNTIME_SOCKET ?? fileURLToPath(new URL('../.runtime.sock', import.meta.url))
