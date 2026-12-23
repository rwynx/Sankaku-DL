(function () {
  'use strict';

  const U = globalThis.SankakuMediaUtils;
  if (!U) return;

  const MAX_DISMISSED_ENTRIES = 400;

  const observedVideos = new WeakSet();
  const observedImages = new WeakSet();
  const probedKeys = new Set();

  let currentUrl = location.href;
  let currentPostId = U.extractPostId(currentUrl);
  let settings = Object.assign({}, U.DEFAULT_SETTINGS);
  let tabItems = [];
  let downloadStates = {};
  let dismissedUrls = new Set();
  let dismissedMediaKeys = new Set();
  let autoHideTimers = new Map();
  let expandedList = false;

  let hudHost = null;
  let hudShadow = null;
  let hudContainer = null;

  function normalizePageKey(rawUrl) {
    try {
      const u = new URL(rawUrl || location.href);
      const path = u.pathname.replace(/\/+$/, '') || '/';
      const show = u.searchParams.get('show') || u.searchParams.get('post') || '';
      return show ? `${u.origin}${path}?show=${show}` : `${u.origin}${path}`;
    } catch {
      return rawUrl || location.href;
    }
  }

  async function loadDismissedState() {
    try {
      const res = await chrome.storage.local.get(['hudDismissedUrls', 'hudDismissedMediaKeys']);
      dismissedUrls = new Set(Array.isArray(res.hudDismissedUrls) ? res.hudDismissedUrls : []);
      dismissedMediaKeys = new Set(
        Array.isArray(res.hudDismissedMediaKeys) ? res.hudDismissedMediaKeys : []
      );
    } catch {
      dismissedUrls = new Set();
      dismissedMediaKeys = new Set();
    }
  }

  function persistDismissedState() {
    const urlsArr = [...dismissedUrls].slice(-MAX_DISMISSED_ENTRIES);
    const keysArr = [...dismissedMediaKeys].slice(-MAX_DISMISSED_ENTRIES);
    dismissedUrls = new Set(urlsArr);
    dismissedMediaKeys = new Set(keysArr);
    chrome.storage.local
      .set({
        hudDismissedUrls: urlsArr,
        hudDismissedMediaKeys: keysArr
      })
      .catch(() => {});
  }

  function markPageDismissed(pageUrl, itemsToDismiss) {
    dismissedUrls.add(normalizePageKey(pageUrl));
    if (Array.isArray(itemsToDismiss)) {
      for (const item of itemsToDismiss) {
        if (item && item.key) dismissedMediaKeys.add(item.key);
      }
    }
    persistDismissedState();
  }

  function markMediaCompletedAndHide(mediaKey) {
    if (!mediaKey) return;
    if (autoHideTimers.has(mediaKey)) return;
    const timer = setTimeout(() => {
      autoHideTimers.delete(mediaKey);
      dismissedMediaKeys.add(mediaKey);
      // If no other active items remain on this page, mark this page URL as done too
      const remaining = getRelevantItemsForHud();
      if (remaining.length === 0) {
        dismissedUrls.add(normalizePageKey(location.href));
      }
      persistDismissedState();
      renderHud();
    }, 2200);
    autoHideTimers.set(mediaKey, timer);
  }

  // ==========================================================================
  // safe runtime messaging
  // ==========================================================================

  function sendRuntimeMessage(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (response) => {
          if (chrome.runtime.lastError) {
            resolve(null);
            return;
          }
          resolve(response || null);
        });
      } catch {
        resolve(null);
      }
    });
  }

  function detectArtistFromDom() {
    const selectors = [
      '.tag-type-artist a',
      '[data-tag-type="artist"]',
      'a[href*="tags="][class*="artist"]',
      'li[class*="artist"] a'
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && el.textContent) {
        const text = el.textContent.trim();
        if (text && text.length < 50 && !/^\d+$/.test(text)) {
          return text;
        }
      }
    }
    return '';
  }

  async function syncPageContext() {
    currentUrl = location.href;
    currentPostId = U.extractPostId(currentUrl);
    const artist = detectArtistFromDom();
    await sendRuntimeMessage({
      type: 'PAGE_CONTEXT',
      pageUrl: currentUrl,
      postId: currentPostId,
      artist,
      pageTitle: document.title || ''
    });
  }

  function scanDomMedia() {
    const found = [];
    const postId = U.extractPostId(location.href);
    const artist = detectArtistFromDom();
    const pageUrl = location.href;

    const videos = document.querySelectorAll('video');
    for (const video of videos) {
      if (!observedVideos.has(video)) {
        observedVideos.add(video);
        const onMeta = () => scheduleDomScan(120);
        video.addEventListener('loadedmetadata', onMeta);
        video.addEventListener('loadeddata', onMeta);
        video.addEventListener('durationchange', onMeta);
      }

      const urls = new Set();
      if (video.currentSrc) urls.add(video.currentSrc);
      if (video.src) urls.add(video.src);
      video.querySelectorAll('source').forEach((s) => {
        if (s.src) urls.add(s.src);
      });

      const width = video.videoWidth || null;
      const height = video.videoHeight || null;
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null;

      for (const u of urls) {
        if (U.parseMediaUrl(u, 'video/mp4')) {
          found.push({
            url: u,
            contentType: '',
            width,
            height,
            duration,
            postId,
            artist,
            pageUrl
          });
        }
      }
    }

    const imgs = document.querySelectorAll('img');
    for (const img of imgs) {
      const src = img.currentSrc || img.src || img.getAttribute('data-src') || '';
      if (!src) continue;
      const parsed = U.parseMediaUrl(src, '');
      if (!parsed) continue;

      if (!observedImages.has(img)) {
        observedImages.add(img);
        if (!img.complete) {
          img.addEventListener('load', () => scheduleDomScan(150), { once: true });
        }
      }

      const width = img.naturalWidth || null;
      const height = img.naturalHeight || null;

      found.push({
        url: src,
        contentType: '',
        width,
        height,
        duration: null,
        postId,
        artist,
        pageUrl
      });
    }

    const anchors = document.querySelectorAll('a[href*="/data/"]');
    for (const a of anchors) {
      const href = a.href;
      if (!href) continue;
      if (U.parseMediaUrl(href, '')) {
        found.push({
          url: href,
          contentType: '',
          width: null,
          height: null,
          duration: null,
          postId,
          artist,
          pageUrl
        });
      }
    }

    if (found.length > 0) {
      sendRuntimeMessage({
        type: 'DOM_MEDIA_BATCH',
        items: found
      }).then(() => refreshStateFromBackground());
    }
  }

  let scanTimer = null;
  function scheduleDomScan(delay = 250) {
    if (scanTimer) clearTimeout(scanTimer);
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scanDomMedia();
    }, delay);
  }

  // ==========================================================================
  // Background State Sync
  // ==========================================================================

  async function refreshStateFromBackground() {
    const res = await sendRuntimeMessage({ type: 'GET_TAB_STATE' });
    if (!res || !res.ok) return;
    tabItems = Array.isArray(res.items) ? res.items : [];
    settings = Object.assign({}, U.DEFAULT_SETTINGS, res.settings || {});
    downloadStates = res.downloads || {};
    renderHud();
  }

  function getRelevantItemsForHud() {
    const pageKey = normalizePageKey(location.href);
    if (dismissedUrls.has(pageKey)) return [];

    const postId = U.extractPostId(location.href);
    const fullItems = tabItems.filter(
      (item) => item.variant !== 'preview' && !dismissedMediaKeys.has(item.key)
    );
    if (fullItems.length === 0) return [];

    if (postId) {
      const postMatches = fullItems.filter((i) => i.postId === postId);
      if (postMatches.length > 0) {
        return U.sortMediaItems(postMatches, postId, location.href);
      }
    }

    const pageMatches = fullItems.filter((i) => normalizePageKey(i.pageUrl) === pageKey);
    if (pageMatches.length > 0) {
      return U.sortMediaItems(pageMatches, postId, location.href);
    }

    if (postId) return [];

    const videos = fullItems.filter((i) => i.mediaType === 'video');
    return U.sortMediaItems(videos, '', location.href);
  }

  function ensureHudMounted() {
    if (hudHost && document.contains(hudHost)) return;
    if (!document.body) return;

    hudHost = document.createElement('div');
    hudHost.id = 'sankaku-dl-hud-host';
    hudShadow = hudHost.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `
      :host { all: initial; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif; }
      * { box-sizing: border-box; }
      .wrap {
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 8px;
      }
      .drawer {
        width: 316px;
        max-height: 260px;
        overflow-y: auto;
        background: rgba(11, 12, 14, 0.96);
        backdrop-filter: blur(14px);
        -webkit-backdrop-filter: blur(14px);
        border: 1px solid rgba(221, 255, 0, 0.24);
        border-radius: 12px;
        padding: 8px;
        box-shadow: 0 14px 36px rgba(0, 0, 0, 0.58);
        color: #f3f4f6;
      }
      .drawer-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 7px 8px;
        border-radius: 8px;
        transition: background 0.14s ease;
      }
      .drawer-item:hover {
        background: rgba(255, 255, 255, 0.06);
      }
      .drawer-info {
        min-width: 0;
        flex: 1;
      }
      .drawer-top {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
        font-weight: 600;
      }
      .drawer-sub {
        font-size: 11px;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        color: #939aa6;
        margin-top: 2px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .pill {
        display: flex;
        align-items: center;
        gap: 8px;
        background: rgba(11, 12, 14, 0.95);
        backdrop-filter: blur(14px);
        -webkit-backdrop-filter: blur(14px);
        border: 1px solid rgba(221, 255, 0, 0.28);
        border-radius: 10px;
        padding: 6px 7px 6px 10px;
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.55);
        color: #f3f4f6;
        font-size: 12px;
        user-select: none;
      }
      .badge {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 10px;
        font-weight: 800;
        letter-spacing: 0.4px;
        padding: 3px 6px;
        border-radius: 5px;
        text-transform: uppercase;
        flex-shrink: 0;
      }
      .badge-video { background: #ddff00; color: #0a0b0d; }
      .badge-gif { background: #ff7a1a; color: #0a0b0d; }
      .badge-image { background: #e5e7eb; color: #0a0b0d; }
      .meta {
        color: #cfd4de;
        font-size: 11.5px;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-weight: 500;
        white-space: nowrap;
        max-width: 195px;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .btn {
        appearance: none;
        border: none;
        outline: none;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 5px;
        font-family: inherit;
        font-size: 12px;
        font-weight: 700;
        border-radius: 7px;
        transition: transform 0.1s ease, background 0.14s ease, color 0.14s ease;
      }
      .btn:active { transform: scale(0.96); }
      .btn-primary {
        background: #ddff00;
        color: #0a0b0d;
        padding: 6px 12px;
      }
      .btn-primary:hover { background: #eaff5c; }
      .btn-primary.done {
        background: #1a2920;
        color: #34d399;
        border: 1px solid rgba(52, 211, 153, 0.35);
      }
      .btn-icon {
        width: 28px;
        height: 28px;
        padding: 0;
        background: rgba(255, 255, 255, 0.07);
        color: #cfd4de;
      }
      .btn-icon:hover { background: rgba(255, 255, 255, 0.15); color: #fff; }
      .btn-mini {
        background: #ddff00;
        color: #0a0b0d;
        padding: 4px 9px;
        font-size: 11px;
      }
      .btn-mini:hover { background: #eaff5c; }
      .btn-count {
        background: rgba(221, 255, 0, 0.13);
        color: #ddff00;
        padding: 5px 8px;
        font-size: 11px;
      }
      .btn-count:hover { background: rgba(221, 255, 0, 0.22); }
      svg { width: 14px; height: 14px; fill: currentColor; flex-shrink: 0; }
    `;

    hudContainer = document.createElement('div');
    hudContainer.className = 'wrap';

    hudShadow.appendChild(style);
    hudShadow.appendChild(hudContainer);
    document.body.appendChild(hudHost);
  }

  function removeHud() {
    if (hudHost && hudHost.parentNode) {
      hudHost.parentNode.removeChild(hudHost);
    }
    hudHost = null;
    hudShadow = null;
    hudContainer = null;
  }

  function buildMetaSummary(item) {
    const parts = [];
    const res = U.formatResolution(item.width, item.height);
    const dur = U.formatDuration(item.duration);
    const size = U.formatBytes(item.sizeBytes);
    if (res) parts.push(res);
    if (dur) parts.push(dur);
    if (size) parts.push(size);
    if (parts.length === 0) {
      parts.push(item.variant === 'sample' ? 'Sample' : 'Original');
    }
    return parts.join(' • ');
  }

  function getDownloadLabel(item) {
    const dl = downloadStates[item.key];
    if (!dl) return { text: 'Download', done: false };
    if (dl.state === 'complete') return { text: 'Saved', done: true };
    if (dl.state === 'in_progress') {
      if (dl.totalBytes > 0) {
        const pct = Math.min(99, Math.round((dl.bytesReceived / dl.totalBytes) * 100));
        return { text: `${pct}%`, done: false };
      }
      return { text: 'Saving...', done: false };
    }
    return { text: 'Download', done: false };
  }

  function triggerItemDownload(item) {
    sendRuntimeMessage({
      type: 'DOWNLOAD_MEDIA',
      item
    });
  }

  async function copyUrlWithFeedback(url, btn) {
    try {
      await navigator.clipboard.writeText(url);
      const oldHtml = btn.innerHTML;
      btn.textContent = '✓';
      setTimeout(() => {
        btn.innerHTML = oldHtml;
      }, 1200);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = url;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
  }

  function renderHud() {
    if (!settings.showFloatingButton) {
      removeHud();
      return;
    }

    const items = getRelevantItemsForHud();
    if (items.length === 0) {
      removeHud();
      return;
    }

    const primary = items[0];

    if (!primary.sizeBytes && !probedKeys.has(primary.key)) {
      probedKeys.add(primary.key);
      sendRuntimeMessage({
        type: 'PROBE_MEDIA',
        url: primary.url,
        mediaKey: primary.key
      });
    }

    ensureHudMounted();
    if (!hudContainer) return;

    hudContainer.innerHTML = '';

    if (expandedList && items.length > 1) {
      const drawer = document.createElement('div');
      drawer.className = 'drawer';

      for (const item of items) {
        const row = document.createElement('div');
        row.className = 'drawer-item';

        const info = document.createElement('div');
        info.className = 'drawer-info';

        const top = document.createElement('div');
        top.className = 'drawer-top';

        const badge = document.createElement('span');
        badge.className = `badge badge-${item.mediaType}`;
        badge.textContent = item.ext.toUpperCase();

        const title = document.createElement('span');
        title.textContent = item.variant === 'sample' ? 'Sample' : 'Original';

        top.appendChild(badge);
        top.appendChild(title);

        const sub = document.createElement('div');
        sub.className = 'drawer-sub';
        sub.textContent = buildMetaSummary(item);

        info.appendChild(top);
        info.appendChild(sub);

        const dlBtn = document.createElement('button');
        dlBtn.className = 'btn btn-mini';
        const st = getDownloadLabel(item);
        dlBtn.textContent = st.done ? '✓' : st.text;
        dlBtn.addEventListener('click', () => triggerItemDownload(item));

        row.appendChild(info);
        row.appendChild(dlBtn);
        drawer.appendChild(row);
      }

      hudContainer.appendChild(drawer);
    }

    const pill = document.createElement('div');
    pill.className = 'pill';

    const badge = document.createElement('span');
    badge.className = `badge badge-${primary.mediaType}`;
    badge.textContent = primary.ext.toUpperCase();

    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = buildMetaSummary(primary);
    meta.title = U.buildFilename(primary, settings);

    const dlBtn = document.createElement('button');
    const dlInfo = getDownloadLabel(primary);
    dlBtn.className = `btn btn-primary${dlInfo.done ? ' done' : ''}`;
    dlBtn.innerHTML = dlInfo.done
      ? `<svg viewBox="0 0 24 24"><path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg><span>${dlInfo.text}</span>`
      : `<svg viewBox="0 0 24 24"><path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"/></svg><span>${dlInfo.text}</span>`;
    dlBtn.title = `Download: ${U.buildFilename(primary, settings)}`;
    dlBtn.addEventListener('click', () => triggerItemDownload(primary));

    const copyBtn = document.createElement('button');
    copyBtn.className = 'btn btn-icon';
    copyBtn.title = 'Copy media URL';
    copyBtn.innerHTML = `<svg viewBox="0 0 24 24"><path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z"/></svg>`;
    copyBtn.addEventListener('click', () => copyUrlWithFeedback(primary.url, copyBtn));

    pill.appendChild(badge);
    pill.appendChild(meta);
    pill.appendChild(dlBtn);
    pill.appendChild(copyBtn);

    if (items.length > 1) {
      const moreBtn = document.createElement('button');
      moreBtn.className = 'btn btn-count';
      moreBtn.textContent = expandedList ? '▾' : `+${items.length - 1}`;
      moreBtn.title = `Show all ${items.length} media items on this page`;
      moreBtn.addEventListener('click', () => {
        expandedList = !expandedList;
        renderHud();
      });
      pill.appendChild(moreBtn);
    }

    const closeBtn = document.createElement('button');
    closeBtn.className = 'btn btn-icon';
    closeBtn.title = 'Dismiss for this URL (will not reappear here)';
    closeBtn.innerHTML = `<svg viewBox="0 0 24 24"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>`;
    closeBtn.addEventListener('click', () => {
      markPageDismissed(location.href, items);
      expandedList = false;
      removeHud();
    });
    pill.appendChild(closeBtn);

    hudContainer.appendChild(pill);
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (!message || !message.type) return;

    if (message.type === 'MEDIA_UPDATED' && message.item) {
      const idx = tabItems.findIndex((i) => i.key === message.item.key);
      if (idx >= 0) {
        tabItems[idx] = message.item;
      } else {
        tabItems.unshift(message.item);
      }
      renderHud();
    } else if (message.type === 'MEDIA_CLEARED') {
      tabItems = [];
      renderHud();
    } else if (message.type === 'SETTINGS_UPDATED' && message.settings) {
      settings = Object.assign({}, U.DEFAULT_SETTINGS, message.settings);
      renderHud();
    } else if (message.type === 'DOWNLOAD_STATE' && message.download) {
      downloadStates[message.download.mediaKey] = message.download;
      renderHud();
      if (message.download.state === 'complete') {
        markMediaCompletedAndHide(message.download.mediaKey);
      }
    } else if (message.type === 'RESET_DISMISSED_HUD') {
      dismissedUrls.clear();
      dismissedMediaKeys.clear();
      renderHud();
    } else if (message.type === 'TRIGGER_RESCAN') {
      syncPageContext().then(() => scanDomMedia());
    }
  });

  function handleUrlChange() {
    if (location.href === currentUrl) return;
    currentUrl = location.href;
    currentPostId = U.extractPostId(currentUrl);
    expandedList = false;
    syncPageContext().then(() => {
      scheduleDomScan(300);
      setTimeout(() => refreshStateFromBackground(), 350);
    });
  }

  // Observe SPA route changes cleanly
  window.addEventListener('popstate', handleUrlChange);
  window.addEventListener('hashchange', handleUrlChange);
  setInterval(handleUrlChange, 700);

  const observer = new MutationObserver(() => {
    scheduleDomScan(300);
  });

  async function init() {
    await loadDismissedState();
    if (document.body) {
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['src', 'href']
      });
    }
    await syncPageContext();
    scanDomMedia();
    refreshStateFromBackground();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
