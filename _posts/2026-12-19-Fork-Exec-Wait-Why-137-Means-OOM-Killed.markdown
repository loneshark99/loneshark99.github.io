---
layout: post
title: "Fork, Exec, Wait — Why 137 Means OOM-Killed"
description: "A Flink SQL Gateway + Paimon pod died with exit 137 on local Kubernetes. Tracing that number: 137 = 128 + 9 (SIGKILL), the shell fork/exec/wait dance, the tweak window between fork and exec, and runnable C experiments."
date: 2026-12-19 14:25:00 -0800
categories: [c, systems]
tags: [c, linux, fork, exec, kubernetes, flink, paimon, oom, systems, interview]
---

# Fork, Exec, Wait — Why 137 Means OOM-Killed

Today I was running Flink SQL Gateway on my local Kubernetes, writing to Apache Paimon. Four INSERT statements, one pod with 1 GB of memory. The data never landed — the pod crashed with exit code **137**. I ran the inserts one at a time instead, which worked, because I just wanted to learn. But 137 stuck in my head, and pulling on it unraveled how Linux actually starts every program I run.

> **Working code:** [Blog-Demo-Apps/c/fork-exec-lab](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/c/fork-exec-lab) — `fork_lab.c`, `kill_child.c`, `env_child.c`, `redirect_dup2.c`, `experiments.sh`, plus a README with build commands and expected output. Compile-tested and run 2026-12-19 with gcc 13.3.0 (`-std=c17 -Wall -Wextra -pedantic`); outputs below are the actual runs.

## The one equation

```
137 = 128 + 9        9 = SIGKILL
```

Exit codes above 128 reported by a shell mean **128 + the signal number that killed the process**. The app did not exit — it was killed. In Kubernetes that surfaces as `OOMKilled`, exit 137. Same in Docker. SIGTERM would be 128 + 15 = 143.

First question I asked: who reports 137, if the app is dead? The **parent**. A process killed by SIGKILL never runs again, so it cannot report anything. Its parent learns how it ended via `waitpid()` and reports that. In a terminal, the parent is your shell. In Kubernetes, the parent chain is the container runtime and kubelet — which is why `kubectl` shows 137.

That raised the real question: why is the shell my app's parent at all? I just ran the app.

## The shell forks itself

Because the shell is what starts your app, and Linux process creation is a two-step dance:

![Diagram of fork, exec and wait: the shell (PID 1000) forks a child copy with a new PID 1001; in the tweak window the child can set env vars, dup2 redirects, pipes and limits; execve replaces the child's image with the app while keeping PID 1001; the parent waitpid decodes either a normal exit code or a killing signal, and the shell reports 128 plus the signal, so SIGKILL shows as 137]({{ '/assets/images/c/fork-exec-wait-137.svg' | relative_url }})

```text
        shell (PID 1000)
            |  fork()
            +--------------> child copy of shell (PID 1001, new PID)
            |                      |  tweak window: env vars, dup2 redirects,
            |                      |  pipes, limits, chdir
            |                      |  execve("/usr/bin/echo", ...)
            |                      v
            |                 echo program (STILL PID 1001, image replaced)
            |  waitpid(1001)       |  exits 0  /  killed by signal 9
            v                      v
        shell reads status: normal exit code, OR signal -> reports 128+signal
```

- **`fork()`** copies the process. The child gets a **new PID**. `fork()` returns twice: `0` in the child, the child's PID in the parent. That return value is how the same code knows which side it is on.
- **`exec`** replaces the child's program image with your app, **keeping the same PID**. The forked shell *becomes* your app. This was the part that felt convoluted to me — a copy of the shell, just to throw it away? Yes. That is exactly the design.
- **`waitpid()`** is how the parent, which stayed alive the whole time, collects the ending: `WIFEXITED`/`WEXITSTATUS` for a normal exit, `WIFSIGNALED`/`WTERMSIG` for a killing signal.

Why not just launch the app directly? Because the gap between `fork` and `exec` — the **tweak window** — is where all the setup lives. In that window the child can change environment variables, redirect file descriptors with `dup2`, wire up pipes, set resource limits, change directory — before the new program starts. Shell redirection (`echo hi > out.txt`), pipelines (`a | b`), and container setup are all built in that window. Windows does none of this: `CreateProcess` creates the process with the program already loaded, no copy-then-replace, no in-child tweak window. Linux's version looks like shenanigans until you see what the window buys.

## See it working

`fork_lab.c` — fork, child prints its PID/parent/env, execs `echo`, parent decodes the status:

```c
pid_t p = fork();
if (p == 0) {
    printf("child  pid=%d parent=%d MYVAR=%s\n",
           (int)getpid(), (int)getppid(), getenv("MYVAR"));
    fflush(stdout);
    execlp("echo", "echo", "hello from exec'd echo (same pid as child)",
           (char *)NULL);
    perror("exec failed");
    _exit(127);
}
int status;
waitpid(p, &status, 0);
if (WIFEXITED(status))   printf("parent: exited code=%d\n", WEXITSTATUS(status));
if (WIFSIGNALED(status)) printf("parent: killed signal=%d shell-style=%d\n",
                                WTERMSIG(status), 128 + WTERMSIG(status));
```

Actual run:

```text
$ gcc -std=c17 -Wall -Wextra -pedantic -o fork_lab fork_lab.c
$ MYVAR=hello ./fork_lab ; echo "shell sees $?"
parent pid=3183 MYVAR=hello
child  pid=3184 parent=3183 MYVAR=hello
hello from exec'd echo (same pid as child)
parent: child exited normally, code=0
shell sees 0
```

Note the `fflush(stdout)` before `fork()` in the full source. Remove it and redirect output to a file, and the parent line prints twice — buffered stdio gets copied into both processes by fork. That bug is worth causing once on purpose.

`kill_child.c` reproduces my pod in miniature — child sleeps, parent SIGKILLs it:

```text
child pid=3186 sleeping; parent will SIGKILL me
parent pid=3185 sending SIGKILL (9) to child 3186
parent: child killed by signal=9, shell-style=137
```

And no C at all, from the shell itself (`experiments.sh`):

```bash
sleep 30 & kill -9 $!; wait $!; echo $?     # 137 = 128 + 9
sleep 30 & kill -TERM $!; wait $!; echo $?  # 143 = 128 + 15
sh -c 'exit 3'; echo $?                     # 3, the app chose it
```

Two more experiments in the repo: `env_child.c` (`setenv` in the tweak window — the exec'd program sees the new value, the parent's env is unchanged because fork gave the child its own copy of memory) and `redirect_dup2.c` (`open` + `dup2(fd, 1)` in the child, then exec — `echo` never knows its stdout is a file; that is literally what the shell does for `>`). Plus `strace -f -e trace=fork,execve,wait4 ls` to watch the kernel do it live.

## Back to the Flink/Paimon pod

Now the incident reads cleanly. Paimon writer buffers plus 4 concurrent INSERTs in a 1 GB pod hit the memory cgroup limit. The kernel OOM killer sent SIGKILL to the JVM. The JVM never ran again — no stack trace, no graceful checkpoint, data not there. The runtime parent reported 128 + 9 = 137, and Kubernetes labeled it `OOMKilled`. One insert at a time worked because peak memory dropped under the limit.

Fixes, in order: raise the pod memory, reduce concurrent writers, shrink the Paimon writer buffer or shorten its commit interval. But the durable lesson is the decode: **137 is not an application error code, it is a death certificate signed by the parent.** When you see it, stop reading application logs for the cause and go look at memory limits.

This is also why the C series (Day 6: fork/exec/waitpid tiny shell, Day 7: pipes and dup2) matters to me. The syscall interface is defined in C headers, and every container, shell pipeline, and OOM kill I debug at work is this same fork/exec/wait machinery underneath.
