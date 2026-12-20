# EdgeTX Radio Manager _(edgetx-radio-manager)_

![EdgeTX Radio Manager: firmware, SD card, models and backups in one place](docs/banner.png)

Keep your EdgeTX radio up to date without copying files by hand. Plug in the radio, and the app shows what is new: firmware, SD card content, sounds (voice announcements) and your Lua scripts and widgets from GitHub. It backs up the SD card before every change and never silently overwrites files you changed yourself.

Desktop app for macOS, Windows and Linux, in English and German (English by default, German under Settings, Language). For advanced use, a [browser interface](docs/browser-interface.md) and a [command line tool](docs/command-line.md) are available when running from source.

![The radio page: firmware, SD card and backup status of a connected RadioMaster TX15](docs/screenshots/radio.png)

## 📚 Table of Contents

- [What it does](#-what-it-does)
- [Install](#-install)
- [Usage](#-usage)
- [Where packages come from](#-where-packages-come-from)
- [Your data](#-your-data)
- [More documentation](#-more-documentation)
- [License](#-license)

## 🎯 What it does

- **Detects your radio** as soon as it is connected in "USB Storage" mode: radio type, language, firmware and what is installed on the SD card.
- **Downloads updates** from GitHub: EdgeTX firmware, the EdgeTX SD card content, sounds, the ExpressLRS Lua script and any Lua project you add.
- **Updates the SD card** in one guided flow: shows exactly which files are added, replaced or deleted, backs up the card, then writes the changes.
- **Flashes firmware**, with step by step instructions for entering the bootloader.
- **Keeps backups** of the whole SD card, the last 10 per radio by default, and any backup you mark to keep, and restores them when needed.
- **Manages models**: every model from the backups with its earlier versions, copied one by one back onto the radio or onto another radio, deleted from the card, exported, imported or compared.
- **Keeps track of your radios**: every radio it has seen, with its name, pilot and what was on it, and forgets the ones you no longer use.

Every radio that EdgeTX supports works: radio types and SD card content come straight from the EdgeTX release.

## 📥 Install

Download the app from the [Releases](https://github.com/Mariator-pro/edgetx-radio-manager/releases) page:

- **macOS**: `edgetx-radio-manager-macos-arm64-v<version>.zip` for Apple Silicon (M1 and newer) or `edgetx-radio-manager-macos-x64-v<version>.zip` for Intel Macs. Unzip it, open the `.dmg` inside and drag the app into Applications.
- **Windows**: `edgetx-radio-manager-win64-v<version>.zip`. Unzip it and run the installer inside.
- **Windows, portable**: `edgetx-radio-manager-win64-portable-v<version>.zip`, no installation. Unzip it into a folder of its own (the files are at the top of the zip) and start `EdgeTX Radio Manager.exe`. Downloads, backups and settings go to the same folder as with the installed app.
- **Linux** (x64): `edgetx-radio-manager-linux-v<version>.zip`. Unzip it and start the `.AppImage` inside, for example with a double click or `./edgetx-radio-manager-linux-v<version>.AppImage`. If it does not start, the system may lack FUSE 2: on Ubuntu 24.04 and newer install it with `sudo apt install libfuse2t64`, on older Ubuntu and Debian with `sudo apt install libfuse2`.

The app is not signed with an Apple or Microsoft certificate, so the system warns on first start:

- **macOS**: the first start shows "Apple could not verify ... is free of malware". Click "Done" (not "Move to Trash"), open System Settings, Privacy & Security, scroll down and click "Open Anyway" next to the blocked app, confirm with your password or Touch ID, then start the app again and choose "Open". Later starts need nothing.
- **Windows**: if a SmartScreen window appears, click "More info" and then "Run anyway".
- **Linux**: no warning. If the file manager does not start the AppImage, mark it as executable (`chmod +x`).

### Updating the app

On start the app looks for a newer release and shows it at the top left:

- **Windows (installed) and Linux**: "Update" downloads the new version, installs it in place and starts it again. Your data and settings stay.
- **Windows (portable)**: "Download" opens the release page; unzip the new version and delete the old folder.
- **macOS**: "Download" opens the release page. Install the new version like the first one, including "Open Anyway" in System Settings (macOS asks again for every new version); the app replaces the old one in Applications. macOS accepts an in-place update only for apps signed with an Apple certificate, which this one is not.

### Only for radios that flash over DFU

Radios with a UF2 bootloader (for example RadioMaster TX15 and TX16S Mk III) get their firmware through a USB drive in the bootloader and need nothing extra. Others such as the TX16S flash over USB DFU and need [`dfu-util`](https://dfu-util.sourceforge.net/), which is not bundled. The app tells you when your radio needs it and blocks flashing until it is installed:

- macOS: `brew install dfu-util`
- Windows: download `dfu-util` and put it in the `PATH`, and install the WinUSB driver for the radio in DFU mode with [Zadig](https://zadig.akeo.ie/)
- Linux: install it with the package manager, e.g. `sudo apt install dfu-util`, and allow access to the radio in DFU mode without root with a udev rule:

  ```sh
  echo 'SUBSYSTEMS=="usb", ATTRS{idVendor}=="0483", ATTRS{idProduct}=="df11", MODE="0664", TAG+="uaccess"' | sudo tee /etc/udev/rules.d/45-edgetx-dfu.rules
  sudo udevadm control --reload-rules
  ```

## ✨ Usage

### 1. Connect the radio

Switch the radio on, plug in the USB cable and choose "USB Storage" on the radio. The app opens the radio's page. It shows three cards in the order they are due: firmware, SD card and backup.

The first time, the app reads the SD card: for every package it finds the version on the card, also when another tool put it there, and marks it "+ custom" when files of that version are missing or changed. Click "+ custom" to see which. "Edit" next to the radio's name gives it a name and a pilot, which helps with two radios of the same type; the app stores both on the SD card. Until reading is done (about a minute per sound language over USB), the SD update and restoring a backup wait; backups and flashing work meanwhile.

Below them are the sources on this radio. Each time you connect it, they show what its SD card holds: the packages on it are switched on, with the sound languages and voices on the card. An empty SD card starts with the sounds of the radio's voice language. Switch on more sources, add languages or pick another voice, and the next SD update puts them on the card; switching a source off removes it. Choices not yet written to the card are gone when you connect the radio again. For your own projects you also pick where they come from, and you can keep an older version (see [Where packages come from](#-where-packages-come-from)).

### 2. Check for updates

"Check for updates" at the bottom left looks for new releases of all sources and downloads them. While the app is open it also does this on its own once the last check is an hour old, right at the start too. Downloaded versions stay on your computer, so updating works offline later.

### 3. Update the SD card

"Prepare update" shows the plan before anything is written: how many files are new, replaced or deleted, and every file per package. Click one of the counts to see only those files.

![The update plan with counts of new, replaced and deleted files and one conflict](docs/screenshots/update.png)

Files that you changed on the SD card, or that did not come from a package, show up as **conflicts**. You decide per file whether to keep it or overwrite it; "Show differences" compares the file on the SD card with the new one, line by line. If you don't choose, it stays as it is. An older released version of a package file is no conflict, it is replaced like any update. Models, settings and files you copied yourself are never touched.

"Back up and update" first copies the whole SD card into a backup, then writes exactly the changes the plan showed. If the SD card changed in the meantime, the app writes nothing and asks you to open the plan again. The same goes for restoring a backup and for copying or deleting models.

### 4. Flash firmware

"Flash firmware" on the firmware card opens the flash page. Pick the EdgeTX version (the newest downloaded one is preselected), click "Start flashing" and follow the steps to put the radio into its bootloader. The app waits up to five minutes for the radio, shows the time left with "Cancel" next to it, and ticks off the steps once the radio shows up. On radios that flash over the bootloader drive, the progress counts up in percent, and when it is done the flash page stays open until you unplug the USB cable; the radio restarts then. Afterwards, run an SD card update so the card matches the new firmware.

The list also shows the older EdgeTX versions from 2.12 on that have a file for your radio, also those not downloaded yet. To find them the app reads only the end of each firmware zip on GitHub, a few KB, and remembers the result. A version that is not downloaded yet is downloaded when you click "Start flashing", and then stays like any other download. "Check for updates" itself only downloads the newest firmware.

Two more options:

- **Show release candidates** (below the version list): also lists the test versions EdgeTX publishes before a release (e.g. `v2.12.0-rc4`), from 2.12 on. Like the older versions they are downloaded when you flash one. The newest finished release stays preselected, and the SD content stays at the newest release.
- **Own file** (at the top, instead of "EdgeTX version"): "Choose file" flashes a `.uf2` or `.bin` file of your own, e.g. a firmware you built yourself. The app reads the radio type and version that EdgeTX builds into every firmware and refuses a file for another radio or of the wrong kind. A file without this identification can only be flashed after choosing "Flash anyway".

![The flash page with the bootloader steps for a RadioMaster TX15](docs/screenshots/flash.png)

### 5. Add your own Lua scripts and widgets

On the "Sources" page, paste a project's GitHub address or enter `owner/name` and click "Check". The app looks for the folder with `SCRIPTS/` or `WIDGETS/` in its newest release and asks you to confirm how many files it found. Added sources can be removed again; EdgeTX firmware, SD content and sounds are built in. Below each source's name, its repo links to GitHub, and its newest version to that version's release notes.

![The sources page with the built-in EdgeTX sources and several Lua projects](docs/screenshots/sources.png)

### 6. Restore or keep backups

The "Backups" page shows the backups of one radio at a time. Choose it under "Radio" at the top: the radio chosen in the sidebar comes first, and without a connected radio the one connected last. Each SD card has its own entry, so two radios of the same type keep their backups apart; backups made before the app marked SD cards are under "Origin unknown". "Restore" always writes to the radio chosen in the sidebar. Below each backup it shows the EdgeTX version on the SD card at the time and why the backup was made: by hand, before restoring another backup, or before an SD update together with the packages that update changed. "Note" adds your own short text. Switch on "Keep" for a backup that should never be deleted, for example before a big EdgeTX update. "Open folder" shows the backups on your computer.

"Restore" brings the SD card back to exactly the state of that backup: changed and missing files come back, files added since then are deleted. It works only while a radio of the same type is connected. A backup from another SD card, for example of your second radio of that type or from before you replaced the card, goes back only after "Restore anyway"; the SD card always keeps its own name. Before anything is written, the app shows the plan with every file, and points out when the backup was made with a different EdgeTX version than the one on the radio. "Back up the SD card first" is on by default, so a restore can be undone as well.

![The backups page with the backups of a RadioMaster TX15, chosen at the top](docs/screenshots/backups.png)

The "Packages" page lists every downloaded version, each linked to its release notes on GitHub. Nothing there is deleted automatically, and versions installed on a radio cannot be deleted.

### 7. Copy, restore and compare models

The "Models" page lists the models in the backups of a radio, chosen under "Radio" at the top like on the "Backups" page. Each model shows its picture, labels, EdgeTX version and whether the radio chosen in the sidebar has it: "on the SD card", "on the SD card, changed" or "not on the SD card". Open a model to see its earlier versions (each different state in the backups is one version) and pick the one you want. "Compare" shows which entries differ between two versions, or between a version and the model on the SD card, grouped like the radio's model menus and named like on the radio (CH2, SF18, sensor names), each marked as new, removed or changed. Models that are on the SD card but in no backup yet show up as "only on the SD card".

![The models page with the models of a RadioMaster TX15, one of them opened to its versions](docs/screenshots/models.png)

Tick one or more models, then:

- **Copy to** puts them onto the connected radio. Only these models change; all other models and the radio settings stay as they are. A model with the same name on the SD card is replaced (you can switch to "Add as new model" instead), any other model is added under the next free number. The model picture and its checklist come along. The plan shows what does not come along (Lua scripts, voice files and widgets the model uses but the SD card lacks, with the package to switch on), and what does not fit when the model comes from another radio type: switches, pots or sliders the radio does not have, or another internal module. Such models are copied unchanged only after choosing "Copy anyway"; adjust them on the radio.
- **Delete from SD card** moves them to `MODELS/DELETED/` on the SD card, like the radio does, so you can get them back.
- **Export** saves each model as `<model name>.yml`.

"Import file" reads a single model (`.yml`) or the models of an `.etx` file, which can then be copied like the others. Before copying or deleting, "Back up the SD card first" is on by default. The radio uses the new models and labels once you unplug the USB cable.

To bring models onto a new SD card, put the card into the radio once (or create the folders `RADIO` and `MODELS` on it), so the app recognizes it.

### 8. Manage your radios

The "My radios" page shows every radio whose SD card the app has read, the connected ones first: its name and pilot, the start of its ID, the EdgeTX version and packages when it was last connected, when that was, and how many backups it has. "Edit" on a connected radio sets its name and pilot.

A package version that is on a radio can't be deleted on the "Packages" page; its tag says on how many radios it is (point at it to see which). "Forget" takes a radio you no longer use out of the app, so its package versions can be deleted. It works only while that radio isn't connected. Its backups stay unless you tick "Also delete its backups"; connect the radio again and it is back with everything.

### 9. Settings

The Settings page (on macOS also "Settings…" in the app menu, ⌘,) shows the [data folder](#-your-data) with "Open folder", the language of the app, and under "About" the version, a link to the app's MIT license and its source code, and "Show licenses" with the licenses of all open source packages inside the app.

At the bottom of the sidebar you switch between light, dark and "System", which follows your computer. The button next to the title (or ⌘B, Ctrl+B on Windows and Linux) folds the sidebar into a narrow bar of icons; the app remembers both.

## 📦 Where packages come from

For every radio the app stores which sources go on the SD card and where they come from:

- **Release**: the newest downloaded GitHub release
- **Main**: the newest commit of the main branch (own projects only), downloaded when needed
- **Local**: a local git checkout of your own project, found in the folder you choose under **Local checkouts** on the sources page (each project in a folder named like its repo)

For a project with the origin Release, the arrow next to its version on the radio page opens a menu of its versions. Choose an older one to keep it on this radio: the next SD update installs it (downloading it first if needed), and newer versions no longer count as an update there until you choose "Newest version" again. The menu lists the versions the app knows; "Show all versions" adds the newest 30 from GitHub.

What is installed is recorded in `.radio-manager/installed.json` on the SD card, written when the app first reads the card and after every update. With it the app tells which files came from a package and which were changed since; it checks them by size and file time each time the radio is connected and only reads files that changed. `.radio-manager/radio.json` holds an id for the SD card.

### Local checkouts

"Local" puts the files of a project from your computer on the SD card, to try out changes before a version is out. For the app to find a project and read its files:

- Choose the folder that holds the projects (e.g. `C:\Users\<name>\Projects`), not the folder of one project.
- Each project sits in a folder named exactly like its repo, e.g. `edgetx-lipo-nanny` (not `lipo-nanny` or `edgetx-lipo-nanny-main`).
- Each project is cloned with git, e.g. `git clone https://github.com/Mariator-pro/edgetx-lipo-nanny.git`. A folder unpacked from "Download ZIP" on GitHub has no `.git` folder, so the app doesn't find it.
- Git is installed and in the `PATH`, because the app runs `git` to read the files and the state of the checkout. The git inside GitHub Desktop is not enough, other apps can't find it.
- Only files that git tracks go on the SD card, with their changes in the folder whether committed or not. A new file goes on the card once you add it with `git add`.

## 💾 Your data

Settings, downloads and backups live where apps keep their data on each system ("Open folder" on the Settings page shows it):

- macOS: `~/Library/Application Support/EdgeTX Radio Manager/`
- Windows: `%LOCALAPPDATA%\EdgeTX Radio Manager\` (e.g. `C:\Users\<name>\AppData\Local\EdgeTX Radio Manager`), not Roaming, because downloads and backups are large
- Linux: `~/.local/share/edgetx-radio-manager/` (or `$XDG_DATA_HOME`)

```
EdgeTX Radio Manager/
├── settings.json          sources, radios, backup settings, language, appearance
├── Packages/<source>/     downloaded versions, _main/ for the main branch
├── Known/<source>/        checksums of downloaded versions, to recognize them on a card
└── Backups/<board>/       one folder per backup, named by date and time
```

On macOS the desktop app keeps the cache of its built-in browser in the same folder, on Windows next to it in `%APPDATA%\EdgeTX Radio Manager\`, on Linux in `~/.config/EdgeTX Radio Manager/`.

## 📖 More documentation

You do not need any of this to use the app. It is for those who want to go further:

- [Browser interface](docs/browser-interface.md): the same pages as the desktop app, in your web browser
- [Command line](docs/command-line.md): most functions of the app as commands, e.g. for scripts
- [Development](docs/development.md): running from source, building the app, making a release and how it works inside

## 📄 License

Released under the [MIT License](LICENSE). The app bundles open source packages under their own licenses, listed under Settings, About, "Show licenses" and in `THIRD_PARTY_LICENSES.txt` in the app's resources folder. Electron's own license files (`LICENSE.electron.txt`, `LICENSES.chromium.html`) are in the same folder on macOS and in the app folder on Windows and Linux.
