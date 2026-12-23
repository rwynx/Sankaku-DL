# Sankaku Media Downloader (Chromium Extension)

A lightweight Manifest V3 Chromium extension for capturing and downloading **MP4 / WEBM videos** and **high-resolution images** from `sankakucomplex.com` (as well as `chan.sankakucomplex.com` and `sankaku.app`).

## Features

- Passively detects signed `v.sankakucomplex.com` / `s.sankakucomplex.com` media URLs (including token and expiry metadata) as they load.
- Displays filename preview, format (`MP4`, `WEBM`, `PNG`, `JPG`, `GIF`), variant (`Original` / `Sample` / `Preview`), resolution, video duration, and exact file size.
<p align="center">
  <img src="assets/page_bottom.png" alt="Unreal-RPC Icon"  />
</p>

- Video/Image filtering, thumbnail preview hiding, bulk download, live progress bar, and a manual direct-URL inspector.
- Configurable subfolder inside your browser's `Downloads` folder (default: `Sankaku DL`) and filename templates (`{postId}_{hash8}`, `{postId}_{res}_{hash8}`, `{artist}_{postId}_{hash8}`, `{hash}`, `{postId}`).
<p align="center" style="display: flex; justify-content: center; align-items: center; gap: 20px;">
  <img src="assets/settings.png" width="155" alt="settings-page">
  <img src="assets/page_up.png" width="285" alt="upperside-popup">
</p>

- Scoped strictly to SankakuComplex domains plus `downloads`, read-only `webRequest`, and `storage`.

## Installation (Chromium~)

1. Download the extension from **[Releases](https://github.com/rwynx/Sankaku-DL/releases)**.
   - Extract the zip to a folder (sankaku-dl-v1-chromium).
2. Open your browser's Extensions page:
   - `[browserName]://extensions`
3. Enable **Developer mode**
4. Click **Load unpacked**
5. Choose the folder you just extracted.
6. *(Recommended)* Pin **Sankaku Media Downloader** on top.

## Usage

1. Open a post on `sankakucomplex.com` (play or load the video/image).
2. Click **Download** on the bottom-right quick bar, or click the **Sankaku DL** toolbar icon to inspect resolution, duration, file size, and download individual or multiple files.


## Note on Subfolder Downloads

By default, files save to `Downloads/Sankaku DL/`. If another installed browser extension (such as an external download manager or filename renamer) registers a global `downloads.onDeterminingFilename` listener, Chromium may let that extension override the subfolder path. Reloading this extension (or disabling the conflicting download manager extension) restores subfolder routing.
