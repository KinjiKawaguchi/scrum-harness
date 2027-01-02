/**
 * The commands of the command line at whose end no copy is written: the hooks, the watch and the status line, which a session waits for; the sender of a
 * timeline, which runs in the session's account and changes nothing a copy holds; those of the runtime, which write it themselves where a call changes
 * something; and help.
 */
export const LEAVES_THE_COPY: ReadonlySet<string> = new Set(['hook', 'timeline', 'timeline-send', 'watch', 'statusline', 'runtime', 'runtime-serve', 'runtime-stop', 'help'])
