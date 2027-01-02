/**
 * Where root says that tool calls of this machine are judged from a copy. The place is written out here: neither the environment nor the configuration of a team
 * names another, so that no account but root can say it.
 */
export type ViewMarker = {
  readonly path: string
  /** The accounts besides root whose files and folders may stand on the way to it: none outside a test */
  readonly owners: readonly number[]
}

export const VIEW_MARKER: ViewMarker = { path: '/etc/scrum-harness/view.json', owners: [] }
