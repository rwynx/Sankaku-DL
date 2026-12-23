importScripts('shared/media-utils.js');

const U = globalThis.SankakuMediaUtils;
const sessionStore = chrome.storage.session || chrome.storage.local;

const MAX_ITEMS_PER_TAB = 120; // not sure if can go above

// in-memory mirrors for fast webRequest handling (backed by chrome.storage.session)
const tabMediaCache = new Map(); 
const tabContextCache = new Map(); // tabId -> { pageUrl, postId, artist, pageTitle }
const activeDownloads = new Map(); 
const mediaDownloadState = new Map(); 
const pendingFilenamesByUrl = new Map(); 

function storageKeyForTab(tabId) {
  return `tabMedia_${tabId}`;
}

function contextKeyForTab(tabId) {
  return `tabContext_${tabId}`;
}

async function loadTabMedia(tabId) {
  if (tabMediaCache.has(tabId)) {
    return tabMediaCache.get(tabId);
  }
  const key = storageKeyForTab(tabId);
  try {
    const res = await sessionStore.get(key);
    const list = Array.isArray(res[key]) ? res[key] : [];
    const map = new Map();
    for (const item of list) {
      if (item && item.key) map.set(item.key, item);
    }
    tabMediaCache.set(tabId, map);
    return map;
  } catch {
    const map = new Map();
    tabMediaCache.set(tabId, map);
    return map;
  }
}

async function saveTabMedia(tabId, map) {
  if (map.size > MAX_ITEMS_PER_TAB) {
    const sorted = [...map.values()].sort((a, b) => (b.lastSeenAt || 0) - (a.lastSeenAt || 0));
    const trimmed = sorted.slice(0, MAX_ITEMS_PER_TAB);
    map.clear();
    for (const item of trimmed) map.set(item.key, item);
  }
  tabMediaCache.set(tabId, map);
  try {
    await sessionStore.set({ [storageKeyForTab(tabId)]: [...map.values()] });
  } catch {
  }
}

async function loadTabContext(tabId) {
  if (tabContextCache.has(tabId)) {
    return tabContextCache.get(tabId);
  }
  const key = contextKeyForTab(tabId);
  try {
    const res = await sessionStore.get(key);
    const ctx = res[key] || { pageUrl: '', postId: '', artist: '', pageTitle: '' };
    tabContextCache.set(tabId, ctx);
    return ctx;
  } catch {
    return { pageUrl: '', postId: '', artist: '', pageTitle: '' };
  }
}

async function saveTabContext(tabId, ctx) {
  tabContextCache.set(tabId, ctx);
  try {
    await sessionStore.set({ [contextKeyForTab(tabId)]: ctx });
  } catch {
    // ignore
  }
}

async function getSettings() {
  try {
    const res = await chrome.storage.local.get(['settings', 'settingsVersion']);
    const merged = Object.assign({}, U.DEFAULT_SETTINGS, res.settings || {});
    if ((res.settingsVersion || 1) < 2) {
      if (!res.settings || res.settings.subfolder === 'Sankaku') {
        merged.subfolder = U.DEFAULT_SETTINGS.subfolder;
      }
      await chrome.storage.local.set({ settings: merged, settingsVersion: 2 });
    }
    return merged;
  } catch {
    return Object.assign({}, U.DEFAULT_SETTINGS);
  }
}

async function saveSettings(partial) {
  const current = await getSettings();
  const next = Object.assign({}, current, partial || {});
  await chrome.storage.local.set({ settings: next, settingsVersion: 2 });
  return next;
}

async function updateTabBadge(tabId) {
  if (typeof tabId !== 'number' || tabId < 0) return;
  try {
    const map = await loadTabMedia(tabId);
    const ctx = await loadTabContext(tabId);
    const settings = await getSettings();

    const items = [...map.values()];
    const visible = settings.hidePreviews
      ? items.filter((i) => i.variant !== 'preview')
      : items;

    const currentPostItems = ctx.postId
      ? visible.filter((i) => i.postId === ctx.postId)
      : [];
    const count = currentPostItems.length > 0 ? currentPostItems.length : visible.length;

    if (count > 0) {
      const hasVideo = (currentPostItems.length > 0 ? currentPostItems : visible).some(
        (i) => i.mediaType === 'video'
      );
      await chrome.action.setBadgeText({ tabId, text: count > 99 ? '99+' : String(count) });
      await chrome.action.setBadgeBackgroundColor({
        tabId,
        color: hasVideo ? '#ddff00' : '#f3f4f6'
      });
      if (chrome.action.setBadgeTextColor) {
        chrome.action.setBadgeTextColor({ tabId, color: '#0b0c0e' }).catch(() => {});
      }
    } else {
      await chrome.action.setBadgeText({ tabId, text: '' });
    }
  } catch {
  }
}

function notifyTab(tabId, message) {
  if (typeof tabId !== 'number' || tabId < 0) return;
  chrome.tabs.sendMessage(tabId, message).catch(() => {});
}

function broadcastToRuntime(message) {
  chrome.runtime.sendMessage(message).catch(() => {});
}

async function upsertMediaItem(tabId, parsed, extra) {
  if (typeof tabId !== 'number' || tabId < 0 || !parsed) return null;

  const map = await loadTabMedia(tabId);
  let ctx = await loadTabContext(tabId);

  if (!ctx.pageUrl) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab && tab.url) {
        ctx = {
          pageUrl: tab.url,
          postId: U.extractPostId(tab.url),
          artist: ctx.artist || '',
          pageTitle: tab.title || ''
        };
        await saveTabContext(tabId, ctx);
      }
    } catch {
    }
  }

  const now = Date.now();
  const existing = map.get(parsed.key);
  const incoming = extra || {};

  const merged = {
    key: parsed.key,
    url: parsed.url,
    host: parsed.host,
    pathname: parsed.pathname,
    originalFilename: parsed.originalFilename,
    hash: parsed.hash || (existing && existing.hash) || '',
    ext: parsed.ext || (existing && existing.ext) || 'mp4',
    mediaType: parsed.mediaType || (existing && existing.mediaType) || 'image',
    variant: parsed.variant || (existing && existing.variant) || 'original',
    expiresAt: parsed.expiresAt || (existing && existing.expiresAt) || null,
    contentType: parsed.contentType || incoming.contentType || (existing && existing.contentType) || null,
    sizeBytes: incoming.sizeBytes || (existing && existing.sizeBytes) || null,
    width: incoming.width || (existing && existing.width) || null,
    height: incoming.height || (existing && existing.height) || null,
    duration: incoming.duration || (existing && existing.duration) || null,
    postId: incoming.postId || ctx.postId || (existing && existing.postId) || '',
    artist: incoming.artist || ctx.artist || (existing && existing.artist) || '',
    pageUrl: incoming.pageUrl || ctx.pageUrl || (existing && existing.pageUrl) || '',
    source: existing
      ? existing.source === incoming.source
        ? existing.source
        : 'both'
      : incoming.source || 'network',
    firstSeenAt: (existing && existing.firstSeenAt) || now,
    lastSeenAt: now
  };

  map.set(merged.key, merged);
  await saveTabMedia(tabId, map);
  await updateTabBadge(tabId);

  const payload = {
    type: 'MEDIA_UPDATED',
    tabId,
    item: merged
  };
  notifyTab(tabId, payload);
  broadcastToRuntime(payload);

  return merged;
}

// ============================================================================
// network capture via webRequest (read-only MV3 observation)
// ============================================================================

const WEBREQUEST_FILTER = {
  urls: [
    '*://*.sankakucomplex.com/*',
    '*://sankakucomplex.com/*',
    '*://*.sankaku.app/*',
    '*://sankaku.app/*'
  ],
  types: ['media', 'image', 'xmlhttprequest', 'other', 'object']
};

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (details.tabId < 0) return;
    if (details.statusCode >= 400) return;

    const contentType = U.getHeaderValue(details.responseHeaders, 'content-type');
    const parsed = U.parseMediaUrl(details.url, contentType);
    if (!parsed) return;

    const sizeBytes = U.parseTotalSizeFromHeaders(details.responseHeaders, details.statusCode);

    upsertMediaItem(details.tabId, parsed, {
      sizeBytes,
      contentType,
      source: 'network'
    });
  },
  WEBREQUEST_FILTER,
  ['responseHeaders']
);

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.tabId < 0) return;
    if (details.method !== 'GET') return;

    const parsed = U.parseMediaUrl(details.url, '');
    if (!parsed) return;

    upsertMediaItem(details.tabId, parsed, {
      source: 'network'
    });
  },
  WEBREQUEST_FILTER
);

chrome.tabs.onRemoved.addListener((tabId) => {
  tabMediaCache.delete(tabId);
  tabContextCache.delete(tabId);
  sessionStore.remove([storageKeyForTab(tabId), contextKeyForTab(tabId)]).catch(() => {});
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.url) {
    const prevCtx = await loadTabContext(tabId);
    const nextPostId = U.extractPostId(changeInfo.url);
    const nextCtx = {
      pageUrl: changeInfo.url,
      postId: nextPostId,
      artist: prevCtx.postId === nextPostId ? prevCtx.artist : '',
      pageTitle: (tab && tab.title) || ''
    };
    await saveTabContext(tabId, nextCtx);

    const settings = await getSettings();
    if (settings.clearOnNavigate && prevCtx.pageUrl && prevCtx.pageUrl !== changeInfo.url) {
      await clearTabMedia(tabId);
    } else {
      await updateTabBadge(tabId);
    }
  }
});

async function clearTabMedia(tabId) {
  const empty = new Map();
  tabMediaCache.set(tabId, empty);
  await sessionStore.set({ [storageKeyForTab(tabId)]: [] }).catch(() => {});
  await updateTabBadge(tabId);
  notifyTab(tabId, { type: 'MEDIA_CLEARED', tabId });
  broadcastToRuntime({ type: 'MEDIA_CLEARED', tabId });
}

async function probeMediaMetadata(url, tabId, mediaKey) {
  let sizeBytes = null;
  let contentType = null;

  try {
    const headRes = await fetch(url, {
      method: 'HEAD',
      credentials: 'include'
    });
    if (headRes.ok) {
      contentType = headRes.headers.get('content-type');
      const cl = Number(headRes.headers.get('content-length'));
      if (Number.isFinite(cl) && cl > 0) {
        sizeBytes = cl;
      }
    }
  } catch {
  }

  if (!sizeBytes) {
    const controller = new AbortController();
    try {
      const rangeRes = await fetch(url, {
        method: 'GET',
        headers: { Range: 'bytes=0-0' },
        credentials: 'include',
        signal: controller.signal
      });
      if (rangeRes.ok || rangeRes.status === 206) {
        contentType = contentType || rangeRes.headers.get('content-type');
        const cr = rangeRes.headers.get('content-range') || '';
        const match = cr.match(/\/(\d+)\s*$/);
        if (match) {
          sizeBytes = Number(match[1]);
        } else if (rangeRes.status === 200) {
          const cl = Number(rangeRes.headers.get('content-length'));
          if (Number.isFinite(cl) && cl > 0) sizeBytes = cl;
        }
      }
      controller.abort();
    } catch {
    }
  }

  if (tabId >= 0 && mediaKey && (sizeBytes || contentType)) {
    const map = await loadTabMedia(tabId);
    const item = map.get(mediaKey);
    if (item) {
      if (sizeBytes) item.sizeBytes = sizeBytes;
      if (contentType && !item.contentType) item.contentType = contentType.split(';')[0].trim();
      map.set(mediaKey, item);
      await saveTabMedia(tabId, map);
      const payload = { type: 'MEDIA_UPDATED', tabId, item };
      notifyTab(tabId, payload);
      broadcastToRuntime(payload);
    }
  }

  return { sizeBytes, contentType };
}

function enqueuePendingFilename(url, filename) {
  if (!url || !filename) return;
  const now = Date.now();
  for (const [k, list] of pendingFilenamesByUrl.entries()) {
    const fresh = list.filter((entry) => now - entry.ts < 60000);
    if (fresh.length === 0) pendingFilenamesByUrl.delete(k);
    else pendingFilenamesByUrl.set(k, fresh);
  }
  const queue = pendingFilenamesByUrl.get(url) || [];
  queue.push({ filename, ts: now });
  pendingFilenamesByUrl.set(url, queue);
}

function consumePendingFilename(downloadItem) {
  const candidates = [downloadItem.url, downloadItem.finalUrl].filter(Boolean);
  for (const url of candidates) {
    const queue = pendingFilenamesByUrl.get(url);
    if (queue && queue.length > 0) {
      const next = queue.shift();
      if (queue.length === 0) pendingFilenamesByUrl.delete(url);
      return next.filename;
    }
  }
  const tracked = activeDownloads.get(downloadItem.id);
  return tracked && tracked.filename ? tracked.filename : null;
}

if (chrome.downloads && chrome.downloads.onDeterminingFilename) {
  chrome.downloads.onDeterminingFilename.addListener((downloadItem, suggest) => {
    if (!downloadItem || downloadItem.byExtensionId !== chrome.runtime.id) {
      return;
    }
    const desired = consumePendingFilename(downloadItem);
    if (desired) {
      suggest({
        filename: desired,
        conflictAction: 'uniquify'
      });
    }
  });
}

async function startDownload(item, overrideSettings, tabId) {
  const settings = Object.assign({}, await getSettings(), overrideSettings || {});
  const filename = U.buildFilename(item, settings);

  enqueuePendingFilename(item.url, filename);

  const downloadId = await chrome.downloads.download({
    url: item.url,
    filename,
    saveAs: Boolean(settings.saveAs),
    conflictAction: 'uniquify'
  });

  const stateObj = {
    downloadId,
    mediaKey: item.key,
    tabId: typeof tabId === 'number' ? tabId : -1,
    state: 'in_progress',
    bytesReceived: 0,
    totalBytes: item.sizeBytes || 0,
    filename,
    error: null
  };

  activeDownloads.set(downloadId, stateObj);
  mediaDownloadState.set(item.key, stateObj);
  emitDownloadState(stateObj);
  startProgressPolling();

  return stateObj;
}

function emitDownloadState(stateObj) {
  const msg = { type: 'DOWNLOAD_STATE', download: stateObj };
  if (stateObj.tabId >= 0) {
    notifyTab(stateObj.tabId, msg);
  }
  broadcastToRuntime(msg);
}

let progressTimer = null;

function startProgressPolling() {
  if (progressTimer) return;
  progressTimer = setInterval(async () => {
    const inProgressIds = [];
    for (const [id, st] of activeDownloads.entries()) {
      if (st.state === 'in_progress') inProgressIds.push(id);
    }
    if (inProgressIds.length === 0) {
      clearInterval(progressTimer);
      progressTimer = null;
      return;
    }

    for (const id of inProgressIds) {
      try {
        const [dl] = await chrome.downloads.search({ id });
        if (!dl) continue;
        const st = activeDownloads.get(id);
        if (!st) continue;

        st.bytesReceived = dl.bytesReceived || 0;
        st.totalBytes = dl.totalBytes > 0 ? dl.totalBytes : st.totalBytes;
        st.state = dl.state || st.state;
        st.error = dl.error || null;
        mediaDownloadState.set(st.mediaKey, st);
        emitDownloadState(st);

        if (dl.state !== 'in_progress') {
          activeDownloads.delete(id);
        }
      } catch {
        activeDownloads.delete(id);
      }
    }
  }, 500);
}

chrome.downloads.onChanged.addListener((delta) => {
  const st = activeDownloads.get(delta.id);
  if (!st) return;

  if (delta.state && delta.state.current) {
    st.state = delta.state.current;
  }
  if (delta.error && delta.error.current) {
    st.error = delta.error.current;
  }
  mediaDownloadState.set(st.mediaKey, st);
  emitDownloadState(st);

  if (st.state === 'complete' || st.state === 'interrupted') {
    activeDownloads.delete(delta.id);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return;

  const senderTabId = sender && sender.tab ? sender.tab.id : -1;

  (async () => {
    switch (message.type) {
      case 'PAGE_CONTEXT': {
        const tabId = message.tabId ?? senderTabId;
        if (tabId < 0) return sendResponse({ ok: false });

        const prevCtx = await loadTabContext(tabId);
        const nextCtx = {
          pageUrl: message.pageUrl || prevCtx.pageUrl || '',
          postId: message.postId ?? U.extractPostId(message.pageUrl || ''),
          artist: message.artist || '',
          pageTitle: message.pageTitle || ''
        };
        await saveTabContext(tabId, nextCtx);

        const settings = await getSettings();
        if (settings.clearOnNavigate && prevCtx.pageUrl && nextCtx.pageUrl && prevCtx.pageUrl !== nextCtx.pageUrl) {
          await clearTabMedia(tabId);
        } else {
          await updateTabBadge(tabId);
        }
        return sendResponse({ ok: true, context: nextCtx });
      }

      case 'DOM_MEDIA_BATCH': {
        const tabId = message.tabId ?? senderTabId;
        if (tabId < 0) return sendResponse({ ok: false });
        const list = Array.isArray(message.items) ? message.items : [];
        const results = [];
        for (const entry of list) {
          const parsed = U.parseMediaUrl(entry.url, entry.contentType || '');
          if (!parsed) continue;
          const saved = await upsertMediaItem(tabId, parsed, {
            width: entry.width || null,
            height: entry.height || null,
            duration: entry.duration || null,
            postId: entry.postId || '',
            artist: entry.artist || '',
            pageUrl: entry.pageUrl || '',
            source: 'dom'
          });
          if (saved) results.push(saved);
        }
        return sendResponse({ ok: true, count: results.length });
      }

      case 'GET_TAB_STATE': {
        const tabId = message.tabId ?? senderTabId;
        if (tabId < 0) return sendResponse({ ok: false, items: [], context: {}, settings: await getSettings() });

        const map = await loadTabMedia(tabId);
        const context = await loadTabContext(tabId);
        const settings = await getSettings();
        const items = U.sortMediaItems([...map.values()], context.postId, context.pageUrl);
        const downloads = {};
        for (const item of items) {
          if (mediaDownloadState.has(item.key)) {
            downloads[item.key] = mediaDownloadState.get(item.key);
          }
        }
        return sendResponse({ ok: true, items, context, settings, downloads });
      }

      case 'CLEAR_TAB_MEDIA': {
        const tabId = message.tabId ?? senderTabId;
        if (tabId >= 0) await clearTabMedia(tabId);
        return sendResponse({ ok: true });
      }

      case 'PROBE_MEDIA': {
        const tabId = message.tabId ?? senderTabId;
        const result = await probeMediaMetadata(message.url, tabId, message.mediaKey);
        return sendResponse({ ok: true, ...result });
      }

      case 'DOWNLOAD_MEDIA': {
        const tabId = message.tabId ?? senderTabId;
        try {
          const state = await startDownload(message.item, message.settings, tabId);
          return sendResponse({ ok: true, download: state });
        } catch (err) {
          return sendResponse({ ok: false, error: err && err.message ? err.message : String(err) });
        }
      }

      case 'INSPECT_MANUAL_URL': {
        const parsed = U.parseMediaUrl(message.url, '');
        if (!parsed) {
          return sendResponse({
            ok: false,
            error: 'Could not recognize a valid SankakuComplex media URL (MP4 / Image).'
          });
        }
        const probe = await probeMediaMetadata(parsed.url, -1, null);
        const item = Object.assign({}, parsed, {
          sizeBytes: probe.sizeBytes || null,
          contentType: probe.contentType || parsed.contentType,
          postId: '',
          artist: '',
          pageUrl: '',
          source: 'manual',
          firstSeenAt: Date.now(),
          lastSeenAt: Date.now()
        });
        return sendResponse({ ok: true, item });
      }

      case 'GET_SETTINGS': {
        return sendResponse({ ok: true, settings: await getSettings() });
      }

      case 'SAVE_SETTINGS': {
        const next = await saveSettings(message.settings);
        try {
          const tabs = await chrome.tabs.query({
            url: ['*://*.sankakucomplex.com/*', '*://sankakucomplex.com/*', '*://*.sankaku.app/*', '*://sankaku.app/*']
          });
          for (const t of tabs) {
            if (typeof t.id === 'number') {
              updateTabBadge(t.id);
              notifyTab(t.id, { type: 'SETTINGS_UPDATED', settings: next });
            }
          }
        } catch {
        }
        return sendResponse({ ok: true, settings: next });
      }

      default:
        return sendResponse({ ok: false, error: 'Unknown message type' });
    }
  })();

  return true;
});
