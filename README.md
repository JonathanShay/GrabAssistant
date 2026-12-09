# Grab Assistant

Capture your screen, mark it up and share it – a small app for Windows and Mac that sits in your system tray (the menu bar on a Mac), and also runs in your browser.

Press **Ctrl+Alt+S** (**Control-Option-S** on a Mac), drag around what you want to show, add arrows, boxes, text, numbered steps or a blur, then press **Ctrl+C** and paste it into Teams, Slack, Outlook or anything else. It also records an area of the screen – as an animated GIF, or as an MP4 with your narration – and lets you trim it, cut out the slow bits, draw on it, mute a stretch and talk over it. **History** keeps everything you've captured, searchable by the words in your pictures.

Your captures never leave your computer. On Windows, Grab Assistant keeps itself up to date: once a day it looks here for a newer version, and installs it in one click when you say so (you can switch that off in About). That's the only time it goes online.

**[How to use it](https://jonathanshay.github.io/GrabAssistant/guide/)** – the full guide, with pictures.

## Download

- **[Grab Assistant for Windows](https://github.com/JonathanShay/GrabAssistant/releases/latest/download/GrabAssistant.exe)** – 64-bit, everything built in, nothing else to install.
  Already have the .NET Desktop Runtime 8 or later? **[GrabAssistant-lite.exe](https://github.com/JonathanShay/GrabAssistant/releases/latest/download/GrabAssistant-lite.exe)** is the same program in a much smaller file.
- **Grab Assistant for Mac** – macOS 14 (Sonoma) or later, Apple silicon. The disk image is on the newest `mac-v…` release on the [Releases](https://github.com/JonathanShay/GrabAssistant/releases) page.
- **[Grab Assistant in your browser](https://jonathanshay.github.io/GrabAssistant/)** – no install. Chrome and Edge for now.

Every version, with its SHA-256 and what changed, is on the [Releases](https://github.com/JonathanShay/GrabAssistant/releases) page.

## Installing on Windows

1. Run `GrabAssistant.exe`. To check the download first, run `Get-FileHash .\GrabAssistant.exe` in PowerShell and compare it with the SHA-256 on the release.
2. Windows will probably show a blue "Windows protected your PC" box, because the file isn't code-signed. Click **More info**, then **Run anyway**.
3. Click **Install**. It installs just for you – no administrator rights needed – and starts in the system tray. Over an earlier version, click **Update**: your settings stay.

## Installing on a Mac

1. Open the `.dmg` and drag **Grab Assistant** onto **Applications**.
2. Open it. macOS says it can't check it, because it isn't signed by Apple: click **Done**, then go to **System Settings → Privacy & Security** and click **Open Anyway**. You only need to do this once.
3. The first time you capture, allow screen recording when macOS asks, then quit Grab Assistant from its menu-bar icon and open it again.

The [guide](https://jonathanshay.github.io/GrabAssistant/guide/) has the details, and is also at [jkshay.com](https://jkshay.com/capture-mark-up-and-share-screenshots-with-grab-assistant/).

Grab Assistant is free. If it saves you time, you can [chip in on Ko-fi](https://ko-fi.com/jonathanshay).
