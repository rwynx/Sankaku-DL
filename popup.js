(function () {
  'use strict';

  const U = globalThis.SankakuMediaUtils;

  let activeTabId = -1;
  let activeTabUrl = '';
  let isSankakuTab = false;
  let allItems = [];
  let pageContext = {};
  let settings = Object.assign({}, U.DEFAULT_SETTINGS);
  let downloadStates = {};
  let currentFilter = 'all'; // 'all' | 'video' | 'image'
  let showPreviewsOverride = false;
  const probedKeys = new Set();

  const elPageStatus = document.getElementById('pageStatus');
  const elBtnManualToggle = document.getElementById('btnManualToggle');
  const elBtnRescan = document.getElementById('btnRescan');
  const elBtnClear = document.getElementById('btnClear');
  const elBtnAbout = document.getElementById('btnAbout');
  const elBtnCloseAbout = document.getElementById('btnCloseAbout');
  const elBtnSettings = document.getElementById('btnSettings');
  const elBtnCloseSettings = document.getElementById('btnCloseSettings');

  const elManualPanel = document.getElementById('manualPanel');
  const elManualInput = document.getElementById('manualUrlInput');
  const elBtnManualInspect = document.getElementById('btnManualInspect');
  const elManualStatus = document.getElementById('manualStatus');
  const elManualResult = document.getElementById('manualResult');

  const elMainView = document.getElementById('mainView');
  const elSettingsView = document.getElementById('settingsView');
  const elAboutView = document.getElementById('aboutView');
  const elAboutVersion = document.getElementById('aboutVersion');
  const elMediaList = document.getElementById('mediaList');
  const elEmptyState = document.getElementById('emptyState');
  const elEmptyTitle = document.getElementById('emptyTitle');
  const elEmptyDesc = document.getElementById('emptyDesc');
  const elBulkBar = document.getElementById('bulkBar');
  const elBulkSummary = document.getElementById('bulkSummary');
  const elBtnDownloadAll = document.getElementById('btnDownloadAll');

  const elCountAll = document.getElementById('countAll');
  const elCountVideo = document.getElementById('countVideo');
  const elCountImage = document.getElementById('countImage');
  const elChkShowPreviews = document.getElementById('chkShowPreviews');

  const elOptSubfolder = document.getElementById('optSubfolder');
  const elOptTemplate = document.getElementById('optTemplate');
  const elFilenamePreview = document.getElementById('filenamePreview');
  const elOptFloating = document.getElementById('optFloating');
  const elOptHidePreviews = document.getElementById('optHidePreviews');
  const elOptSaveAs = document.getElementById('optSaveAs');
  const elOptClearNav = document.getElementById('optClearNav');
  const elBtnResetDismissed = document.getElementById('btnResetDismissed');
  const elResetDismissedStatus = document.getElementById('resetDismissedStatus');

  function sendMsg(msg) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(msg, (res) => {
        if (chrome.runtime.lastError) return resolve(null);
        resolve(res || null);
      });
    });
  }

  function isCurrentPageItem(item) {
    if (pageContext.postId && item.postId === pageContext.postId) return true;
    if (pageContext.pageUrl && item.pageUrl === pageContext.pageUrl) return true;
    return false;
  }

  function getFilteredItems() {
    const base = showPreviewsOverride
      ? allItems
      : allItems.filter((i) => i.variant !== 'preview');

    if (currentFilter === 'video') {
      return base.filter((i) => i.mediaType === 'video');
    }
    if (currentFilter === 'image') {
      return base.filter((i) => i.mediaType === 'image' || i.mediaType === 'gif');
    }
    return base;
  }

  function updateHeaderStatus() {
    if (!isSankakuTab) {
      elPageStatus.textContent = 'Not a SankakuComplex tab';
      return;
    }
    if (pageContext.postId) {
      elPageStatus.textContent = `Post #${pageContext.postId}`;
    } else {
      elPageStatus.textContent = 'SankakuComplex active';
    }
  }

  function createMediaCard(item, opts = {}) {
    const isManual = Boolean(opts.isManual);
    const dl = downloadStates[item.key];
    const expired = U.isUrlExpired(item.expiresAt);
    const filename = U.buildFilename(item, settings);

    const card = document.createElement('div');
    card.className = `card${!isManual && isCurrentPageItem(item) ? ' is-current' : ''}`;

    const top = document.createElement('div');
    top.className = 'card-top';

    const thumb = document.createElement('div');
    thumb.className = 'thumb';

    if (item.mediaType === 'image' || item.mediaType === 'gif') {
      const img = document.createElement('img');
      img.src = item.url;
      img.alt = item.ext;
      img.loading = 'lazy';
      img.onerror = () => {
        img.remove();
        const fallback = document.createElement('div');
        fallback.className = 'thumb-video-icon';
        fallback.innerHTML = `<svg viewBox="0 0 24 24"><path d="M21 19V5c0-1.1-.9-2-2-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z"/></svg>`;
        thumb.appendChild(fallback);
      };
      thumb.appendChild(img);
    } else {
      const vidIcon = document.createElement('div');
      vidIcon.className = 'thumb-video-icon';
      vidIcon.innerHTML = `<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>`;
      thumb.appendChild(vidIcon);
    }

    const extTag = document.createElement('span');
    extTag.className = `thumb-ext ext-${item.mediaType}`;
    extTag.textContent = item.ext;
    thumb.appendChild(extTag);

    const info = document.createElement('div');
    info.className = 'card-info';

    const nameEl = document.createElement('div');
    nameEl.className = 'card-filename';
    nameEl.textContent = filename.split('/').pop();
    nameEl.title = filename;

    const badges = document.createElement('div');
    badges.className = 'badges-row';

    if (!isManual && isCurrentPageItem(item) && pageContext.postId) {
      badges.appendChild(makePill('This Page', 'pill-current'));
    }

    if (item.variant === 'original') {
      badges.appendChild(makePill('Original', 'pill-original'));
    } else if (item.variant === 'sample') {
      badges.appendChild(makePill('Sample', 'pill-sample'));
    } else {
      badges.appendChild(makePill('Preview', 'pill-preview'));
    }

    const res = U.formatResolution(item.width, item.height);
    if (res) badges.appendChild(makePill(res));

    const dur = U.formatDuration(item.duration);
    if (dur) badges.appendChild(makePill(dur));

    const size = U.formatBytes(item.sizeBytes);
    if (size) {
      badges.appendChild(makePill(size));
    } else if (!isManual) {
      badges.appendChild(makePill('Checking size...'));
    }

    if (expired) {
      badges.appendChild(makePill('Expired', 'pill-expired'));
    }

    info.appendChild(nameEl);
    info.appendChild(badges);

    top.appendChild(thumb);
    top.appendChild(info);
    card.appendChild(top);

    if (dl && (dl.state === 'in_progress' || dl.state === 'complete')) {
      const track = document.createElement('div');
      track.className = 'progress-track';
      const fill = document.createElement('div');
      const pct =
        dl.state === 'complete'
          ? 100
          : dl.totalBytes > 0
            ? Math.min(99, Math.round((dl.bytesReceived / dl.totalBytes) * 100))
            : 25;
      fill.className = `progress-fill${dl.state === 'complete' ? ' done' : ''}`;
      fill.style.width = `${pct}%`;
      track.appendChild(fill);
      card.appendChild(track);
    }

    const actions = document.createElement('div');
    actions.className = 'card-actions';

    const dlBtn = document.createElement('button');
    let dlLabel = 'Download';
    let isDone = false;
    if (dl) {
      if (dl.state === 'complete') {
        dlLabel = 'Saved';
        isDone = true;
      } else if (dl.state === 'in_progress') {
        if (dl.totalBytes > 0) {
          const pct = Math.min(99, Math.round((dl.bytesReceived / dl.totalBytes) * 100));
          dlLabel = `Downloading ${pct}%`;
        } else {
          dlLabel = 'Downloading...';
        }
      } else if (dl.state === 'interrupted') {
        dlLabel = 'Retry';
      }
    }

    dlBtn.className = `btn btn-primary btn-sm${isDone ? ' done' : ''}`;
    dlBtn.innerHTML = isDone
      ? `<svg viewBox="0 0 24 24"><path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg><span>${dlLabel}</span>`
      : `<svg viewBox="0 0 24 24"><path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"/></svg><span>${dlLabel}</span>`;
    dlBtn.addEventListener('click', () => triggerDownload(item));

    const copyBtn = document.createElement('button');
    copyBtn.className = 'btn btn-ghost btn-sm';
    copyBtn.title = 'Copy signed media URL';
    copyBtn.textContent = 'Copy';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(item.url);
        copyBtn.textContent = 'Copied ✓';
        setTimeout(() => (copyBtn.textContent = 'Copy'), 1200);
      } catch {
        copyBtn.textContent = 'Error';
      }
    });

    const openBtn = document.createElement('button');
    openBtn.className = 'btn btn-ghost btn-sm';
    openBtn.title = 'Open media in new tab';
    openBtn.innerHTML = `<svg viewBox="0 0 24 24"><path d="M19 19H5V5h7V3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14c1.1 0 2-.9 2-2v-7h-2v7zM14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3h-7z"/></svg>`;
    openBtn.addEventListener('click', () => {
      chrome.tabs.create({ url: item.url });
    });

    actions.appendChild(dlBtn);
    actions.appendChild(copyBtn);
    actions.appendChild(openBtn);
    card.appendChild(actions);

    return card;
  }

  function makePill(text, extraClass) {
    const span = document.createElement('span');
    span.className = `pill${extraClass ? ' ' + extraClass : ''}`;
    span.textContent = text;
    return span;
  }

  async function triggerDownload(item) {
    const res = await sendMsg({
      type: 'DOWNLOAD_MEDIA',
      tabId: activeTabId,
      item
    });
    if (res && res.ok && res.download) {
      downloadStates[item.key] = res.download;
      render();
    }
  }

  function probeMissingSizes(items) {
    let count = 0;
    for (const item of items) {
      if (count >= 6) break;
      if (item.sizeBytes || item.variant === 'preview' || probedKeys.has(item.key)) continue;
      probedKeys.add(item.key);
      count++;
      sendMsg({
        type: 'PROBE_MEDIA',
        tabId: activeTabId,
        url: item.url,
        mediaKey: item.key
      });
    }
  }

  function render() {
    updateHeaderStatus();

    const base = showPreviewsOverride
      ? allItems
      : allItems.filter((i) => i.variant !== 'preview');
    const videoCount = base.filter((i) => i.mediaType === 'video').length;
    const imageCount = base.filter((i) => i.mediaType === 'image' || i.mediaType === 'gif').length;

    elCountAll.textContent = String(base.length);
    elCountVideo.textContent = String(videoCount);
    elCountImage.textContent = String(imageCount);
    elChkShowPreviews.checked = showPreviewsOverride;

    const visible = getFilteredItems();
    probeMissingSizes(visible);

    elMediaList.innerHTML = '';

    if (visible.length === 0) {
      elMediaList.classList.add('hidden');
      elBulkBar.classList.add('hidden');
      elEmptyState.classList.remove('hidden');

      if (!isSankakuTab) {
        elEmptyTitle.textContent = 'Not on SankakuComplex';
        elEmptyDesc.textContent =
          'Open any page on sankakucomplex.com for automatic capture, or click the link icon above to paste a direct media URL.';
      } else if (allItems.length > 0 && !showPreviewsOverride) {
        elEmptyTitle.textContent = 'Only preview thumbnails detected';
        elEmptyDesc.textContent =
          'Open a post to capture full-size MP4s or images, or check "Previews" in the top-right corner.';
      } else {
        elEmptyTitle.textContent = 'No media detected yet';
        elEmptyDesc.textContent =
          'Open a post and let the video or image load to list it here automatically. If the page is already loaded, click the rescan icon.';
      }
      return;
    }

    elEmptyState.classList.add('hidden');
    elMediaList.classList.remove('hidden');

    for (const item of visible) {
      elMediaList.appendChild(createMediaCard(item));
    }

    if (visible.length >= 2) {
      elBulkBar.classList.remove('hidden');
      elBulkSummary.textContent = `${visible.length} media items listed`;
      elBtnDownloadAll.textContent = `Download All (${visible.length})`;
    } else {
      elBulkBar.classList.add('hidden');
    }
  }

  function updateSettingsUI() {
    elOptSubfolder.value = settings.subfolder || '';
    elOptTemplate.value = settings.filenameTemplate || '{postId}_{hash8}';
    elOptFloating.checked = Boolean(settings.showFloatingButton);
    elOptHidePreviews.checked = Boolean(settings.hidePreviews);
    elOptSaveAs.checked = Boolean(settings.saveAs);
    elOptClearNav.checked = Boolean(settings.clearOnNavigate);
    updateFilenamePreview();
  }

  function updateFilenamePreview() {
    const sampleItem = {
      postId: '41892045',
      artist: 'artist_name',
      hash: 'd2ddf8193f0888193dd819f8a923aade',
      ext: 'mp4',
      width: 1920,
      height: 1080,
      variant: 'original'
    };
    const previewCfg = {
      subfolder: elOptSubfolder.value,
      filenameTemplate: elOptTemplate.value
    };
    elFilenamePreview.textContent = `Example: Downloads/${U.buildFilename(sampleItem, previewCfg)}`;
  }

  async function persistSettingsFromUI() {
    const next = {
      subfolder: elOptSubfolder.value.trim(),
      filenameTemplate: elOptTemplate.value,
      showFloatingButton: elOptFloating.checked,
      hidePreviews: elOptHidePreviews.checked,
      saveAs: elOptSaveAs.checked,
      clearOnNavigate: elOptClearNav.checked
    };
    const res = await sendMsg({ type: 'SAVE_SETTINGS', settings: next });
    if (res && res.ok && res.settings) {
      settings = res.settings;
      showPreviewsOverride = !settings.hidePreviews;
      updateFilenamePreview();
      render();
    }
  }

  async function loadTabData() {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs && tabs[0];
    if (!tab || typeof tab.id !== 'number') return;

    activeTabId = tab.id;
    activeTabUrl = tab.url || '';
    try {
      const u = new URL(activeTabUrl);
      isSankakuTab = U.isSankakuHost(u.hostname);
    } catch {
      isSankakuTab = false;
    }

    const res = await sendMsg({ type: 'GET_TAB_STATE', tabId: activeTabId });
    if (res && res.ok) {
      allItems = Array.isArray(res.items) ? res.items : [];
      pageContext = res.context || {};
      settings = Object.assign({}, U.DEFAULT_SETTINGS, res.settings || {});
      downloadStates = res.downloads || {};
      showPreviewsOverride = !settings.hidePreviews;
      updateSettingsUI();
      render();
    }

    if (isSankakuTab) {
      chrome.tabs.sendMessage(activeTabId, { type: 'TRIGGER_RESCAN' }).catch(() => {});
    }
  }

  // ==========================================================================
  // Event Handlers
  // ==========================================================================

  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      currentFilter = btn.dataset.filter || 'all';
      render();
    });
  });

  elChkShowPreviews.addEventListener('change', () => {
    showPreviewsOverride = elChkShowPreviews.checked;
    render();
  });

  function switchView(view) {
    elMainView.classList.toggle('hidden', view !== 'main');
    elSettingsView.classList.toggle('hidden', view !== 'settings');
    elAboutView.classList.toggle('hidden', view !== 'about');
    elBtnSettings.classList.toggle('active', view === 'settings');
    elBtnAbout.classList.toggle('active', view === 'about');
  }

  elBtnSettings.addEventListener('click', () => {
    const isOpen = !elSettingsView.classList.contains('hidden');
    switchView(isOpen ? 'main' : 'settings');
  });

  elBtnCloseSettings.addEventListener('click', () => {
    switchView('main');
  });

  elBtnAbout.addEventListener('click', () => {
    const isOpen = !elAboutView.classList.contains('hidden');
    switchView(isOpen ? 'main' : 'about');
  });

  elBtnCloseAbout.addEventListener('click', () => {
    switchView('main');
  });

  if (elAboutVersion && chrome.runtime && chrome.runtime.getManifest) {
    const mf = chrome.runtime.getManifest();
    if (mf && mf.version) {
      elAboutVersion.textContent = `v${mf.version}`;
    }
  }

  elBtnManualToggle.addEventListener('click', () => {
    const opening = elManualPanel.classList.contains('hidden');
    elManualPanel.classList.toggle('hidden', !opening);
    elBtnManualToggle.classList.toggle('active', opening);
    if (opening) elManualInput.focus();
  });

  elBtnManualInspect.addEventListener('click', async () => {
    const url = elManualInput.value.trim();
    elManualResult.classList.add('hidden');
    elManualResult.innerHTML = '';
    elManualStatus.className = 'manual-status';

    if (!url) {
      elManualStatus.textContent = 'Please paste a media URL first.';
      elManualStatus.classList.add('error');
      return;
    }

    elManualStatus.textContent = 'Inspecting URL...';
    const res = await sendMsg({ type: 'INSPECT_MANUAL_URL', url });
    if (!res || !res.ok) {
      elManualStatus.textContent = (res && res.error) || 'Could not inspect URL.';
      elManualStatus.classList.add('error');
      return;
    }

    elManualStatus.textContent = 'Media ready:';
    elManualResult.appendChild(createMediaCard(res.item, { isManual: true }));
    elManualResult.classList.remove('hidden');
  });

  elManualInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') elBtnManualInspect.click();
  });

  elBtnRescan.addEventListener('click', async () => {
    if (activeTabId >= 0 && isSankakuTab) {
      chrome.tabs.sendMessage(activeTabId, { type: 'TRIGGER_RESCAN' }).catch(() => {});
    }
    setTimeout(() => loadTabData(), 250);
  });

  elBtnClear.addEventListener('click', async () => {
    if (activeTabId >= 0) {
      await sendMsg({ type: 'CLEAR_TAB_MEDIA', tabId: activeTabId });
      allItems = [];
      render();
    }
  });

  elBtnDownloadAll.addEventListener('click', async () => {
    const visible = getFilteredItems();
    elBtnDownloadAll.disabled = true;
    for (let i = 0; i < visible.length; i++) {
      await triggerDownload(visible[i]);
      if (i < visible.length - 1) {
        await new Promise((r) => setTimeout(r, 320));
      }
    }
    elBtnDownloadAll.disabled = false;
  });

  elOptSubfolder.addEventListener('input', () => {
    updateFilenamePreview();
    persistSettingsFromUI();
  });
  elOptTemplate.addEventListener('change', persistSettingsFromUI);
  elOptFloating.addEventListener('change', persistSettingsFromUI);
  elOptHidePreviews.addEventListener('change', persistSettingsFromUI);
  elOptSaveAs.addEventListener('change', persistSettingsFromUI);
  elOptClearNav.addEventListener('change', persistSettingsFromUI);

  if (elBtnResetDismissed) {
    elBtnResetDismissed.addEventListener('click', async () => {
      await chrome.storage.local.remove(['hudDismissedUrls', 'hudDismissedMediaKeys']);
      if (activeTabId >= 0 && isSankakuTab) {
        chrome.tabs.sendMessage(activeTabId, { type: 'RESET_DISMISSED_HUD' }).catch(() => {});
      }
      elResetDismissedStatus.textContent = 'Reset ✓';
      setTimeout(() => {
        elResetDismissedStatus.textContent = '';
      }, 1600);
    });
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (!message || !message.type) return;

    if (message.type === 'MEDIA_UPDATED' && message.tabId === activeTabId && message.item) {
      const idx = allItems.findIndex((i) => i.key === message.item.key);
      if (idx >= 0) {
        allItems[idx] = message.item;
      } else {
        allItems.unshift(message.item);
      }
      allItems = U.sortMediaItems(allItems, pageContext.postId, pageContext.pageUrl);
      render();
    } else if (message.type === 'MEDIA_CLEARED' && message.tabId === activeTabId) {
      allItems = [];
      render();
    } else if (message.type === 'DOWNLOAD_STATE' && message.download) {
      downloadStates[message.download.mediaKey] = message.download;
      render();
    }
  });

  loadTabData();
})();
