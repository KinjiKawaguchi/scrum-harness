/** The options of `chroot` that take the next word. */
export const CHROOT_VALUED: ReadonlySet<string> = new Set(['--userspec', '--groups', '-u', '--user', '-g', '--group', '-G'])

/** What may stand in front of a command and run it, with the options of each that take a value (which are not the command). */
export const WRAPPERS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['sudo', new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-R', '-T'])],
  ['env', new Set(['-u', '-C', '-S', '-P'])],
  ['xargs', new Set(['-I', '-J', '-n', '-P', '-L', '-s', '-d', '-E', '-a'])],
  ['nice', new Set(['-n'])],
  ['timeout', new Set(['-s', '-k'])],
  ['exec', new Set(['-a'])],
  ['nohup', new Set()],
  ['command', new Set()],
  ['builtin', new Set()],
  ['time', new Set(['-o', '--output', '-f', '--format'])],
  ['stdbuf', new Set(['-i', '-o', '-e'])],
  ['setsid', new Set()],
  ['doas', new Set(['-u', '-C'])],
  ['pkexec', new Set(['-u', '--user'])],
  // Programs that read a file of settings and run the command behind them.
  ['dotenv', new Set(['-e', '-v', '-p'])],
  ['env-cmd', new Set(['-f', '--file', '-r', '--rc-file', '-e', '--environments'])],
  ['flock', new Set(['-w', '--timeout', '--wait', '-E', '--conflict-exit-code'])],
  ['chrt', new Set()],
  ['taskset', new Set(['-c', '--cpu-list'])],
  ['ionice', new Set(['-c', '-n', '-t', '-p', '-P', '-u'])],
  ['unbuffer', new Set()],
  ['chroot', CHROOT_VALUED],
  ['systemd-run', new Set(['-u', '--unit', '-p', '--property', '--description', '--slice', '--uid', '--gid', '-E', '--setenv', '--working-directory', '-M', '--machine', '-H', '--host', '--service-type', '--nice', '--on-active', '--on-boot', '--on-calendar', '--timer-property'])],
  ['nsenter', new Set(['-t', '--target', '-S', '--setuid', '-G', '--setgid', '-W', '--wd'])],
  ['unshare', new Set(['-R', '--root', '-w', '--wd', '-S', '--setuid', '-G', '--setgid', '--propagation', '--setgroups', '--map-user', '--map-group', '--map-users', '--map-groups'])],
  ['setpriv', new Set(['--reuid', '--regid', '--ruid', '--euid', '--rgid', '--egid', '--groups', '--inh-caps', '--bounding-set', '--ambient-caps', '--securebits', '--pdeathsig', '--selinux-label', '--apparmor-profile'])],
  ['setarch', new Set()],
  ['runcon', new Set(['-t', '--type', '-u', '--user', '-r', '--role', '-l', '--range'])],
  ['cpulimit', new Set(['-l', '--limit', '-p', '--pid', '-e', '--exe'])],
  ['chpst', new Set(['-u', '-U', '-b', '-e', '-/', '-C', '-n', '-l', '-L', '-m', '-d', '-o', '-p', '-f', '-c'])],
  ['eatmydata', new Set()],
  ['catchsegv', new Set()],
  // One program that holds many: the word behind it names which one runs.
  ['busybox', new Set()],
  ['toybox', new Set()],
  ['coreutils', new Set()],
  // The names under which `chpst` does one of its jobs, each with the syntax of the program of that name.
  ['setuidgid', new Set()],
  ['envuidgid', new Set()],
  ['envdir', new Set()],
  ['pgrphack', new Set()],
  ['setlock', new Set()],
  ['softlimit', new Set(['-a', '-c', '-d', '-f', '-l', '-m', '-o', '-p', '-r', '-s', '-t'])],
  ['proot', new Set(['-r', '-R', '-b', '-B', '-w', '-q', '-k', '-i', '-v'])],
  ['bwrap', new Set(['--tmpfs', '--proc', '--dev', '--dir', '--chdir', '--uid', '--gid', '--hostname', '--remount-ro', '--lock-file', '--sync-fd', '--userns', '--userns2', '--pidns', '--block-fd', '--info-fd', '--json-status-fd', '--seccomp', '--exec-label', '--file-label', '--cap-add', '--cap-drop', '--perms', '--argv0', '--unsetenv'])],
  // The job and the folder behind it are its own words (`cmake -E chdir dir command`).
  ['cmake', new Set()],
])
