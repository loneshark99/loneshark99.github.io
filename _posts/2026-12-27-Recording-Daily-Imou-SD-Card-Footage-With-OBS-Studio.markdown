---
layout: post
title: "End-to-End Guide: Recording Daily Imou SD Card Footage with OBS Studio"
description: "The Imou PC Client locks direct SD card downloads behind a paid Imou Protect plan, and its built-in Record button stops every time Timeline Playback jumps between motion clips. This guide uses free OBS Studio to capture an entire day of clips into one continuous video file with the original camera audio."
date: 2026-12-27 21:25:00 -0800
categories: [home, productivity]
tags: [imou, obs-studio, security-camera, sd-card, recording, windows, video]
---

# End-to-End Guide: Recording Daily Imou SD Card Footage with OBS Studio

Because the Imou PC Client locks direct SD card downloads behind a paid Imou Protect plan — and automatically stops its built-in Record button every time Timeline Playback jumps between motion clips — this guide uses OBS Studio (free) to capture an entire day of clips into one continuous video file with original camera audio.

---

## Part 1: One-Time Setup (OBS Studio)

You only need to do this once. OBS automatically saves your layout, window target, and audio settings when you close it.

### 1. Install OBS Studio

Download and run the Windows installer from [obsproject.com/download](https://obsproject.com/download), or run this in Command Prompt / PowerShell:

```powershell
winget install -e --id OBSProject.OBSStudio
```

When the Auto-Configuration Wizard opens on first launch:

1. Choose **Optimize just for recording, I will not be streaming**.
2. Keep your default resolution and set FPS to **30** (plenty for security footage while keeping file sizes reasonable).
3. Click **Apply Settings**.

### 2. Add the Imou Window as a Source

1. Open the Imou PC Client and leave it unminimized on your desktop.
2. In OBS Studio, go to the **Sources** panel (bottom-left) and click the **+** button.
3. Select **Window Capture** and click **OK**.
4. In the Window dropdown, select **[Imou_en.exe]: Imou** and click **OK**.
5. *(Optional)* To crop out Imou's white top bar or sidebars, hold **Alt** on your keyboard and drag the red border handles in the OBS preview.
6. Click the small padlock icon next to Window Capture in the Sources panel so you don't accidentally move or resize the video frame later.

### 3. Configure Safe Recording Settings

1. Click **Settings** (bottom-right of OBS) > **Output**.
2. Set **Recording Format** to **Matroska Video (.mkv)** (or keep Hybrid MP4). This ensures that if your PC crashes or you stop early, everything recorded up to that point stays playable.
3. *(If using .mkv)* Go to **Settings > Advanced** and check **Automatically remux to mp4** so OBS creates a standard .mp4 copy automatically when you stop recording.
4. Click **Apply** and **OK**.

### 4. Set Up Audio (Capture Original Camera Voice Only)

In the **Audio Mixer** panel at the bottom of OBS:

**Desktop Audio** (left column):

- Speaker icon: must be **white (unmuted)** to capture the Imou clip's audio.
- Headphone icon: must be **gray with an X (off)** to prevent audio echo/feedback.

**Mic/Aux** (right column):

- Speaker icon: must be **red (muted)** so your PC microphone doesn't record room noise.
- Headphone icon: must be **gray with an X (off)**.

---

## Part 2: Your Daily Recording Routine

Repeat these steps whenever you want to save a day's worth of clips from your SD card.

### 1. Start Timeline Playback in Imou

1. Open the Imou PC Client.
2. Click **Playback** (top-left) and select your camera (e.g., Kitchen).
3. Switch from **Cloud Record** to **Local Record** (SD card).
4. Click **Timeline Playback** in the top-right corner.
5. Select the date you want to save and click the first orange bar on the timeline.
6. Verify two settings on the bottom Imou toolbar:
   - Playback speed is set to **1X**.
   - The speaker icon in Imou is unmuted (and your Windows system volume is turned up).

### 2. Record in OBS Studio

1. Open OBS Studio (keep the Imou window open behind it — do not minimize Imou, or the OBS preview will turn black/freeze).
2. Confirm you see the live Imou playback in the OBS preview and that the green volume meter under **Desktop Audio** moves when the camera plays sound.
3. Click **Start Recording** in the bottom-right Controls panel.
4. Let Imou play through the day's timeline. OBS will keep recording smoothly across every clip jump. (You can put another window like a browser in front of Imou while it runs — just don't minimize Imou, and keep your PC from going to sleep.)
5. Once Imou finishes the last clip of the day (or whenever you want to stop early), click **Stop Recording** in OBS.

---

## Part 3: Viewing & Troubleshooting Your Videos

### Where to Find Your Recordings

In OBS Studio, click **File** (top-left) > **Show Recordings**.

By default, files are saved in your Windows Videos folder (`C:\Users\<YourUsername>\Videos`), named with the date and start time.

### Fixing the "Server execution failed" Error

If double-clicking your saved .mp4 file shows a **Server execution failed** popup, the video file is not corrupted — legacy Windows Media Player is just stuck in the background.

1. Press **Ctrl + Shift + Esc** to open Task Manager, find **Windows Media Player** (`wmplayer.exe`), right-click it, and click **End task**.
2. To prevent it from happening again, right-click any .mp4 file > **Open with** > **Choose another app** > select the modern **Media Player** app (or VLC) > click **Always**.

---

## Part 4: Extra Tips

- **Back up your OBS setup:** Go to **Scene Collection > Export** and **Profile > Export** in OBS's top menu if you ever want a backup of your configuration.
- **Sharing recordings between Windows & Linux:** If you copy your daily .mp4 files to an external USB drive to use on both Windows and Linux, format the drive as **exFAT** so both operating systems can read and write large video files natively.
