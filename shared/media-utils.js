(function (root) {
  'use strict';

  const DEFAULT_SETTINGS = {
    subfolder: 'Sankaku DL',
    filenameTemplate: '{postId}_{hash8}',
    saveAs: false,
    showFloatingButton: true,
    hidePreviews: true,
    clearOnNavigate: false
  };

  const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'mkv', 'm4v']);
  const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'avif', 'bmp']);
  const GIF_EXTS = new Set(['gif']);

  const MIME_TO_EXT = {
    'video/mp4': 'mp4',
    'video/webm': 'webm',
    'video/quicktime': 'mov',
    'video/x-matroska': 'mkv',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/avif': 'avif'
  };

  const IGNORED_PATH_PATTERNS = [
    /\/assets\//i,
    /\/static\//i,
    /\/favicon/i,
    /\/icons?\//i,
    /\/avatars?\//i,
    /\/banners?\//i,
    /\/stickers?\//i,
    /\/badges?\//i,
    /\/ads?\//i,
    /\/_next\//i,
    /\/webpack/i,
    /\/emojis?\//i,
    /logo/i
  ];

  function isSankakuHost(hostname) {
    if (!hostname) return false;
    const h = hostname.toLowerCase();
    return (
      h === 'sankakucomplex.com' ||
      h.endsWith('.sankakucomplex.com') ||
      h === 'sankaku.app' ||
      h.endsWith('.sankaku.app') ||
      h === 'sankakuapi.com' ||
      h.endsWith('.sankakuapi.com')
    );
  }

  function isLikelyCdnHost(hostname) {
    if (!hostname) return false;
    const h = hostname.toLowerCase();
    return (
      /^(v|s|c|cs|is|is2|m|media|cdn|files)\d*\.sankakucomplex\.com$/i.test(h) ||
      /^(v|s|c|cs|is|media|cdn)\d*\.sankaku\.app$/i.test(h)
    );
  }

  function extractExtFromPath(pathname) {
    const clean = (pathname || '').split('/').pop() || '';
    const match = clean.match(/\.([a-z0-9]{2,5})$/i);
    return match ? match[1].toLowerCase() : '';
  }

  function extractExtFromMime(contentType) {
    if (!contentType) return '';
    const base = contentType.split(';')[0].trim().toLowerCase();
    return MIME_TO_EXT[base] || '';
  }

  function extractHashFromPath(pathname) {
    const filename = (pathname || '').split('/').pop() || '';
    const match = filename.match(/(?:^|[-_])([a-f0-9]{32})(?:\.|$)/i);
    return match ? match[1].toLowerCase() : '';
  }

  function classifyMediaType(ext, contentType) {
    const mime = (contentType || '').toLowerCase();
    if (VIDEO_EXTS.has(ext) || mime.startsWith('video/')) return 'video';
    if (GIF_EXTS.has(ext) || mime === 'image/gif') return 'gif';
    if (IMAGE_EXTS.has(ext) || mime.startsWith('image/')) return 'image';
    return null;
  }

  function parseExpiryMs(urlObj) {
    const raw = urlObj.searchParams.get('expires') || urlObj.searchParams.get('e');
    if (!raw) return null;
    const num = Number(raw);
    if (!Number.isFinite(num) || num <= 0) return null;
    return num > 1e12 ? num : num * 1000;
  }

  function parseMediaUrl(rawUrl, contentType) {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    if (rawUrl.startsWith('data:') || rawUrl.startsWith('blob:')) return null;

    let urlObj;
    try {
      urlObj = new URL(rawUrl);
    } catch {
      return null;
    }

    if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') return null;
    if (!isSankakuHost(urlObj.hostname)) return null;

    const pathname = urlObj.pathname || '';
    if (IGNORED_PATH_PATTERNS.some((rx) => rx.test(pathname))) return null;

    // exclude SVG & icon responses (no need)
    const lowerMime = (contentType || '').split(';')[0].trim().toLowerCase();
    if (lowerMime === 'image/svg+xml' || lowerMime === 'image/x-icon' || lowerMime === 'image/vnd.microsoft.icon') {
      return null;
    }

    let ext = extractExtFromPath(pathname);
    if (ext === 'svg' || ext === 'ico' || ext === 'js' || ext === 'css' || ext === 'json' || ext === 'html') {
      return null;
    }
    if (!ext) {
      ext = extractExtFromMime(contentType);
    }

    const mediaType = classifyMediaType(ext, contentType);
    if (!mediaType) return null;

    // require either `/data/` path, CDN host, or video type
    const hasDataPath = /\/data\//i.test(pathname);
    const cdnHost = isLikelyCdnHost(urlObj.hostname);
    if (!hasDataPath && !cdnHost && mediaType !== 'video') {
      return null;
    }

    const filename = pathname.split('/').pop() || '';
    let variant = 'original';
    if (/\/preview\//i.test(pathname) || /^preview[-_]/i.test(filename)) {
      variant = 'preview';
    } else if (/\/sample\//i.test(pathname) || /^sample[-_]/i.test(filename)) {
      variant = 'sample';
    }

    const hash = extractHashFromPath(pathname);
    const normalizedExt = ext === 'jpeg' ? 'jpg' : ext || (mediaType === 'video' ? 'mp4' : 'jpg');
    const key = hash
      ? `${variant}:${hash}:${normalizedExt}`
      : `${variant}:${urlObj.hostname}${pathname}`;

    return {
      key,
      url: rawUrl,
      host: urlObj.hostname,
      pathname,
      originalFilename: filename || `media.${normalizedExt}`,
      hash,
      ext: normalizedExt,
      mediaType,
      variant,
      expiresAt: parseExpiryMs(urlObj),
      contentType: lowerMime || null
    };
  }

  function extractPostId(pageUrl) {
    if (!pageUrl || typeof pageUrl !== 'string') return '';
    try {
      const u = new URL(pageUrl);
      const showParam = u.searchParams.get('show') || u.searchParams.get('post');
      if (showParam && /^[a-zA-Z0-9_-]{3,40}$/.test(showParam)) {
        return showParam;
      }

      // path patterns (settings): /posts/12345, /tr/posts/abc123, /post/show/12345
      const pathMatch = u.pathname.match(/\/(?:posts|post\/show)\/([a-zA-Z0-9_-]{3,40})(?:\/|$)/i);
      if (pathMatch) {
        return pathMatch[1];
      }
    } catch {
      return '';
    }
    return '';
  }

  function parseTotalSizeFromHeaders(headers, statusCode) {
    if (!Array.isArray(headers)) return null;
    let contentLength = null;
    let contentRangeTotal = null;

    for (const h of headers) {
      if (!h || !h.name) continue;
      const name = h.name.toLowerCase();
      const val = String(h.value || '').trim();
      if (name === 'content-range') {
        const match = val.match(/\/(\d+)\s*$/);
        if (match) {
          const parsed = Number(match[1]);
          if (Number.isFinite(parsed) && parsed > 0) {
            contentRangeTotal = parsed;
          }
        }
      } else if (name === 'content-length') {
        const parsed = Number(val);
        if (Number.isFinite(parsed) && parsed > 0) {
          contentLength = parsed;
        }
      }
    }

    if (contentRangeTotal) return contentRangeTotal;
    if (statusCode === 206) return null; 
    return contentLength;
  }

  function getHeaderValue(headers, headerName) {
    if (!Array.isArray(headers)) return '';
    const target = headerName.toLowerCase();
    for (const h of headers) {
      if (h && h.name && h.name.toLowerCase() === target) {
        return String(h.value || '').trim();
      }
    }
    return '';
  }

  function sanitizeFilenamePart(str) {
    if (!str) return '';
    return String(str)
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
      .replace(/\s+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^[._-]+|[._-]+$/g, '')
      .slice(0, 80);
  }

  function sanitizeSubfolder(folder) {
    if (!folder) return '';
    return String(folder)
      .split(/[\\/]/)
      .map((seg) =>
        String(seg)
          .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
          .replace(/\s+/g, ' ')
          .replace(/^[. ]+|[. ]+$/g, '')
          .slice(0, 80)
      )
      .filter((seg) => seg && seg !== '.' && seg !== '..')
      .join('/');
  }

  function buildFilename(item, settings) {
    const cfg = Object.assign({}, DEFAULT_SETTINGS, settings || {});
    const ext = sanitizeFilenamePart(item.ext || 'mp4') || 'mp4';
    const postId = sanitizeFilenamePart(item.postId || '');
    const artist = sanitizeFilenamePart(item.artist || '');
    const hash = sanitizeFilenamePart(item.hash || '');
    const hash8 = hash ? hash.slice(0, 8) : '';
    const res = item.width && item.height ? `${item.width}x${item.height}` : '';
    const variantTag = item.variant && item.variant !== 'original' ? item.variant : '';

    const template = cfg.filenameTemplate || '{postId}_{hash8}';
    let base = template
      .replace(/\{postId\}/g, postId)
      .replace(/\{artist\}/g, artist)
      .replace(/\{hash8\}/g, hash8)
      .replace(/\{hash\}/g, hash)
      .replace(/\{res\}/g, res);

    base = sanitizeFilenamePart(base);
    if (!base) {
      base = sanitizeFilenamePart(postId || hash || (item.originalFilename || '').replace(/\.[^.]+$/, '') || `sankaku_${Date.now()}`);
    }
    if (variantTag && !base.toLowerCase().includes(variantTag)) {
      base = `${base}_${variantTag}`;
    }

    const fileOnly = `${base}.${ext}`;
    const folder = sanitizeSubfolder(cfg.subfolder);
    return folder ? `${folder}/${fileOnly}` : fileOnly;
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '';
    const units = ['B', 'KB', 'MB', 'GB'];
    let val = bytes;
    let idx = 0;
    while (val >= 1024 && idx < units.length - 1) {
      val /= 1024;
      idx++;
    }
    return `${val >= 100 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
  }

  function formatDuration(seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return '';
    const total = Math.round(seconds);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const ss = String(s).padStart(2, '0');
    if (h > 0) {
      return `${h}:${String(m).padStart(2, '0')}:${ss}`;
    }
    return `${m}:${ss}`;
  }

  function formatResolution(width, height) {
    if (!width || !height || width <= 0 || height <= 0) return '';
    return `${Math.round(width)}×${Math.round(height)}`;
  }

  function isUrlExpired(expiresAt) {
    if (!expiresAt) return false;
    return Date.now() > expiresAt - 5000;
  }

  function sortMediaItems(items, currentPostId, currentPageUrl) {
    const variantScore = { original: 3, sample: 2, preview: 1 };
    const typeScore = { video: 3, gif: 2, image: 1 };

    return [...items].sort((a, b) => {
      const aCurrent =
        (currentPostId && a.postId === currentPostId) ||
        (currentPageUrl && a.pageUrl === currentPageUrl)
          ? 1
          : 0;
      const bCurrent =
        (currentPostId && b.postId === currentPostId) ||
        (currentPageUrl && b.pageUrl === currentPageUrl)
          ? 1
          : 0;
      if (aCurrent !== bCurrent) return bCurrent - aCurrent;

      const aVar = variantScore[a.variant] || 0;
      const bVar = variantScore[b.variant] || 0;
      if (aVar !== bVar) return bVar - aVar;

      const aType = typeScore[a.mediaType] || 0;
      const bType = typeScore[b.mediaType] || 0;
      if (aType !== bType) return bType - aType;

      return (b.lastSeenAt || 0) - (a.lastSeenAt || 0);
    });
  }

  root.SankakuMediaUtils = {
    DEFAULT_SETTINGS,
    isSankakuHost,
    parseMediaUrl,
    extractPostId,
    parseTotalSizeFromHeaders,
    getHeaderValue,
    sanitizeFilenamePart,
    sanitizeSubfolder,
    buildFilename,
    formatBytes,
    formatDuration,
    formatResolution,
    isUrlExpired,
    sortMediaItems
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
