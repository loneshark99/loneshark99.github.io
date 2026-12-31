---
layout: post
title: "The Complete Linux Debugging Guide: From It Won't Boot to Why Is It So Slow?"
date: 2026-12-31 12:00:00 +0000
categories: [linux, debugging, devops]
series: linux-debugging
series_day: 1
description: "Every command, log, and workflow you need to debug any Linux system like a senior SRE - boot, systemd, networking, disk, memory, CPU, permissions, and strace."
---

{% include series-nav.html %}

Linux rarely fails mysteriously. It fails at a specific layer and usually leaves evidence. A service did not start because a port was taken. A disk stays full after you delete a huge log because a process holds the deleted file open. SSH rejects your key because a directory is group-writable. The machine feels slow with idle CPU because processes wait on disk.

You do not need to memorize hundreds of commands. You need to know which layer to check first and what evidence would prove or disprove your theory. This guide works from boot to services, networking, disk, CPU and memory, permissions, process tracing, and packages, and ends with a 60-second checklist for any unfamiliar machine. Read the first section, then search for your symptom.

Bookmark it and search for your symptom. But read the first section. It prevents the most common mistake: fixing the wrong thing confidently.

## 1. Golden Debugging Workflow

When something breaks, my first rule is simple: observe before you change. Restarting a service, clearing a cache, or rebooting a box may make the symptom disappear, but it also destroys the evidence that would tell you why it happened. If users are down, restore service first and be honest that you traded diagnosis for recovery. If you have even two minutes, capture the state first.

I start with four questions. What exactly is broken, in one sentence? When did it last work? What changed since then? How wide is the blast radius: one process, one machine, or everything? "Nginx returns 502 since the 10:15 deploy and the app is restarting" is workable. "The website is down" is not.

Next, I check the boring resources before the clever theories. Disk full, memory exhausted, clock wrong, DNS broken, and a service that is simply not running explain a shocking share of incidents. Senior engineers are not senior because they know exotic commands. They are senior because they check the boring things quickly, every time, without ego.

```bash
date
uptime
whoami; hostname
df -h
free -h
systemctl --failed
journalctl -p err -b --no-pager | tail -n 100
```

That block shows the time, uptime and load, disk and memory pressure, failed units, and this boot's errors. Load needs context: load 8 on 4 cores means queueing, while on 64 cores it is nothing. Check `nproc` before you panic.

Then form one hypothesis and test it with the smallest command that could prove it wrong. If you suspect DNS, run `dig` instead of restarting networking. If you suspect a port conflict, run `ss`. Change one variable at a time and note what you changed.

A few habits help everywhere. Read the whole error message, including the last line. Check logs around when the problem started, not just the last ten lines. Prefer read-only commands first: `status`, `show`, `list`, `cat`, and `journalctl` do not make things worse. Use `sudo` deliberately, because running everything as root hides permission bugs that will bite the real service user. When you find the cause, ask what would have caught it earlier: a disk alert, a health check, a config test in CI.

## 2. Boot Problems

Boot failures feel scary because you may not have a shell, SSH, or logs. But boot is a chain, and each link fails differently: firmware hands off to the bootloader, GRUB loads the kernel and initramfs, the kernel mounts the root filesystem, then systemd starts services. Your job is to find which link broke.

If the GRUB menu appears but boot hangs or reboots, suspect a bad kernel, a broken initramfs, or a wrong root device. Press `e` at the menu to edit the entry temporarily. Check the `root=` parameter on the `linux` line, remove `quiet splash` to see kernel messages, and try adding `systemd.unit=rescue.target` for a rescue shell. These edits vanish on reboot, so they are safe to try.

If GRUB itself is missing or drops to a `grub>` prompt, the bootloader cannot find its config or the boot partition. From a live USB, the usual repair is to mount the installed system, bind-mount the virtual filesystems, chroot in, and reinstall GRUB. The exact device names vary, so identify them first with `lsblk -f` and never guess a disk name.

```bash
lsblk -f
sudo mount /dev/sda2 /mnt
sudo mount /dev/sda1 /mnt/boot/efi
for d in dev proc sys run; do sudo mount --bind /$d /mnt/$d; done
sudo chroot /mnt
grub-install /dev/sda
update-grub
exit
```

On Debian and Ubuntu, `update-grub` regenerates the config. On Fedora and RHEL family systems, the equivalent is often `grub2-mkconfig -o /boot/grub2/grub.cfg`, and package names differ. The principle is the same: reinstall the bootloader code, regenerate its config, and confirm the kernel and initramfs files actually exist in `/boot`.

Emergency mode usually means a filesystem in `/etc/fstab` failed to mount, the root filesystem needs repair, or a critical unit failed early. A common cause is a data disk in fstab that was removed or renamed. Correct or comment out the bad entry, or add `nofail` for non-critical mounts so a missing disk does not block boot.

```bash
systemctl status
journalctl -xb -p err --no-pager
cat /etc/fstab
lsblk -f
blkid
```

Compare the UUIDs in `/etc/fstab` with the UUIDs from `blkid`. UUIDs are stable across reboots; device names like `/dev/sdb1` are not, which is why fstab should use UUIDs. If you edit fstab, test it before rebooting with `sudo mount -a`. That command mounts everything in fstab now, so errors show up while you still have a shell instead of at the next boot.

A kernel panic is the kernel giving up, often from hardware faults, a bad driver, a corrupt filesystem, or memory errors. Copy the panic text, especially any module names, then boot the previous kernel from the GRUB advanced options menu. If the old kernel works, you have isolated the problem to the new kernel or its initramfs. On Ubuntu, `sudo update-initramfs -u` rebuilds the initramfs.

Once the machine does boot, but slowly, measure instead of guessing:

```bash
systemd-analyze
systemd-analyze blame
systemd-analyze critical-chain
```

`systemd-analyze` splits firmware, bootloader, kernel, and userspace time. `blame` ranks units by activation time. `critical-chain` shows the chain that actually delayed the target, which matters because a slow unit running in parallel may not delay boot at all. Fix the chain, not just the longest bar.

## 3. Systemd and Services

Most modern Linux distributions use systemd, so service debugging starts with three commands: status, journal, and failed units. Learn these well and you can triage almost any "the app is down" report.

```bash
systemctl status nginx
systemctl is-active nginx
systemctl is-enabled nginx
systemctl --failed
journalctl -u nginx -n 100 --no-pager
journalctl -u nginx -f
journalctl -u nginx --since "30 min ago"
```

`systemctl status` shows state, main PID, memory, and recent log lines. Read the exit code: `status=1/FAILURE` is a process error, `203/EXEC` means systemd could not execute the binary, and `217/USER` points at a bad user or group in the unit file.

The journal holds the real story. `journalctl -u nginx -f` follows logs live while you restart a service or reproduce a request. `--since` and `--until` accept times like `"1 hour ago"`. Add `-p err` for error priority and above, `-b` for the current boot, and `-b -1` for the previous boot, which is gold after a crash and reboot if journal persistence is enabled.

When a service fails to start, I check four things in order. First, the config test the service itself provides, because applications usually know their own syntax: `nginx -t`, `sshd -t`, `apachectl configtest`. Second, the unit file systemd is actually using, which may not be the one you edited:

```bash
systemctl cat nginx
systemctl show nginx -p ExecStart -p User -p WorkingDirectory -p Environment
```

`systemctl cat` shows the unit file plus any drop-in overrides, in order. Overrides in `/etc/systemd/system/nginx.service.d/` are a classic source of "I changed the file but nothing happened." After editing any unit file, run `sudo systemctl daemon-reload` so systemd rereads it, then restart the service. Editing without reloading is another classic.

Third, port conflicts. "Address already in use" means something already owns that socket. Find it, do not just change your port and move on, because the other process might be a zombie copy of your own service from a failed deploy.

```bash
sudo ss -tulpn
sudo ss -tlnp 'sport = :8080'
sudo lsof -i :8080
```

In `ss -tulpn`, `-t` is TCP, `-u` is UDP, `-l` shows listening sockets, `-p` shows the process, and `-n` shows numeric ports instead of service names. Note the bind address too. Listening on `127.0.0.1:8080` means local only. Listening on `0.0.0.0:8080` means all IPv4 interfaces. Many "works on the server, fails from my laptop" bugs are exactly this distinction.

Fourth, dependencies and ordering. A service that needs the network or a database may start too early, crash, then succeed on manual restart, which looks flaky. Check `After=`, `Requires=`, and `Wants=` in the unit, and whether the app retries connections. Also check `systemctl show nginx -p Restart -p NRestarts`: a service restarting every few seconds can look up in a quick check while actually flapping. Read the first failure in the loop.

One more habit: after any fix, verify like a user. `systemctl is-active` returning `active` only means the process exists. Curl the endpoint, run the query, send the test request. A running process that returns errors is not fixed.

## 4. Networking

Networking bugs reward a layered approach. Do not start with tcpdump. Start by asking, in order: do I have an address, do I have a route, can I reach the gateway, does DNS resolve, can I open a TCP connection, and does the application respond? Each answer eliminates a layer.

```bash
ip addr
ip route
ip link
ping -c 4 1.1.1.1
ping -c 4 example.com
dig example.com
dig @8.8.8.8 example.com
```

`ip addr` shows interfaces and addresses. Only `127.0.0.1` means no address was assigned, so check `ip link` and DHCP. No default route in `ip route` means local network only. Pinging `1.1.1.1` tests IP connectivity without DNS: if the number works but the name fails, it is a DNS problem, not a network problem.

For DNS, `dig` shows the full answer, the server that replied, and the query time. `dig @8.8.8.8 example.com` asks a specific resolver, which tells you whether your local resolver is the problem or the record is missing. Check `/etc/resolv.conf`, and on systemd systems `resolvectl status` for per-link DNS servers. `nslookup example.com` is fine for a quick check, but `dig` gives record types and TTLs: try `dig MX example.com`, `dig TXT example.com`, or `dig -x 1.1.1.1` for reverse lookups.

Once DNS works, test the actual port. Ping only proves ICMP, and many servers block ICMP while serving traffic fine, so a failed ping does not prove a host is down.

```bash
nc -vz example.com 443
curl -v https://example.com
curl -I http://localhost:8080/health
ss -tnp state established
```

`nc -vz` attempts a TCP connection without sending application data. Connection refused usually means the host is reachable but nothing listens on that port, or a firewall actively rejects it. A timeout usually means packets are dropped by a firewall, security group, or routing problem. Refused versus timeout is one of the most useful signals in networking. `curl -v` shows DNS, TCP, TLS, and HTTP stages, so you can see exactly where it stalls.

For path problems, `traceroute` shows hops, but it can mislead because routers may deprioritize the ICMP replies it relies on. `mtr` combines traceroute and ping and shows loss per hop over time, which is far better for intermittent issues:

```bash
traceroute example.com
mtr example.com
mtr --report --report-cycles 20 example.com
```

Loss at the final hop matters. Loss at an intermediate hop with clean results beyond it usually just means that router rate-limits ICMP. Read mtr from the destination backwards.

Firewalls are the next layer. On Ubuntu, `sudo ufw status verbose` shows UFW rules. Elsewhere, `sudo iptables -L -n -v` or `sudo nft list ruleset` shows the packet filter. Cloud security groups and the host firewall are separate gates; opening one does not open the other. Confirm the bind address with `ss -tlnp` before blaming the firewall.

When you truly need packet-level truth, use tcpdump. It answers questions like "are packets arriving at all" and "is the other side replying."

```bash
sudo tcpdump -i any port 443
sudo tcpdump -i eth0 host 203.0.113.10 and port 22
sudo tcpdump -i any -nn 'tcp[tcpflags] & tcp-syn != 0'
```

Use `-nn` to stop name and port resolution. If SYN packets leave and no SYN-ACK returns, the problem is downstream: routing, firewall, or the remote host. If no inbound packets arrive, the problem is upstream of this machine. That boundary, my machine or not my machine, is often the most valuable thing tcpdump tells you.

## 5. Disk, Filesystem, I/O

A full disk breaks everything in confusing ways: services cannot write logs, databases refuse transactions, package installs half-finish, and SSH logins can fail. Check space early, and check inodes too, because a filesystem can be out of inodes while showing plenty of free gigabytes.

```bash
df -h
df -i
df -h /var
du -sh /var/log/* | sort -h | tail -n 20
sudo du -xhd1 / | sort -h
```

`df -h` shows space per filesystem and `df -i` shows inode use; millions of tiny files can exhaust inodes. `du` shows what consumes space. The `-x` flag stays on one filesystem and `-d1` limits depth. Work down one level at a time: root, then `/var`, then the biggest child.

```bash
ncdu /
sudo ncdu /var
```

The classic trap: you delete a huge log file, but `df -h` does not change. The space is not freed because a running process still has the deleted file open. On Linux, deleting a file removes its directory entry, but the inode and its blocks survive until the last open file descriptor closes. Find those processes with `lsof`:

```bash
sudo lsof +L1
sudo lsof | grep deleted
```

`lsof +L1` lists deleted but still open files. Restart or signal the process so it closes and reopens its log, or truncate in place next time with `: > app.log`. Truncation keeps the inode, so space is reclaimed immediately. This is why log rotation uses copytruncate or signals the process to reopen its logs.

Also check the journal and package caches, which grow quietly:

```bash
journalctl --disk-usage
sudo journalctl --vacuum-time=7d
du -sh ~/.cache /var/cache/apt/archives 2>/dev/null
```

Filesystem errors are a different category. If `dmesg` shows I/O errors, ext4 errors, or a filesystem remounted read-only, stop treating it as a space problem. A read-only remount is the kernel protecting your data after detecting corruption. Check the kernel log first:

```bash
dmesg | tail -n 100
journalctl -k -p err --no-pager | tail -n 50
mount | grep ' ro,'
```

`fsck` must run on an unmounted filesystem, or from rescue mode for root. Running it on a mounted filesystem can cause damage. For ext4, `sudo fsck -f /dev/sda2` forces a check. For XFS, use `xfs_repair`. Know your filesystem type from `lsblk -f` first. If the disk is failing and the data matters, image it before repair attempts.

For slow I/O rather than full disks, measure:

```bash
iostat -xz 1
vmstat 1
sudo iotop
```

In `iostat -xz 1`, watch `%util` for saturation and `await` for latency. High await with low throughput suggests a struggling device or a chatty workload. In `vmstat 1`, high `wa` means CPU waiting on I/O: the machine is storage-bound, and more CPU will not help. `iotop` names the process driving the I/O.

Finally, check drive health before trusting a disk with errors. For SATA and many NVMe drives, `smartctl` from smartmontools reports health and error counters:

```bash
sudo smartctl -H /dev/sda
sudo smartctl -a /dev/sda
sudo smartctl -a /dev/nvme0
```

Reallocated sectors, pending sectors, and uncorrectable errors trending up mean replace the drive and restore from backup. SMART passing is not a guarantee, but SMART failing is a clear warning. Backups you have never restored are a hope, not a backup, so test restores before the disk forces the issue.

## 6. CPU and Memory

"Why is it so slow" has three usual answers: something is eating CPU, something is eating memory and the system is swapping, or everything is waiting on I/O. The tools below separate those cases in about a minute.

```bash
top
htop
uptime
nproc
free -h
vmstat 1
```

In `top`, read the CPU line first. High `us` is user compute, `sy` is kernel work, `wa` is I/O wait, and `st` on a VM is steal time from an overcommitted hypervisor, which no guest tuning fixes. Press `M` to sort by memory and `P` by CPU. `htop` adds per-core bars, revealing a single-threaded process pinning one core.

For a snapshot you can paste into an incident channel, `ps` with explicit sorting is better:

```bash
ps aux --sort=-%mem | head -n 15
ps aux --sort=-%cpu | head -n 15
ps -eo pid,ppid,user,%cpu,%mem,etime,cmd --sort=-%cpu | head -n 15
```

The `etime` column shows how long a process has run, which helps spot the forgotten job from three days ago. Remember that `%cpu` in `ps` is an average over the process lifetime, while `top` shows recent use, so they can disagree honestly.

Linux uses free RAM for page cache, and that is healthy. In `free -h`, read `available`, not `free`. If available is healthy, memory is not your problem. If it is near zero and swap grows, `vmstat 1` will show sustained `si` and `so` as pages swap in and out.

When memory truly runs out, the kernel OOM killer picks a process and kills it to save the system. The victim is often your largest process, which may be the database, not the leaky script that caused the pressure. The evidence is in the kernel log:

```bash
dmesg | grep -i -E 'out of memory|oom|killed process'
journalctl -k --since "1 hour ago" | grep -i oom
free -h
```

Read which process the OOM killer chose and what else was running, then fix the real cause: the leak, the sizing, or the missing limits. With systemd, `MemoryMax=` caps a service and `systemd-cgtop` shows live cgroup use. A container with no memory limit on a shared host is an OOM incident waiting for a busy day. Check `dmesg` too for hardware errors and segfaults.

For slowness, my order is `uptime` with `nproc`, `top`, `free -h`, `vmstat 1`, then `iostat -xz 1` if wait is high, and sorted `ps` lists to name the culprits.

## 7. Permissions, Users, Security

Permission denied hides detail. Which user, which file, which directory in the path, and which bit? Answer those and the fix is small. Resist `chmod 777`: it trades a five-minute diagnosis for a permanent security hole.

Start with the basics:

```bash
id
ls -la /path/to/file
ls -ld /path/to/directory
namei -l /path/to/file
```

`id` shows your user and groups. In `ls -la`, directories need execute permission to traverse, read to list, and write to create or delete entries. A world-readable file is still unreachable if a parent directory blocks traversal. `namei -l` lists every path component with its permissions, so the blocking directory stands out. I use it whenever a service user cannot read a file that looks readable.

Fix ownership and modes precisely:

```bash
sudo chown appuser:appgroup /var/lib/myapp/data.db
chmod 640 /var/lib/myapp/data.db
chmod 750 /var/lib/myapp
sudo usermod -aG docker "$USER"
```

`chmod 640` means owner read-write, group read, others nothing. `750` on a directory means owner full access, group read and traverse, others nothing. Group changes from `usermod -aG` apply at next login, or use `newgrp` for the current shell. Be careful with recursive `chown -R` and `chmod -R` on the wrong path; prefer targeted fixes.

Access control lists add finer rules beyond owner, group, and others. If permissions look right but access is still denied, or a plus sign appears at the end of the permission string in `ls -l`, check ACLs:

```bash
getfacl /path/to/file
setfacl -m u:appuser:r-- /path/to/file
```

`getfacl` shows named user and group entries and the mask. `setfacl` grants a specific user access without changing ownership or opening the file to everyone. ACLs are powerful and easy to forget, so document them where your team will find them.

SELinux on Fedora and RHEL family systems, and AppArmor on Ubuntu and Debian, can deny access even when Unix permissions allow it. The symptom is a service failing with permission errors while the same command works manually. Check the mode and audit log instead of disabling the protection:

```bash
getenforce
sudo ausearch -m avc -ts recent
sudo aa-status
journalctl -k | grep -i apparmor
```

If `getenforce` says `Enforcing`, SELinux denials appear as AVC messages and `ausearch` finds them. The fix is usually a correct file context via `restorecon -Rv /path`, or a boolean via `setsebool`. For AppArmor, `aa-status` shows profiles and denials land in the kernel log. Diagnose the narrow denial instead of disabling the protection.

SSH has its own strict rules, and they exist for good reason. The SSH daemon refuses key authentication if your home directory, `.ssh` directory, or `authorized_keys` file is writable by others, because someone else could then add their key. The expected modes are `700` for `~/.ssh` and `600` for private keys and `authorized_keys`:

```bash
chmod 700 ~/.ssh
chmod 600 ~/.ssh/id_ed25519
chmod 600 ~/.ssh/authorized_keys
ls -la ~/.ssh
ssh -v user@host
```

When SSH fails, `ssh -v` shows which keys the client offered, and `journalctl -u ssh` or `journalctl -u sshd` on the server shows the server reason. No key offered is a client problem. A key offered and rejected means wrong key, wrong user, bad permissions, or an `AllowUsers` restriction.

Finally, sudo. `sudo -l` lists what you may run. If a command works with sudo but fails as the service user, you bypassed the bug, not fixed it. Test with `sudo -u appuser command` to reproduce service conditions.

## 8. Process Debugging with strace, ltrace, lsof, coredumpctl/gdb

When logs say nothing useful, watch the process itself. A running program is a sequence of system calls: open this file, connect to that socket, read, write, wait. `strace` shows those calls and their results, which turns speculation into observation.

```bash
strace -f -e trace=%file,network ls ~
strace -p 1234
strace -f -o /tmp/trace.log ./myprogram --flag
strace -c ./myprogram
```

`-f` follows child processes, essential for scripts that fork workers. `-e trace=%file,network` filters out memory-management noise. `-p` attaches to a running process to answer what it is stuck on. `-o` writes the trace to a file, and `-c` summarizes counts and time per syscall. Strace slows the traced process, so use it briefly and filter aggressively in production. Ctrl+C detaches and leaves the process running.

Read the errors at the end of strace lines. `ENOENT` means a path does not exist, and the path is printed there. `EACCES` is permission denied, `ECONNREFUSED` means the other end refused, and `EADDRINUSE` is a port conflict. A process blocked in `read` or `futex` is waiting, not computing.

`ltrace` is the cousin that traces library calls instead of syscalls. It is handy for seeing calls into libc and other shared libraries, like `malloc`, `getenv`, or a database client library, when the syscall view is too low level:

```bash
ltrace ./myprogram
ltrace -p 1234
```

It needs a dynamically linked binary and is not always installed, but it shows the arguments passed to library functions when syscalls are too low level.

`lsof` lists open files, and on Linux almost everything is a file: regular files, sockets, pipes, devices. That makes it a universal inspection tool.

```bash
sudo lsof -p 1234
sudo lsof -i :8080
sudo lsof -u appuser
sudo lsof /var/log/app.log
```

`lsof -p` shows the config a process actually read, the log it writes, and its sockets. `lsof -i :8080` finds a port owner. `lsof` on a path shows who has it open before you rotate or delete it. With the deleted-file trick from the disk section, it explains much impossible filesystem behavior.

For crashes, core dumps preserve the process memory at the moment of death so you can inspect it afterwards. On systemd systems, `coredumpctl` manages them:

```bash
coredumpctl list
coredumpctl info 1234
coredumpctl gdb 1234
```

`coredumpctl list` shows crashes with time, PID, and signal. `SIGSEGV` points at invalid memory access and `SIGABRT` often comes from an assertion or runtime abort. `coredumpctl gdb` opens the dump in gdb, where `bt` prints the crashing thread backtrace and `thread apply all bt` shows every thread. Even the library and function names make a useful bug report.

For a live hung process, gdb can attach and show where threads wait, but attaching pauses it, so treat it like strace. Safer first steps are `cat /proc/1234/status`, `cat /proc/1234/wchan`, and `ls -l /proc/1234/fd`. The `/proc` filesystem also answers how a process was started: check `cmdline`, `environ`, and `cwd`. Many sessions end there, with the wrong config path discovered.

## 9. Package and Dependency Issues

Package problems appear as unmet dependencies, held packages, half-configured state after an interrupted upgrade, or a missing shared library. Read the package manager output instead of forcing things. Force flags convert a clear error into a broken system.

On Debian and Ubuntu, the core commands are:

```bash
sudo apt update
sudo apt install package-name
sudo apt --fix-broken install
sudo dpkg --configure -a
apt-cache policy package-name
dpkg -l | grep package-name
```

`apt update` refreshes package lists; without it you may get stale versions or package not found. After an interrupted upgrade, `sudo dpkg --configure -a` finishes configuring packages and `sudo apt --fix-broken install` resolves broken dependencies. `apt-cache policy` shows installed and candidate versions and their repository. Held packages from `apt-mark showhold` explain refusals to upgrade, and `apt list --upgradable` previews changes.

On Fedora, RHEL, and relatives, the equivalents are:

```bash
sudo dnf check-update
sudo dnf install package-name
sudo dnf history
sudo dnf history undo last
rpm -q package-name
rpm -qf /usr/bin/some-command
```

`dnf history` is genuinely excellent: it records every transaction, and `dnf history undo` can roll one back when an upgrade breaks something. `rpm -qf` tells you which package owns a file, just as `dpkg -S /usr/bin/some-command` does on Debian systems. Knowing the owning package is how you reinstall exactly the thing that is corrupted instead of guessing.

The other classic failure is a missing or wrong shared library. The error looks like `error while loading shared libraries: libfoo.so.1: cannot open shared object file`. Diagnose with `ldd`, which lists the libraries a binary needs and where the loader finds them:

```bash
ldd /usr/bin/some-program
ldd /usr/bin/some-program | grep 'not found'
ldconfig -p | grep libfoo
```

A `not found` line names the missing library. Install the package that provides it and rerun `ldd`. Avoid copying `.so` files by hand; version mismatches cause subtler crashes. If the library exists but the loader misses it, check `/etc/ld.so.conf.d/` and run `sudo ldconfig`. Check `LD_LIBRARY_PATH` too, since a stale value can load the wrong version. Never run `ldd` on an untrusted binary; use `readelf -d` instead.

Language ecosystems have their own dependency layers, and the same principles apply: verify the environment, check for conflicts, and know which interpreter is actually running.

```bash
which python3
python3 --version
pip check
pip list --outdated
node --version
npm ls
```

`pip check` reports broken requirements in the current Python environment. Most Python dependency pain comes from mixing system packages, user installs, and virtual environments, so confirm `which python3` and whether a venv is active first. For Node, `npm ls` flags invalid or missing packages. A committed lockfile is what makes installs reproducible in any ecosystem.

If an install fails because the disk is full or a service failed to restart, fix that root cause first, then rerun the package command. Read the first error, not the cascade after it.

## 10. Final 60-second health check checklist

Here is the checklist I run on any unfamiliar or misbehaving machine. It takes about a minute, it is read-only, and it tells me which section of this guide to open next.

```bash
date; uptime; nproc
df -h; df -i
free -h
systemctl --failed
journalctl -p err -b --no-pager | tail -n 50
ss -tulpn
ip addr; ip route
ps aux --sort=-%cpu | head -n 10
ps aux --sort=-%mem | head -n 10
dmesg | tail -n 50
```

Ask one question per line. Is the clock right and load sane for the core count? Is any filesystem over 90 percent or out of inodes? Is available memory healthy? Did units fail? What errors did the journal record? Are services listening on the expected addresses? Is there an address and a default route? Who eats CPU and memory? Did the kernel complain?

Then verify like a user, because green dashboards and broken products coexist all the time. Curl the health endpoint. Run the query. Log in the way a customer would. The system is fixed when the user-visible behavior is correct, not when a process exists.

Remember the shape of the method. Define the symptom. Check boring resources. Read logs around the start time. Test one hypothesis with a read-only command. Change one thing at a time. Verify like a user. Write down what it was.

Linux will keep breaking in new and creative ways. That is fine. It also keeps telling you why, in journals, kernel logs, exit codes, and syscall traces, if you know where to listen. Now you do. Happy debugging, and may your disks never fill on a Friday.
