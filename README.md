# openImport

A lightweight **Adobe Premiere Pro CEP Extension** for importing, auditioning, and placing Sound Effects (SFX) onto your timeline.

## Features

- **First-launch Import screen**: Shows a dedicated **Import** sign/drop zone whenever your SFX library is empty.
- **Any audio format**: Supports `.wav`, `.mp3`, `.aiff`, `.flac`, `.ogg`, `.opus`, `.m4a`, `.aac`, `.wma`, `.caf`, `.alac`, `.bwf`, and `.webm` — via individual file selection, folder import, or drag-and-drop anywhere onto the panel.
- **Two layouts (`List` and `Waves`)**:
  - **List**: Compact SFX rows showing name, folder/format/size, real waveform, and duration.
  - **Waves**: Waveform-only responsive grid showing large SFX waveforms with concise title and duration.
- **A → Z / Z → A sorting & source filtering**: Sort your SFX library ascending or descending with custom animated dark dropdowns, and filter by imported source.
- **Customizable UI Accent Color**: Pick from 7 curated presets or choose any custom color via the color picker or hex input inside **Settings** (bottom-right gear icon).
- **Smooth performance on low-end PCs**: Virtualized list rendering, diff-guarded DOM/canvas updates, batched file verification, async persistence, and RAF-coalesced color previews.
- **Waveform In / Out selection (Right-Click + Drag):**
  - Right-click and drag horizontally across any SFX waveform to select a specific `[In, Out]` audio slice (single right-click or `Escape` clears it).
  - Hover preview loops continuously over the full clip or your selected `[In, Out]` window until your pointer moves away.
  - **Double-click** applies Premiere's native non-destructive `setInPoint`/`setOutPoint` before placing on an empty audio track; **Drag & Drop** places the selected `[In, Out]` slice cleanly at your cursor and automatically restores full source handles via ExtendScript so both left and right edges stay extendable on the timeline.
- **Minimal workspace & floating Settings**: Clean SFX-only workspace with no bottom footer bar; `Import SFX Files`, `Import Folder`, `Resync All`, and `Imported Sources` live inside the floating bottom-right Settings icon button.
- **Favorites pinned to top**: Click the star icon on any SFX item (or press `F`) to pin favorites to the top of both List and Waves layouts.
- **Automatic duplicate SFX protection**: Duplicate SFX (identical audio content via SHA-1 hash or duplicate copy filenames like `Whoosh (1).wav`) are automatically collapsed so only one copy is shown, with a brief toast message showing how many SFX were imported and how many duplicates were skipped.
- **Two timeline workflows**:
  - **Drag & Drop**: Drag any SFX row or waveform tile directly from `openImport` onto your Premiere Pro Timeline or Project panel (`com.adobe.cep.dnd.file.0`).
  - **Double-Click**: Double-click an SFX (or press `Enter`) to import it into the `openImport SFX` project bin and place it at the playhead onto the **first unlocked empty (non-overlapping) audio track** without rippling downstream clips. If all audio tracks overlap at the playhead, a new audio track is added automatically.
  - Double-clicking an empty area in the panel opens the Import Files dialog.
- **Watched folders & extensible architecture**: Folders added to `openImport` automatically watch for added, changed, or removed audio files.

---

## Installation

### Option A: Install `dist/openImport.zxp` via any CEP / ZXP Installer
1. Build the `.zxp` package (or use the generated `dist\openImport.zxp`):
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\build-zxp.ps1
   ```
2. Drag `dist\openImport.zxp` into **ZXPInstaller**, **Anastasiy's Extension Manager**, or install via **ExManCmd / UPIA**.
3. If using the self-signed certificate for local distribution, enable `PlayerDebugMode` on Windows:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\enable-debug-mode.ps1
   ```
   *(On macOS: `defaults write com.adobe.CSXS.11 PlayerDebugMode 1` and repeat for `.12` / `.13` as needed.)*
4. Restart Premiere Pro and open **Window → Extensions → openImport**.

### Option B: Direct Local Install (Windows Development)
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-local.ps1
```
This copies `extension\` to `%APPDATA%\Adobe\CEP\extensions\com.openimport.sfx` and enables `PlayerDebugMode`.

---

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+I` / `Cmd+I` | Import SFX files |
| `Ctrl+F` / `Cmd+F` | Focus search box |
| `↑` / `↓` / `←` / `→` | Move between SFX items or wave tiles |
| `Enter` | Place selected SFX at playhead on empty audio track |
| `Delete` / `Backspace` | Remove selected SFX from list (keeps file on disk) |

---

## Customizing & Adding Future PC Folder / Repository Detection

The extension is organized into decoupled modules inside `extension/js/`:

- `extension/js/config.js` — All defaults: `supportedExtensions`, `premiere.binName`, `premiere.preferTargetedTrack`, `premiere.createTrackIfOccupied`, `ui`, and `sources.repositoryDetector`.
- `extension/js/providers/base-provider.js` — `ProviderRegistry` interface (`init`, `syncAll`, `syncSource`, `dispose`).
- `extension/js/providers/folder-watcher-provider.js` — Recursive folder scanner, Node `fs.watch` live watcher, and `RepositoryDetector` hooks (`discoverCandidateDirectories()`, `runRepositoryDetection()`).
- `extension/js/core/library-store.js` — Persistent store with `reconcileSource(sourceInfo, scannedAssets)` to diff added/updated/deleted assets cleanly while preserving cached waveforms.
- `extension/jsx/host.jsx` — Premiere Pro ExtendScript timeline & bin operations.

### Quick Example: Enabling PC Repository / Folder Auto-Detection
1. Open `extension/js/config.js` and configure `sources.repositoryDetector`:
   ```js
   repositoryDetector: {
     enabled: true,
     searchRoots: ["D:/SoundLibraries", "C:/Users/YourName/Documents/SFX"],
     markerFiles: [".git", "openimport.json", "sfx-pack.json"],
     maxScanDepth: 3
   }
   ```
2. To add custom detection rules (for example, scanning Windows drives, parsing a custom JSON manifest, or fetching repo updates via `git`), customize `discoverCandidateDirectories()` or register a new provider via `registry.register(customProvider)` in `extension/js/main.js` and pass scanned entries into `store.reconcileSource(sourceDescriptor, assets)`.
