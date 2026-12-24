# Starting a job that outlives window.ml

Everything window.ml runs ends with it. A cell ends with its sandbox or its page, however long it may run, and the
process host kills the processes of `ml.sh` calls when the browser exits. A job that must keep running after that is
handed to the operating system's own service manager, which then owns it. This page is how, with nothing but what the
system ships.

**A job started this way is not tracked by window.ml.** It has no row in the Tasks tab, no memory bound, and no message
when it ends. Stop does not reach it, and neither does deleting the session. You check it and stop it with the commands
below, so give it a name you will recognise and a log file.

## `nohup` and `&` are not enough

`nohup cmd &` in an ordinary terminal survives the terminal closing. From `ml.sh` it does not: the host kills the
call's process group when the call ends, and what left the group too (`setsid`). That is deliberate
([`SHELL.md`](spec/SHELL.md), "Every process has an owner, and a memory bound"). The job has to be started by a process
that is not a child of the host, and the service manager is the standard one.

## macOS: `launchd`

```sh
# start: run once, then forget the job
launchctl submit -l local.myjob -o "$HOME/myjob.log" -e "$HOME/myjob.log" -- /bin/sh -c 'my-command; launchctl remove local.myjob'
# is it running?
launchctl list local.myjob
# its output
tail -n 50 "$HOME/myjob.log"
# stop it
launchctl remove local.myjob
```

- **Keep the `launchctl remove` at the end of the command.** Without it `launchd` starts the command again each time it
  exits. Leave it out only for a server that should be restarted.
- The job gets `launchd`'s environment, not your shell's: use absolute paths, or set `PATH` inside the command.
- It runs until you log out. To have it start again at login, write a property list in `~/Library/LaunchAgents`
  (`man launchd.plist`).

## Linux: `systemd`

```sh
systemd-run --user --unit=myjob --collect /bin/sh -c 'my-command'   # start
systemctl --user status myjob                                        # is it running?
journalctl --user -u myjob -n 50                                     # its output
systemctl --user stop myjob                                          # stop it
```

The job ends when your last login session does, unless lingering is on for your user (`loginctl enable-linger`).

## From `ml.sh`

```js
await ml.sh.run(["launchctl", "submit", "-l", "local.myjob", "-o", "/Users/me/myjob.log", "--",
    "/bin/sh", "-c", "my-command; launchctl remove local.myjob"]);
```

The call returns at once and the job goes on. Later calls check on it with `launchctl list` and `tail`. The call is
approved like any other `ml.sh` call, and approving it approves a job that window.ml will not list or stop.

**On macOS the host's sandbox refuses this**, since a job of the service manager runs outside the sandbox. The Linux
sandbox was not tried. Start the job from your own terminal instead: nothing in window.ml has to change for that. The
other way is to turn off "Run programs under the OS sandbox" in Settings. That setting is not for one job: it takes the
sandbox away from every `ml.sh` call of every run until you turn it on again, and those programs then run as you, with
your files and the network.

## What was checked

On macOS, 2026-12-24, with `wmlhost` 0.13.1 driven directly and then closed:

| Started with | Sandbox off | Sandbox on |
| --- | --- | --- |
| `nohup … &` | killed as the call ended | killed as the call ended |
| `setsid` | killed as the call ended | killed as the call ended |
| `launchctl submit` | still running after the host closed | refused, never started |
| `launchctl bootstrap` with a property list | still running after the host closed | refused, never started |

The run-once form ran once, and the same command without `launchctl remove` ran three times in 25 seconds. The Linux
commands are from the `systemd` manuals and were not run.
