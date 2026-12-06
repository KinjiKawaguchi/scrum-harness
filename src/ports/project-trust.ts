/** What a product asks about a project before its first start: whether the files its instructions import from outside the project may be read. */
export type ProjectTrust = {
  /** The absolute paths outside the project's folder that its instruction files import, directly or through other imports; empty when it imports none. */
  readonly outsideImports: (project: string) => readonly string[]
  /** The real path of a folder or file, with links followed; null when there is none. */
  readonly realPathOf: (path: string) => string | null
  /** Records, in the configuration of one login (its configuration folder, or the home folder's when none), that the project's outside imports are approved, so the product does not ask. Does nothing when the login has no configuration yet. */
  readonly approveImports: (configDir: string | undefined, project: string) => void
}
