---
layout: post
title: "Linux Power-User Tips Worth Trying"
description: "Seven small Linux commands that change how you debug and move around a machine: strace, ss, fzf+ripgrep+fd, journalctl, wl-copy, python http.server, and watch/tail. Each one: run it, see what happens, then try the variation."
date: 2026-12-28 07:45:00 -0800
categories: [linux, systems]
tags: [linux, strace, syscalls, debugging, terminal, productivity, systems]
---

# Linux Power-User Tips Worth Trying

I have been learning C again — pointers, `malloc`/`free`, and the Linux syscalls underneath everything (`fork`, `exec`, `waitpid`). The thing that surprised me: the same mental model makes everyday Linux debugging click. A program is not magic. It is a process making syscalls, holding file descriptors, listening on sockets, writing to a journal. Once you see the machine that way, a handful of small commands become superpowers.

Here are seven I keep coming back to. Each takes under a minute to try. Run the command, look at what you actually see, then try the variation.

> Tested 2026-12-28 on Ubuntu (systemd 255): `strace` 6.8, `ss` (iproute2 6.1.0), `ripgrep` 14.1.0, Python 3.12.3, `watch` (procps-ng 4.0.4), `journalctl`, and `tail | grep --line-buffered` were run for real and the outputs below are from those runs. `htop`/`btop`/`iotop`, `fzf`/`fd`, and `wl-copy`/`wl-paste` were not installed in the test VM, so those are described from their documented behaviour — install them with your package manager and the commands are as written. On Debian/Ubuntu, `fd` ships as the `fd-find` package and the binary may be named `fdfind`.

## 1. See what a process is really doing: `strace`

```bash
strace -f -e trace=%file,network ls ~
```

**What you'll see:** every file- and network-related syscall `ls` makes, in order. The first line is the interesting one:

```text
execve("/usr/bin/ls", ["ls", "."], 0x7ffcd9a25e90 /* 56 vars */) = 0
openat(AT_FDCWD, "/etc/ld.so.cache", O_RDONLY|O_CLOEXEC) = 3
openat(AT_FDCWD, "/lib/x86_64-linux-gnu/libc.so.6", O_RDONLY|O_CLOEXEC) = 3
...
openat(AT_FDCWD, ".", O_RDONLY|O_NONBLOCK|O_CLOEXEC|O_DIRECTORY) = 3
```

That `execve` is the exact moment from my fork/exec post: the shell forked a copy of itself, and that copy replaced its image with `ls`, keeping the same PID. Then the dynamic loader opens `libc.so.6` and friends — file descriptor `3`, opened and closed over and over. Even "list a directory" is: open the directory as a file, read entries, write to stdout, exit.

**Why it matters:** when a program hangs, fails to start, or says "file not found" but won't tell you *which* file, `strace` ends the guessing. You see the exact path it tried and the exact error the kernel returned (`ENOENT`, `EACCES`, `ECONNREFUSED`). This is production debugging instinct in its rawest form: don't speculate about what the process is doing, watch it ask the kernel.

**Try this variation:** attach to a process that is already running:

```bash
strace -p <pid>
```

Now you are watching a live app breathe — every read, write, and poll as it happens. (You may need `sudo`, or the same user; ptrace permissions are deliberately strict.) Add `-f` to follow child processes too, which is how you trace a shell script that shells out.

## 2. Who owns the machine right now: `htop`, `iotop`, `ss`

```bash
htop            # or: btop
sudo iotop      # disk version
ss -tulpn       # every listening port + which process owns it
```

**What you'll see:** `htop` is a live, sortable view of CPU/memory per process — much friendlier than `top`. `iotop` does the same for disk I/O, which is the answer to "the machine is slow but CPU is idle." And `ss -tulpn` lists TCP/UDP listening sockets (`-t -u`), with process names (`-p`) and numeric ports (`-n`, no slow name lookups). On a quiet box it may print almost nothing; on a dev machine it prints your whole stack: database on 5432, app on 8080, that forgotten server from Tuesday still on 3000.

**Why it matters:** "Address already in use" stops being a mystery. So does "is my service actually listening, and on which interface — `127.0.0.1` or `0.0.0.0`?" That distinction is the difference between "works on my machine" and "reachable from my phone," and `ss` shows it in one line. In production terms: before you debug the application, confirm the socket exists.

**Try this variation:** `ss -tnp state established` — every live TCP connection and the process holding it. Great for spotting a client that opened 500 connections and never closed them.

## 3. Fuzzy-find everything: `fzf` + `ripgrep` + `fd`

```bash
rg "checkpoint" --type java     # search code, respects .gitignore
fd -e log | fzf                 # fuzzy pick a file
history | fzf                   # fuzzy search your own command history
```

**What you'll see:** `rg` (ripgrep) searches a codebase fast enough that it feels instant, and it skips `.gitignore`d files and binaries by default — the two things that make plain `grep -r` painful. `--type java` limits it to Java files; `rg --type-list` shows every type it knows. `fd` is `find` with sane defaults: fast, coloured, ignores hidden/junk directories. Pipe either into `fzf` and you get an interactive fuzzy picker: type a few letters, arrow to the match, Enter.

**Why it matters:** most terminal time is not running commands, it's *finding* things — the file, the string, that command you ran last week with the exact flags. These three tools collapse that to seconds.

**Try this variation:** wire `fzf` into your shell (its install script offers this) so **Ctrl+R** becomes fuzzy history search instead of the clunky reverse-i-search. This is the one you will never give up. Type three letters of a command from a month ago and it is just *there*.

## 4. The journal is a time machine: `journalctl`

```bash
journalctl -b -1 -p err         # errors from last boot
journalctl -f                   # live tail of everything
systemd-analyze blame           # what's slowing your boot
```

**What you'll see:** `journalctl -f` is `tail -f` for the whole system — services starting, stopping, complaining, timestamped. `-b -1` means "the previous boot" and `-p err` filters to error priority and above, so after a crash or a weird reboot you can read exactly what the machine said before it went down. (On a machine with only one boot in the journal, `-b -1` politely tells you there is no such boot entry.) `systemd-analyze blame` ranks services by how long they took at boot — usually one or two culprits explain a slow start.

**Why it matters:** logs you have to go find are logs you won't read. The journal is already collecting everything, structured by unit, boot, and priority. `journalctl -u <service> --since "10 min ago"` is the first command I now reach for when a service misbehaves — the same reflex as checking pod logs in Kubernetes, one level down.

**Try this variation:** `journalctl -u ssh --since today` (adjust the unit name to your distro) — who has been knocking on your machine today?

## 5. Clipboard from the terminal: `wl-copy` / `wl-paste`

```bash
cat file.txt | wl-copy
wl-paste > out.txt
```

**What you'll see:** nothing — and that is the point. The file's contents are now on your clipboard, ready to paste into a browser, editor, or chat. `wl-paste` goes the other way, dumping the clipboard into a file or a pipe.

**Why it matters:** on GNOME/Wayland this is the bridge between terminal and GUI. Pipe a config, a log excerpt, or a generated command straight into the clipboard instead of selecting text with the mouse and hoping you got all of it. (On X11 the equivalents are `xclip -selection clipboard` / `xsel`; Wayland changed the plumbing, so the tool changed too.)

**Try this variation:** `pwd | wl-copy` before pasting a path into a file dialog, or `history | tail -20 | wl-copy` when you want to share exactly what you ran.

## 6. Instant throwaway HTTP server: `python3 -m http.server`

```bash
python3 -m http.server 8000
```

**What you'll see:** the current directory, served over HTTP. Browse to `http://localhost:8000` — or from your phone/another machine on the LAN, `http://<this-machine-ip>:8000` — and you get a directory listing and clickable files. Every request is logged in the terminal:

```text
127.0.0.1 - - [28/Dec/2026 15:39:33] "GET /a.txt HTTP/1.1" 200 -
```

Ctrl+C when done. Nothing installed, nothing left running.

**Why it matters:** moving one file between machines should not require a USB stick, a cloud upload, or setting up a share. This is the zero-ceremony version. It is also a neat demo of tip 2: while it runs, `ss -tulpn` will show Python listening on 8000.

**Try this variation:** `python3 -m http.server 8000 --bind 127.0.0.1` to serve only to yourself while testing a static site — same server, no LAN exposure. Know which one you are running; that `--bind` flag is a security decision, not a detail.

## 7. Watch things change: `watch` and `tail -f | grep`

```bash
watch -n 1 'df -h /; free -h'
tail -f app.log | grep --line-buffered ERROR
```

**What you'll see:** `watch` re-runs a command every second (here: disk and memory) and redraws it in place, with a header showing the interval and time. It turns any one-shot status command into a live dashboard. The `tail -f | grep` pipeline follows a log and prints only matching lines as they arrive — but only because of `--line-buffered`. Without it, `grep` buffers its output when writing to a pipe, and your "live" errors show up in batches minutes later, which has confused many people (including me) into thinking the app went quiet.

**Why it matters:** buffering is one of those invisible behaviours that bites in production too — a service that "stopped logging" is often a service whose stdout is block-buffered because it is writing to a pipe instead of a terminal. Knowing the `--line-buffered` trick means you also recognise the disease when your own program has it.

**Try this variation:** `watch -d -n 2 'ss -tn | wc -l'` — the `-d` highlights what changed between refreshes, so you can watch a connection count climb (or leak) in real time.

## The pick-one challenge

Don't install everything. Pick **one** of these and use it today, on a real problem:

- Something won't start? `strace` it, or check `ss -tulpn`.
- Machine feels slow? `htop`, then `iotop`.
- Hunting for a file or a past command? `rg` / `fd` / Ctrl+R with `fzf`.
- Service misbehaving? `journalctl -u <service> -f`.
- Moving a file? `python3 -m http.server 8000`.

My pick, if you only try one: **`strace`**. Watching a real program's syscalls live — the `execve`, the loader opening libraries, the directory opened as a file — makes the whole fork/exec/file-descriptor model click in a way reading about it never quite does. And once you have seen a process ask the kernel for things, you debug differently forever: less guessing, more watching.
