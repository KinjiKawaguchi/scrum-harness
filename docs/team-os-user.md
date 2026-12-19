# A team's ticket sessions as an operating-system user of their own (Linux)

Ticket sessions of different teams on one machine run as the same operating-system user by default, so a session can read another team's agent key and act in that team's name. A machine entry of `launch.ticket.machines` can name a user, and the harness then starts that team's ticket sessions as that user.

## Setting it up

1. A person with `sudo` runs `scripts/setup-team-user.sh --user team-app --lead-user lead --state-dir /srv/app-state` (add `--apply` to make the changes; without it the script prints what it would run). `lead` is the account the harness runs as. The script makes the account locked, with no password at all, and a `sudo` rule that lets `lead` run commands as `team-app` without a prompt and as no one else. No password is asked for, set or kept, by the script or by the harness.
2. The person logs in as the user once, for each login the sessions need: `sudo -u team-app -H claude`, `sudo -u team-app -H gh auth login`. These are the user's own logins, in the user's own home.
3. The team's configuration names the user on this machine's entry: `launch.ticket.machines.<machine>.user`, with the folders under the user's home: `worktrees` and `repos` (`/home/team-app/worktrees`, `/home/team-app/repos`), and `keys.dir` (`/home/team-app/.local/share/agency/agent-keys`).
4. The harness's own files (the checkout that `bin/scrum` runs from) are readable and runnable by the team's user, since the session's hooks run it as that user.

## What the harness does for such a machine

- Each window of a ticket session runs through `sudo -n -H -u <user>`: no prompt (it fails instead of asking), the user's own home, and none of the harness's environment, so the account the node picked for the harness and its `PATH` are not carried over; the session has the user's own login. The session starts in the user's folder with `umask 007`.
- The Worker's key is made, and taken away, as the user, in a folder that only the user opens (mode 700).
- `git` in the worktrees runs as the user (files the user makes are readable by the user's group, which the harness's user joins, and by no one else).
- A first message too long for the command line is left as a script in `/var/lib/scrum-start/<user>`, which only the harness's user and the user's group open, and which the session removes as it starts.
- The harness does not write the trust answers of its own login for such a session.

## What a session of one team can and cannot reach of another team after the move

- Cannot: the other team's key folder (owner only), its home, its worktrees and clones (the other team's group only), its harness state (the harness user and the other team's group only), and its start folder.
- Can: what the machine shows to every account: files that are readable by all (the harness's checkout, system files), the shared temporary folders, the list of processes, the network, and the node's socket, through which a session speaks as its own Worker identity (the node's own checks hold; decisions and the owner's actions are out of its reach).
- A session can write its own team's state folder (it is how its hooks report), so the guard of the hook still keeps its tools from the team's configuration and message store; the operating-system user is what keeps that from reaching another team.
- The harness's user can act as every team's user (the `sudo` rule): it is the trusted account, and a session of the lead is not a ticket session of a team. This separates the teams' sessions from one another; it does not separate a team from the harness's user.
- Not yet: ending the processes of a session's worktree runs as the harness's user and cannot signal the team user's processes; the node's socket must be reachable by the team's user (a group of the node's, set by the node's owner).
