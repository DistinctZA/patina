<div align="center">

<img src="docs/logo.svg" width="112" alt="Patina logo" />

# Patina

**A free, open-source dual-pane file manager for Mac.**<br />
A fast, keyboard-friendly Finder alternative, built with Rust.

<p>
  <a href="https://github.com/DistinctZA/patina/releases/latest"><img alt="Latest version" src="https://img.shields.io/badge/version-0.11.0-36373c?style=flat-square" /></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-3fb950?style=flat-square" /></a>
  <img alt="macOS 13 or later" src="https://img.shields.io/badge/macOS-13+-000000?style=flat-square&logo=apple&logoColor=white" />
  <img alt="Built with Rust" src="https://img.shields.io/badge/built_with-Rust-b7410e?style=flat-square&logo=rust&logoColor=white" />
</p>

<p>
  <a href="#install-with-homebrew"><b>Install with Homebrew</b></a> ·
  <a href="#features">Features</a> ·
  <a href="#build-from-source">Build from source</a>
</p>

<img src="docs/screenshot-panes.png" width="900" alt="Patina, a dual-pane file manager for macOS, showing two folders side by side with a preview panel on the right" />

</div>

Two folders side by side, with quick previews and familiar Mac file management. Free, open source, and private: no account, ads, or tracking.

## Install with Homebrew

Patina runs on **macOS 13 Ventura or later**. Homebrew installs the build tools and compiles Patina on your Mac. [Get Homebrew](https://brew.sh/)

```bash
brew install distinctza/tap/patina
patina
```

To update, run `brew update` followed by `brew upgrade distinctza/tap/patina`.

## Features

- **Two panes** with drag and drop, cut, copy and paste, including Finder support. Patina restores both folders, their views and sort orders, and the active pane on launch.
- **Four views:** Icons, List, Columns and Gallery, with resizable panels.
- **Drag to select** in any view. Start in empty space or beside a filename, then drag across items. Hold ⌘ or ⇧ to add to the selection, or press Escape to cancel. Drag an icon or filename to move files.
- **Quick previews** for images, video, audio, text and code, plus native Quick Look for files and documents. Image info includes dimensions and aspect ratio.
- **Desktop pictures** — right-click a single image or its preview and choose **Set Desktop Picture** to change the wallpaper on the display showing Patina.
- **Batch rename** with a live preview of your changes.
- **File transfers** with progress, cancellation and automatic names for top-level conflicts. Drag a selection from different drives to see how many files will move or copy. If two names inside a folder collide on another drive, Patina stops and keeps the originals.
- **Keyboard menus** open with Shift+F10. Use the arrow keys to navigate, Return to choose and Escape to close.
- **A useful sidebar** for drives, favourites, recent folders and Finder tags.

<div align="center">
<img src="docs/screenshot-icons.png" width="900" alt="Patina showing a project folder in List view and the Mac's apps in Icons view, previewing Calculator" />
<br />
<sub>List view on the left, Icons view on the right, and the preview panel.</sub>
</div>

## Build from source

Install Apple's Command Line Tools with `xcode-select --install` if needed. You'll also need stable Rust and Node.js 22.12 or newer. [Get Rust](https://rustup.rs/) · [Get Node.js](https://nodejs.org/en/download)

```bash
git clone https://github.com/DistinctZA/patina.git
cd patina
npm ci
npm run build:app
open src-tauri/target/release/bundle/macos/Patina.app
```

You can drag the resulting `Patina.app` to Applications. For development with live reload, run `npm run tauri dev`.

## License

[MIT](LICENSE). File-type icons by [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme), also MIT. [Report a bug or suggest a feature](https://github.com/DistinctZA/patina/issues).
