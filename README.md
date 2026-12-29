# ClipKeep

A screen recorder and screenshot tool that keeps your captures on your computer. There is no ClipKeep account, and the app is started with every internet address blocked. It can look for updates on GitHub and upload to your own Google Drive, but only if you let it.

Built on [OpenScreen](https://github.com/siddharthvaddem/openscreen) v1.5.0 by Siddharth Vaddem (MIT). See `LICENSE`.

## Installing it

Download the file for your computer from [Releases](https://github.com/itsaShane/clipkeep/releases/latest) and unzip it.

The builds are not signed with a paid Microsoft or Apple certificate, so both systems warn you the first time.

- **Windows:** run the setup file. If SmartScreen appears, choose More info, then Run anyway. It installs for you only and needs no administrator password.
- **Mac:** move ClipKeep to Applications and open it. When macOS refuses, go to System Settings, Privacy & Security, and choose Open Anyway. Then allow Screen Recording when asked, and reopen the app. Use the AppleSilicon file for M-series Macs and the Intel file for older ones. macOS 13 or later is needed.

## Updates

ClipKeep stays offline until you decide otherwise in Library, Settings, Updates. "Check now" asks GitHub once. You can also let it look once a day, and either tell you about a new version or download it as well. Installing always takes a click: on Windows ClipKeep closes, updates and opens again; on a Mac it shows you the downloaded file.

Those requests go to GitHub only, over HTTPS, and carry nothing but the name ClipKeep. GitHub sees your internet address, as with any website. A download is used only when it matches the checksum GitHub lists for the release, and on Windows it is compared once more right before it is installed. That protects against a damaged or swapped file, but not against someone who can publish releases here, so the account that does should use two-factor sign-in.

A release needs the tag `v<version>` and files named `ClipKeep-Windows-Setup-<version>.zip`, `ClipKeep-Mac-AppleSilicon-<version>.zip` and `ClipKeep-Mac-Intel-<version>.zip`, or the app won't find them.

## Google Drive

Uploading is off until you connect your own Google account in Library, Settings, Google Drive. Google's sign-in opens in your browser. After that, "Upload to Drive" appears in the popup, the library, the screenshot editor and after an export. Under "After a capture" you can also have new screenshots or recordings uploaded by themselves. A recording with a webcam waits for you, because the webcam is a video of its own until you export them together.

- Everything stays saved on your computer as well. Uploads go to a folder named ClipKeep in your Drive, and only you can open them until you share them there.
- ClipKeep asks for the `drive.file` permission, which lets it see only the files it made itself.
- Files go straight from your computer to Google. An upload that was cut off goes on where it stopped, also after a restart.
- The sign-in, your email address and the list of uploads are kept in one encrypted file on your computer. Disconnect deletes it and ends the access at Google. Files that are in your Drive stay there.
- Editing a screenshot after it was uploaded doesn't change the one in Drive. Delete that one there if it shows something it shouldn't.

A build needs the file that Google gives for a "Desktop app" client, with the Google Drive API turned on. Say where it is in `CLIPKEEP_GOOGLE_CLIENT`, and keep it out of the code. Without it, the app is built without Google Drive.

## What it does

| | Windows | Mac |
|---|---|---|
| Screenshot an area | Ctrl + Alt + 5 | Cmd + Option + 5 |
| Screenshot the whole screen | Ctrl + Alt + 6 | Cmd + Option + 6 |
| Record an area, press again to stop | Ctrl + Alt + 7 | Cmd + Option + 7 |
| Record the whole screen, press again to stop | Ctrl + Alt + 8 | Cmd + Option + 8 |

**The recorder bar** has the same captures and more. Its record button asks what to record when nothing is chosen yet, and starts once you have picked it. The button with the monitor changes the choice. The X hides the bar. The hotkeys keep working, and ClipKeep's icon next to the clock brings the bar back. Windows 11 can keep that icon behind the small arrow there, until you drag it out. While something is being recorded there is no X, because the stop button is on the bar. To quit ClipKeep, right-click its icon next to the clock and choose Quit, or use the Quit button in Settings. The language is in Settings too, and applies to every window and menu. The browser extension and the problem log stay in English.

Each capture is saved straight away and copied, ready to paste. A small popup offers the editor. Hotkeys, the save folder and what happens after a capture are in Library, Settings. On Windows, the Print Screen key can take a ClipKeep screenshot too: choose it there under Hotkeys.

**Screenshots** open in an annotator: arrows, lines, boxes, circles, pen, highlighter, text, numbered steps, spotlight, crop, blur and solid cover. The + button takes another screenshot and puts it directly below, in the same picture. Save replaces the original, and the copy on your clipboard, so nothing you hid is left behind.

**Recordings** open in a timeline editor: zooms, trims, speed, text, arrows, boxes, numbered steps, highlights, spotlight, and blur boxes that can follow moving content. Exports to MP4 or GIF. A zoom moves in and out inside its piece on the timeline; drag the green square to aim it and its corners to set how far it zooms. A new blur covers the whole video until you shorten it. Zooms are only suggested when you click the wand on the timeline.

**The webcam** is recorded as a video of its own, and its picture sits above the recorder bar. Untick "Show this while recording" to hide it then; it is recorded all the same. With more than one webcam, point at the name above the bar to pick another; the app uses that one whenever it is plugged in. "Show webcam" under Layout in the editor leaves it out of the video. The camera goes off a few seconds after the bar is hidden, unless it is recording. When a recording is deleted outside the app, its webcam video follows it to the recycle bin.

**Old captures** can be removed by themselves, if you choose a number of days in Library, Settings, "Remove old captures". Recordings and screenshots have their own choice, both are off at first, and ClipKeep asks before the first ones go. They go to the bin, or are deleted for good if you choose that. Captures that you pin in the library, rename, or use in a project stay, and so does every other file in the folder, such as an exported video.

**The browser extension** in `extension/` starts recordings and screenshots in the installed app from the browser's toolbar, and blurs parts of a web page before you record it. It comes with the app: Library, Settings, Browser extension has the setup steps, once per browser. The app keeps the extension's files in its own data folder and replaces them when it updates; the browser reads them again when it restarts, or straight away with "Finish updating this extension" in its popup. For emails it also covers drop-down lists, hints in empty boxes, tooltips and the tab's title. It can still miss one, such as an email inside a picture, so look the page over before you record. Raise `version` in `extension/manifest.json` with every change, and never change `key`: it gives the extension its ID, so a different one would install as a second extension without the saved blurs.

## If something goes wrong

Library, Settings, "If something goes wrong" opens the problem log or saves a copy to send. The tray menu opens it too. It records errors, crashes, failed requests, every step of a capture, how long windows, saves and exports take, and how much memory each part of the app uses. It is never sent anywhere. The home folder is shortened to `~` and pictures are left out, but file names can appear.

On Windows it is `%APPDATA%\ClipKeep\logs\clipkeep.log`. Two files of 5 MB at most are kept. A serious crash also leaves a crash file (`.dmp`) in the `Crashpad` folder next to it; the newest five are kept. Those hold a piece of the app's memory, so the saved copy doesn't include them.

Positions in a logged error can be looked up with the source map files that `npx vite build` puts in `dist/assets` and `dist-electron`. They are not shipped with the app.

A recording that a crash or a full disk cut short is saved to the library the next time ClipKeep starts. Quitting during a recording saves it first.

## Where things are

- `electron/clipkeep/` is the capture flow: hotkeys, area picker, library, settings.
- `electron/clipkeep/guard.ts` decides what each window may ask for and which files it may load, and `access.ts` keeps the list of files the person chose.
- `electron/clipkeep/release.ts` (updates) and `electron/clipkeep/google.ts` (Google Drive) are the only code that goes online. `drive.ts` decides what is uploaded and when.
- `src/clipkeep/` has the windows for it, with the screenshot annotator in `annotate/`.
- `src/lib/blurLayer.ts` draws video blur for both the preview and the export.
- `extension/` is the browser extension. Its capture buttons reach the app through `native-host/`, which the browser starts, and `electron/clipkeep/browser.ts`, which answers. The extension's ID follows from `key` in its manifest, and the app lets in only that ID.
- The rest is OpenScreen's recorder and video editor.

The raw recording files that the editor works from are in the app's own data folder, under `recordings`.

## Working on it

```sh
npm ci
npm run dev          # run it
npm test             # unit tests
npx vite build && npx playwright test   # end-to-end, needs a display
# The tests of Google Drive need a build with a made-up key, and are skipped without it:
CLIPKEEP_GOOGLE_CLIENT=tests/fixtures/fake-key.json npx vite build && npx playwright test drive
```

`npm run build:win` on Windows and `npm run build:mac` on a Mac make the installers, and compile the native capture helpers first. `npx vite build && node scripts/package-windows-cross.cjs` makes the Windows installer on Linux or a Mac. The helpers in `electron/native/bin/` came from OpenScreen's own v1.5.0 release. `scripts/fetch-koffi.mjs` adds [Koffi](https://koffi.dev) (MIT) to them, which `electron/clipkeep/windowsApi.ts` uses to take a quick picture of the screen on Windows and to keep the Print Screen key.
