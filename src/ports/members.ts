/** Where a team's members run (a terminal multiplexer). */
export type MemberHost = {
  /** The names of the windows in the host's session, or null when that session does not exist (or the host is not installed). */
  readonly windows: (session: string) => readonly string[] | null
  /**
   * Stops the window named `name`: `graceful` asks the program in it to exit (as a person would, by typing `/exit`), `kill` closes the window.
   * Throws when the host refuses or has no such window.
   */
  readonly stop: (session: string, name: string, how: 'graceful' | 'kill') => void
  /**
   * Whether the window named `name` holds the session the harness started for that member: true when it does, false when the window is there and holds none (a
   * sidebar or a shell is all that is left of it), null when there is no such window (or no session), or when the host could not read the window's panes (a failed or slow call). Only false means the member is gone: a caller that closes a window does so on false and on nothing else. A host that cannot tell leaves the method out, and a window is then taken to hold the member.
   */
  readonly holdsMember?: (session: string, name: string) => boolean | null
  /**
   * Whether the host's server passes what a program writes to its terminal on to the clipboard of the terminal it is shown on (tmux `set-clipboard on`): true when it does,
   * false when it does not, null when that could not be read. The harness only reads it; the setting is the owner's.
   */
  readonly clipboardAcceptsPrograms?: () => boolean | null
  /** The last lines on the screen of the window named `name`, or null when there is no such window. For a person (or a watchdog) to see what a member is waiting at. */
  readonly screen: (session: string, name: string) => string | null
  /**
   * Types one line into the window as a person would: the text, a pause, then Enter (sent with the text, Enter is taken as part of it and the line is not
   * submitted). Throws when the host refuses or has no such window.
   */
  readonly say: (session: string, name: string, text: string) => void
  /** Presses a key in the window (`Enter`), as a person would. Throws when the host refuses or has no such window. */
  readonly press: (session: string, name: string, key: string) => void
  /** Starts a window named `plan.name` in the session (creating the session when it is not there). Throws when the host refuses. */
  readonly start: (session: string, plan: LaunchPlan) => void
  /**
   * Why a window for the session of this name cannot be started now, or null. A caller that stops a member in order to start it again asks this first, so that it
   * stops none that it could not start. A host that has no such reason leaves the method out.
   */
  readonly startProblem?: (name: string) => string | null
}

/** A member ready to start: where, with what environment, and the command line. */
export type LaunchPlan = {
  readonly name: string
  readonly dir: string
  readonly env: Readonly<Record<string, string>>
  readonly argv: readonly string[]
  /** The operating-system user the window's program runs as (through `sudo`, in that user's home, with nothing of the harness's own environment); none: the harness's own user */
  readonly asUser?: string
}
