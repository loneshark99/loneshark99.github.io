---
layout: post
title: "Zero-Friction Android on Linux — Debugging Layers, stderr Traps, and a 75-Line User Daemon"
description: "What started as casting a Samsung Galaxy onto Ubuntu 24.04 turned into a layer-by-layer systems debugging tour: USB descriptors, Samsung's hidden sec_charging state, GVFS empty mounts, libc 4 KB pipe buffering, Android writing to stderr, and a zero-root systemd --user daemon."
date: 2026-12-25 19:20:00 -0800
categories: [linux, systems, productivity]
tags: [linux, ubuntu, android, systemd, udev, debugging, bash, automation, scrcpy, systems]
---

# Zero-Friction Android on Linux — Debugging Layers, `stderr` Traps, and a 75-Line User Daemon

All I wanted on my Ubuntu 24.04 desktop was a frictionless everyday setup with my Samsung Galaxy phone:

1. **Double-click a desktop icon** to see and control my phone screen (with hardware-accelerated video and audio), whether the USB cable is plugged in or I'm wireless across the room.
2. **Plug in the USB cable** and immediately see my phone's folders (`DCIM`, `Download`, `Documents`) inside Ubuntu's **Files** app — without swiping down Android notifications every single time.

Getting there exposed half a dozen subtle seams between Ubuntu, Wayland/GNOME, and Samsung's One UI. More importantly, solving each seam without guessing turned into a fun exercise in **layer-by-layer systems debugging**.

Here is the full debugging trail, the traps along the way, and the complete drop-in code.

---

## Architecture at a Glance

The finished setup runs **100% in user space** — zero `root` privileges, zero `/etc/udev` hacks, and zero third-party apps installed on the phone:

<div class="architecture-diagram" role="region" aria-label="Flowchart showing zero-root user-space automation connecting USB udev events and desktop shortcut launches to MTP GVFS mounts and wired or wireless scrcpy" tabindex="0" markdown="1">

```mermaid
flowchart LR
    USB["USB Plug-in Event"] --> UDEV["stdbuf -oL udevadm monitor"]
    UDEV --> SVC["systemd --user Service"]
    SVC -->|"1. Refresh IP + port 5555"| WIFI["~/.config/scrcpy-wifi-ip"]
    SVC -->|"2. svc usb setFunctions mtp"| PHONE["Samsung Galaxy (ADB + MTP)"]
    SVC -->|"3. gio mount refresh"| FILES["Ubuntu Files App (GVFS)"]
    ICON["Desktop Shortcut"] --> LAUNCH["scrcpy-launch"]
    LAUNCH -->|"Plugged in: USB / Unplugged: Wi-Fi"| SCRCPY["scrcpy v5.2 (VA-API + Audio)"]
    WIFI -.-> LAUNCH

    classDef trigger fill:#0f172a,stroke:#0f172a,color:#ffffff
    classDef service fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef state fill:#fef3c7,stroke:#d97706,color:#78350f
    classDef outcome fill:#dcfce7,stroke:#16a34a,color:#14532d

    class USB,ICON trigger
    class UDEV,SVC,LAUNCH service
    class WIFI,PHONE state
    class FILES,SCRCPY outcome
```

</div>

---

## Trap 1: Don't `apt install scrcpy` on Ubuntu 24.04

**[scrcpy](https://github.com/Genymobile/scrcpy)** is the gold standard for mirroring and controlling Android on Linux. Naturally, the first instinct on Ubuntu is `sudo apt install scrcpy`.

Checking the package version first saved a huge headache:

```bash
apt-cache policy scrcpy
# Candidate: 1.25-1ubuntu1
```

Ubuntu 24.04's `universe` repository ships `scrcpy 1.25` — a pre-2.0 release that predates audio forwarding and fails outright on modern Android versions (Android 14 through Android 17).

> **Tip:** You don't need `sudo` or a C/Meson build toolchain to run the latest `scrcpy`. Upstream publishes self-contained Linux tarballs bundling `scrcpy`, `scrcpy-server`, and a matching `adb` binary that drop straight into `~/.local/bin`.

```bash
mkdir -p ~/.local/opt ~/.local/bin
curl -fsSL https://github.com/Genymobile/scrcpy/releases/download/v5.2/scrcpy-linux-x86_64-v5.2.tar.gz \
  | tar -xz -C ~/.local/opt

ln -sf ~/.local/opt/scrcpy-linux-x86_64-v5.2/scrcpy ~/.local/bin/scrcpy
ln -sf ~/.local/opt/scrcpy-linux-x86_64-v5.2/adb ~/.local/bin/adb
```

---

## Layer-by-Layer Debugging: "Quit Thinking and Look"

When you plug a phone into Linux and `scrcpy` or file browsing fails, it is tempting to paste random forum fixes. A much faster habit is to **split the stack from the bottom up** using 2-second read-only checks.

### Layer 1: Did the Linux Kernel See Hardware?

First plug-in attempt: `adb devices` was empty. Was it a permissions issue, or a physical layer issue?

```bash
lsusb
journalctl -k -n 20 --no-pager
```

Neither `lsusb` nor the kernel ring buffer showed *any* USB event when the cable was plugged in — even though the phone screen said "Charging." That immediately ruled out Linux drivers and permissions: **charge-only USB cables** wire the 5V/GND power pins without the D+/D- data lines. Swapping to a data-capable cable immediately produced:

```text
Bus 001 Device 005: ID 04e8:6860 Samsung Electronics Co., Ltd Galaxy series, misc. (MTP mode)
```

Checking Ubuntu's device ACL confirmed user-space permissions were already granted automatically — no custom `/etc/udev/rules.d` needed:

```bash
getfacl /dev/bus/usb/001/005
# user:youruser:rw-
# group::rw-
```

### Layer 2: Samsung One UI's Two Hidden Gates

Even with hardware detected, `lsusb -v -d 04e8:6860` showed the phone was exposing `MTP` and `CDC ACM`, **not** the `ADB` USB interface. On modern Samsung Galaxy devices (One UI 6+), two menu quirks hide USB debugging:

1. **Nested Build Number:** Unlike stock Android (*Settings → About phone → Build number*), Samsung tucks it under **Settings → About phone → Software information → Build number** (tap 7 times), after which **Developer options** appears at the very bottom of the main Settings list.
2. **Auto Blocker:** If **USB debugging** is greyed out inside Developer options, Samsung's **Auto Blocker** (*Settings → Security and privacy → Auto Blocker*) is actively blocking USB data commands and needs to be toggled off.

> **Important:** When the *"Allow USB debugging?"* prompt appears on the phone, tick **"Always allow from this computer"** before tapping **Allow**. Without that checkbox, Android grants a one-time session authorization that evaporates the moment the USB bus re-enumerates or you unplug the cable.

---

## Mystery 1: Why Is My Phone Folder Empty in Ubuntu's Files App?

With `scrcpy` streaming smoothly at 1080×2340 over VA-API hardware decoding, a second annoyance popped up: clicking **SAMSUNG Android** in Ubuntu's **Files** (Nautilus) app opened a **completely empty folder**.

Split the boundary again: is Ubuntu's file manager broken, or is the phone withholding storage?

### Step 1: Inspect GNOME's Virtual Filesystem (`gvfs`)

Every sidebar mount in Ubuntu's **Files** app is a FUSE directory under `/run/user/$UID/gvfs/` managed by `gio mount`:

```bash
gio mount -li | grep -A 6 "SAMSUNG"
ls -la "/run/user/$(id -u)/gvfs/mtp:host=SAMSUNG_SAMSUNG_Android_R5CX00EXAMPLE"
# total 0
```

Ubuntu *had* mounted the phone, and `gvfsd-mtp` was running — yet the directory had `total 0` entries, and forcing a remount returned `Input/output error`. Ubuntu wasn't losing files; the phone was refusing MTP storage requests.

### Step 2: Ask Android's USB Service Directly

Since `adb` was already authorized, we could ask Android's `usb` system service directly what USB mode the phone was actually in:

```bash
adb shell svc usb getFunctions
# sec_charging
```

There was the culprit: **`sec_charging`** (*Samsung Electronics Co. charging-only mode*). Every time you unplug and replug a USB cable, Samsung resets the active USB function back to charging-only.

Testing the fix live from the terminal took two lines:

```bash
adb shell svc usb setFunctions mtp
gio mount mtp://SAMSUNG_SAMSUNG_Android_R5CX00EXAMPLE/
```

Listing that exact same `/run/user/$UID/gvfs/mtp:host=...` path immediately revealed `Internal storage` (`DCIM`, `Documents`, `Download`, `Pictures`, and more).

---

## Automating Everything Without `root` (and Three Classic Linux Gotchas)

Knowing the manual fix is nice; **never having to run it manually again** is better. Every time I plug in my phone, I want Ubuntu to:

1. Switch Samsung out of `sec_charging` into `mtp` automatically.
2. Refresh GNOME's `gio mount` so **Internal storage** is populated immediately (even if my phone screen was locked for the first few seconds after plugging in).
3. Record my phone's current Wi-Fi IP and arm TCP port `5555` so wireless `scrcpy` works the moment I unplug the cable.

### Why `/etc/udev/rules.d/` Is the Wrong Tool Here

People usually reach for root `udev` rules on USB plug-in. Here, a root `udev` rule fights you at every turn:
- It runs as `root`, outside your logged-in desktop session.
- It doesn't automatically see your user D-Bus session (`DBUS_SESSION_BUS_ADDRESS`), which `gio mount` needs in order to talk to GNOME's `gvfsd-mtp`.
- It doesn't read your user's `~/.android/adbkey`.

Instead, running a **`systemd --user` service** tied to `graphical-session.target` and listening to **`udevadm monitor`** runs 100% as your normal user, uses `0%` CPU while idle (~1.6 MB RSS), and has native access to both `adb` and GNOME's GVFS mounts.

Building and testing it live uncovered **three subtle traps**:

### Gotcha 1: The 4 KB Pipe Buffer (`stdbuf -oL`)

If you write:

```bash
udevadm monitor --udev --subsystem-match=usb/usb_device | while read -r line; do ...
```

nothing happens when you plug in your phone! When a C program's `stdout` is connected to an interactive terminal (TTY), libc flushes on every newline. When piped into `while read`, libc switches to **4 KB block buffering** — holding onto single plug-in lines until 4,096 bytes accumulate. Prefixing with `stdbuf -oL` forces line-buffered `stdout` so the loop wakes up within milliseconds.

### Gotcha 2: Android's `svc usb getFunctions` Prints to `stderr`!

In my first draft of the daemon, I wrote:

```bash
# BUG: returns an empty string!
usb_func=$(adb -s "$usb_serial" shell svc usb getFunctions 2>/dev/null)
```

The service started cleanly, yet the phone stayed stuck in `sec_charging`. Testing `stdout` vs. `stderr` directly revealed why:

```bash
echo "STDOUT: [$(adb shell svc usb getFunctions 2>/dev/null)]"
# STDOUT: []

echo "COMBINED: [$(adb shell svc usb getFunctions 2>&1)]"
# COMBINED: [sec_charging]
```

Android's `svc usb getFunctions` writes its normal output (`sec_charging` / `mtp`) to **file descriptor 2 (`stderr`)**, not `stdout`! Redirecting `2>/dev/null` blinded the script. Capturing `2>&1` fixed it instantly.

### Gotcha 3: Idempotency Prevents Infinite USB Loops

Calling `svc usb setFunctions mtp` causes the phone to detach and re-attach on the USB bus — firing a *second* `udev` `add` event two seconds later. Because the script checks *"is the current function already `mtp`?"* before mutating state, and checks *"is the GVFS folder already non-empty?"* before remounting, the second event exits cleanly in milliseconds instead of causing an infinite reconnect loop.

---

## The Complete Drop-In Setup

### 1. Automatic USB MTP + Wireless Arming Script (`~/.local/bin/android-usb-automount`)

Create `~/.local/bin/android-usb-automount` and mark it executable (`chmod +x ~/.local/bin/android-usb-automount`):

```bash
#!/usr/bin/env bash
export PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"
ADB="$HOME/.local/bin/adb"
IP_FILE="$HOME/.config/scrcpy-wifi-ip"
GVFS_DIR="/run/user/$(id -u)/gvfs"

sync_usb_mtp() {
    sleep 1.5
    local usb_serial
    usb_serial=$("$ADB" devices 2>/dev/null | tail -n +2 | awk '$2 == "device" && $1 !~ /:/ {print $1; exit}')
    [ -z "$usb_serial" ] && return 0

    # 1. Keep wireless scrcpy IP & port 5555 fresh whenever USB is plugged in
    local wifi_ip tcp_port
    wifi_ip=$("$ADB" -s "$usb_serial" shell ip -f inet addr show wlan0 2>/dev/null \
        | awk '/inet / {sub(/\/.*/, "", $2); print $2; exit}' | tr -d '\r')
    if [ -n "$wifi_ip" ]; then
        mkdir -p "$HOME/.config"
        echo "$wifi_ip" > "$IP_FILE"
        tcp_port=$("$ADB" -s "$usb_serial" shell getprop service.adb.tcp.port 2>/dev/null | tr -d '\r')
        if [ "$tcp_port" != "5555" ]; then
            "$ADB" -s "$usb_serial" tcpip 5555 >/dev/null 2>&1 || true
            sleep 2
            timeout 5 "$ADB" -s "$usb_serial" wait-for-device >/dev/null 2>&1 || true
        fi
    fi

    # 2. If phone defaulted to charging-only (sec_charging), switch to MTP file transfer
    # Note: Android's `svc usb getFunctions` prints its result to stderr!
    local usb_func
    if usb_func=$("$ADB" -s "$usb_serial" shell svc usb getFunctions 2>&1); then
        usb_func=$(echo "$usb_func" | tr -d '\r')
        if [ -n "$usb_func" ] && ! echo "$usb_func" | grep -qi "mtp"; then
            "$ADB" -s "$usb_serial" shell svc usb setFunctions mtp >/dev/null 2>&1 || true
            sleep 2.5
            timeout 5 "$ADB" -s "$usb_serial" wait-for-device >/dev/null 2>&1 || true
        fi
    fi

    # 3. Ensure Ubuntu's GVFS MTP mount is refreshed and populated
    local attempt mtp_uri mtp_dir
    for attempt in 1 2 3 4 5 6 7 8 9 10; do
        "$ADB" devices 2>/dev/null | awk '$2 == "device" && $1 !~ /:/ {found=1} END {exit !found}' || return 0

        mtp_dir=$(find "$GVFS_DIR" -maxdepth 1 -mindepth 1 -name 'mtp:host=*' 2>/dev/null | head -n 1)
        if [ -n "$mtp_dir" ] && [ -n "$(ls -A "$mtp_dir" 2>/dev/null)" ]; then
            return 0
        fi

        mtp_uri=$(gio mount -li 2>/dev/null | awk -F= '/activation_root=mtp:\/\// {print $2; exit}' | tr -d '\r ')
        [ -z "$mtp_uri" ] && mtp_uri="mtp://SAMSUNG_SAMSUNG_Android_${usb_serial}/"

        gio mount -u "$mtp_uri" >/dev/null 2>&1 || true
        sleep 0.5
        gio mount "$mtp_uri" >/dev/null 2>&1 || true
        sleep 1.5

        mtp_dir=$(find "$GVFS_DIR" -maxdepth 1 -mindepth 1 -name 'mtp:host=*' 2>/dev/null | head -n 1)
        if [ -n "$mtp_dir" ] && [ -n "$(ls -A "$mtp_dir" 2>/dev/null)" ]; then
            return 0
        fi
        sleep 1
    done
}

# Sync immediately on service startup (in case phone is already plugged in)
sync_usb_mtp

# Watch for future USB plug-in events
stdbuf -oL udevadm monitor --udev --subsystem-match=usb/usb_device | while read -r line; do
    case "$line" in
        *" add "*)
            sync_usb_mtp
            ;;
    esac
done
```

### 2. User `systemd` Unit (`~/.config/systemd/user/android-usb-automount.service`)

```ini
[Unit]
Description=Automatically switch Android USB to MTP File Transfer and mount in GNOME Files
After=graphical-session.target
PartOf=graphical-session.target

[Service]
Type=simple
ExecStart=%h/.local/bin/android-usb-automount
Restart=on-failure
RestartSec=3

[Install]
WantedBy=graphical-session.target
```

Enable and start it immediately:

```bash
systemctl --user daemon-reload
systemctl --user enable --now android-usb-automount.service
```

### 3. Smart USB-or-Wi-Fi Launcher (`~/.local/bin/scrcpy-launch`)

This wrapper automatically uses USB when plugged in, seamlessly falls back to Wi-Fi when unplugged, guards against duplicate windows exhausting hardware MediaCodec encoders on accidental double-clicks, and surfaces desktop notifications if the phone is waiting for authorization:

```bash
#!/usr/bin/env bash
ADB="$HOME/.local/bin/adb"
SCRCPY="$HOME/.local/bin/scrcpy"
ICON="$HOME/.local/opt/scrcpy-linux-x86_64-v5.2/scrcpy.png"
IP_FILE="$HOME/.config/scrcpy-wifi-ip"

notify() {
    if command -v notify-send >/dev/null 2>&1; then
        notify-send -i "$ICON" "Phone Cast (scrcpy)" "$1"
    fi
}

if pgrep -x scrcpy >/dev/null 2>&1; then
    notify "Phone Cast window is already open."
    exit 0
fi

for arg in "$@"; do
    case "$arg" in
        --tcpip*|-s|-d|-e)
            "$SCRCPY" "$@" || notify "Failed to connect ($*). Check USB/Wi-Fi connection and phone screen."
            exit $?
            ;;
    esac
done

DEVICES_OUT=$("$ADB" devices 2>/dev/null | tail -n +2 | sed '/^[[:space:]]*$/d')

if echo "$DEVICES_OUT" | grep -q '[[:space:]]unauthorized$'; then
    notify "Check your phone screen! Tick 'Always allow from this computer' and tap Allow."
    exit 1
fi

USB_SERIAL=$(echo "$DEVICES_OUT" | awk '$2 == "device" && $1 !~ /:/ {print $1; exit}')
if [ -n "$USB_SERIAL" ]; then
    mkdir -p "$HOME/.config"
    WIFI_IP=$("$ADB" -s "$USB_SERIAL" shell ip -f inet addr show wlan0 2>/dev/null \
        | awk '/inet / {sub(/\/.*/, "", $2); print $2; exit}' | tr -d '\r')
    if [ -n "$WIFI_IP" ]; then
        echo "$WIFI_IP" > "$IP_FILE"
        TCP_PORT=$("$ADB" -s "$USB_SERIAL" shell getprop service.adb.tcp.port 2>/dev/null | tr -d '\r')
        if [ "$TCP_PORT" != "5555" ]; then
            "$ADB" -s "$USB_SERIAL" tcpip 5555 >/dev/null 2>&1 || true
            sleep 2
            timeout 5 "$ADB" -s "$USB_SERIAL" wait-for-device >/dev/null 2>&1 || true
        fi
    fi
    "$SCRCPY" -s "$USB_SERIAL" "$@" || notify "Connection interrupted. Check your phone's 'Allow USB debugging?' prompt."
    exit $?
fi

NET_SERIAL=$(echo "$DEVICES_OUT" | awk '$2 == "device" && $1 ~ /:/ {print $1; exit}')
if [ -n "$NET_SERIAL" ]; then
    "$SCRCPY" -s "$NET_SERIAL" "$@" && exit 0
fi

if [ -s "$IP_FILE" ]; then
    SAVED_IP=$(cat "$IP_FILE")
    "$SCRCPY" --tcpip="+$SAVED_IP:5555" "$@" && exit 0
fi

notify "Phone not connected. Plug in via USB once (and tick 'Always allow') to enable automatic Wi-Fi casting."
exit 1
```

### 4. GNOME Desktop Shortcut (`~/Desktop/scrcpy.desktop`)

> **Note:** The FreeDesktop specification rejects single quotes and shell operators like `||` inside `.desktop` `Exec=` lines — always put shell logic in a helper script and run `desktop-file-validate` so GNOME doesn't silently ignore the launcher. On Ubuntu GNOME, setting `metadata::trusted true` via `gio` makes the Desktop icon immediately double-clickable.

Save to `~/Desktop/scrcpy.desktop` (replacing `/home/youruser` with your actual home directory path, since `.desktop` files don't expand `$HOME`):

```ini
[Desktop Entry]
Version=1.0
Name=Phone Cast (scrcpy)
Comment=Display and control your Android phone on Ubuntu
GenericName=Android Screen Mirror
Exec=/home/youruser/.local/bin/scrcpy-launch
Icon=/home/youruser/.local/opt/scrcpy-linux-x86_64-v5.2/scrcpy.png
Type=Application
Terminal=false
StartupNotify=true
StartupWMClass=scrcpy
Categories=Utility;
Actions=wireless;screen-off;

[Desktop Action wireless]
Name=Cast over Wi-Fi (--tcpip)
Exec=/home/youruser/.local/bin/scrcpy-launch --tcpip

[Desktop Action screen-off]
Name=Cast with Phone Screen Off
Exec=/home/youruser/.local/bin/scrcpy-launch --turn-screen-off --stay-awake
```

Then validate and trust it:

```bash
chmod +x ~/.local/bin/scrcpy-launch ~/Desktop/scrcpy.desktop
desktop-file-validate ~/Desktop/scrcpy.desktop
gio set ~/Desktop/scrcpy.desktop metadata::trusted true
```

---

## Three Takeaways for Systems Debugging

1. **Split the stack before changing anything.** Run one 2-second read-only check (`lsusb`, `gio mount -li`, `adb shell svc usb getFunctions`) to prove *which* layer owns the problem before applying fixes.
2. **Treat every GUI as a wrapper.** File manager sidebars (`/run/user/$UID/gvfs`), desktop icons (`gio info`), and Android dropdown toggles (`svc usb`) are all backed by inspectable files and commands.
3. **Automate idempotently at the event source.** Combining `systemctl --user` with event streams like `stdbuf -oL udevadm monitor` turns repetitive manual clicks into ~1.6 MB of quiet background glue — no `root` required.
