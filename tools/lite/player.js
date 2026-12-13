
(function () {
  const gameCdns = __GAME_CDNS__;
  const cdnReady = window.CaesiumCdn ? window.CaesiumCdn.ready : Promise.resolve();
  const proxyGames = __PROXY_GAMES__;

  function cdnUrl(url) {
    return window.CaesiumCdn ? window.CaesiumCdn.url(url) : url;
  }

  
  const modalNames = ['credits', 'changelog', 'settings', 'dmca'];
  let lastFocused = null;

  function openModal(backdrop, closeBtn) {
    lastFocused = document.activeElement;
    backdrop.setAttribute('data-open', '');
    document.body.setAttribute('data-locked', '');
    closeBtn.focus();
  }

  function closeModal(backdrop) {
    backdrop.removeAttribute('data-open');
    if (!player.hasAttribute('data-open')
        && !document.querySelector('.modal-backdrop[data-open]')) {
      document.body.removeAttribute('data-locked');
    }
    if (lastFocused) lastFocused.focus();
  }

  function closeAnyModal() {
    const open = document.querySelector('.modal-backdrop[data-open]');
    if (open) {
      const closeBtn = open.querySelector('.modal-close');
      if (closeBtn) closeBtn.click();
      else closeModal(open);
      return true;
    }
    return false;
  }

  modalNames.forEach(name => {
    const backdrop = document.getElementById(`${name}-modal`);
    const modalClose = document.getElementById(`${name}-close`);
    if (!backdrop || !modalClose) return;
    document.querySelectorAll(`[data-opens-${name}]`).forEach(el => {
      el.addEventListener('click', event => {
        event.preventDefault();
        openModal(backdrop, modalClose);
      });
    });
    modalClose.addEventListener('click', () => closeModal(backdrop));
    backdrop.addEventListener('click', event => {
      if (event.target === backdrop) closeModal(backdrop);
    });
  });

  
  const player = document.getElementById('game-player');
  let frame = document.getElementById('gameframe');
  const exit = document.getElementById('player-exit');
  const tabs = document.getElementById('tabs');
  const handle = document.getElementById('tabs-handle');
  const actions = document.getElementById('tab-actions');
  const fullscreenBtn = document.getElementById('action-fullscreen');
  const downloadBtn = document.getElementById('action-download');
  const reloadBtn = document.getElementById('action-reload');

  
  let currentHtml = null;
  let currentPageUrl = null;
  let currentId = null;
  let currentCdn = null;
  let currentName = null;
  let abortController = null;

  function isProxyGame() {
    return currentCdn === 'html' && proxyGames.includes(currentId);
  }

  function rewriteCdnUrls(html) {
    return html
      .replace(/((?:src|href|action|data-[\w-]+)\s*=\s*)(["'])([^"']+)\2/g, function (match, prefix, quote, url) {
        const fixed = cdnUrl(url);
        return fixed === url ? match : `${prefix}${quote}${fixed}${quote}`;
      })
      .replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/g, function (match, quote, url) {
        const fixed = cdnUrl(url);
        return fixed === url ? match : `url(${quote}${fixed}${quote})`;
      });
  }

  function rewriteAbsolutePaths(html, cdnOrigin) {
    return html
      .replace(/((?:src|href|action|data-[\w-]+)\s*=\s*)(["'])\/(?!\/)/g, `$1$2${cdnOrigin}/`)
      .replace(/url\(\s*(["']?)\/(?!\/)/g, `url($1${cdnOrigin}/`);
  }

  function prepareHtml(html, baseHref) {
    const cdnOrigin = new URL(baseHref).origin;
    const forcedStyles = `
    <style>
      html, body { margin: 0 !important; padding: 0 !important; width: 100% !important; height: 100% !important; overflow: auto !important; }
      body > * { max-width: 100% !important; }
    </style>`;
    const pageGuard = `<script>
    (function() {
      var orig = { rs: history.replaceState, ps: history.pushState };
      var pageOrigin = ${JSON.stringify(cdnOrigin)};
      history.replaceState = function() {
        try { return orig.rs.apply(history, arguments); } catch(e) {}
      };
      history.pushState = function() {
        try { return orig.ps.apply(history, arguments); } catch(e) {}
      };
      var canNavigate = false;
      try {
        canNavigate = window.parent && window.parent !== window && typeof window.parent.navigateFrame === 'function';
      } catch (e) {}
      if (canNavigate && window.navigation && navigation.addEventListener) {
        navigation.addEventListener('navigate', function(event) {
          if (!event.cancelable || event.hashChange || event.downloadRequest) return;
          if (event.destination.sameDocument) return;
          var url;
          try { url = new URL(event.destination.url); } catch (e) { return; }
          if (!/^https?:$/.test(url.protocol) || url.origin !== pageOrigin) return;
          event.preventDefault();
          try { window.parent.navigateFrame(url.href); } catch (e) {}
        });
      }
    })();
  <\/script>`;
    // Single-file proxy exports already assign distinct primary and backup CDN hosts.
    const modified = rewriteAbsolutePaths(isProxyGame() ? html : rewriteCdnUrls(html), cdnOrigin);
    const hasBaseHref = /<base\b[^>]*\bhref[\s=]/i.test(modified);
    const injection = `${hasBaseHref ? '' : `<base href="${baseHref}">`}${pageGuard}${forcedStyles}`;
    const headMatch = (isProxyGame() && /<base\b[^>]*>/i.exec(modified)) || /<head\b[^>]*>/i.exec(modified);
    if (headMatch) {
      const index = headMatch.index + headMatch[0].length;
      return modified.slice(0, index) + injection + modified.slice(index);
    }
    const htmlMatch = /<html\b[^>]*>/i.exec(modified);
    if (htmlMatch) {
      const index = htmlMatch.index + htmlMatch[0].length;
      return modified.slice(0, index) + injection + modified.slice(index);
    }
    return injection + modified;
  }

  function writeToFrame(html) {
    const newFrame = frame.cloneNode(false);
    newFrame.removeAttribute('srcdoc');
    frame.replaceWith(newFrame);
    frame = newFrame;

    newFrame.addEventListener('load', () => {
      interceptFrameNavigation(newFrame.contentDocument);
    }, { once: true });
    newFrame.srcdoc = html;
  }

  function interceptFrameNavigation(doc) {
    doc.addEventListener('click', event => {
      if (event.defaultPrevented || event.button !== 0 ||
          event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;

      const anchor = event.target && event.target.closest ? event.target.closest('a[href]') : null;
      if (!anchor) return;
      if (anchor.target && anchor.target !== '_self') return;
      if (anchor.hasAttribute('download')) return;

      const href = anchor.getAttribute('href');
      if (!href || href.startsWith('#')) return;

      let url;
      try {
        url = new URL(anchor.href, doc.baseURI);
      } catch (err) {
        return;
      }

      if (!/^https?:$/.test(url.protocol)) return;
      if (!currentPageUrl || url.origin !== new URL(currentPageUrl).origin) return;
      if (!url.pathname.endsWith('/') && !/\.html?$/i.test(url.pathname)) return;

      event.preventDefault();
      navigateFrame(url.href);
    }, true);
  }

  function navigateFrame(pageUrl) {
    pageUrl = cdnUrl(pageUrl);
    if (pageUrl === currentPageUrl) return;

    let url = new URL(pageUrl);
    url.searchParams.set('time', Date.now());

    loadPage(url.href).catch(err => {
      if (err.name === 'AbortError') return;
      console.error('Loading error:', err);
      currentHtml = null;
      downloadBtn.disabled = true;
      writeToFrame(message('Game Load Failed', `${url.href} &mdash; ${err.message}`));
    });
  }

  // The injected page guard calls this through window.parent.
  window.navigateFrame = navigateFrame;

  function message(title, detail) {
    return `<html><body style="margin:0;padding:20px;font-family:sans-serif;color:#fff;background:#111;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;text-align:center;">
        <h2 style="color:#cba6f7;">${title}</h2>
        <p style="color:#666;">${detail}</p>
      </body></html>`;
  }

  function loadingPage() {
    return '<html><body style="margin:0;padding:20px;font-family:sans-serif;color:#fff;background:#111;display:flex;align-items:center;justify-content:center;height:100vh;">loading..</body></html>';
  }

  function openPlayer() {
    player.setAttribute('data-open', '');
    document.body.setAttribute('data-locked', '');
    exit.focus();
  }

  function closePlayer() {
    setTabsOpen(false);
    if (isFullscreen()) exitFullscreen();
    player.removeAttribute('data-open');
    if (!document.querySelector('.modal-backdrop[data-open]')) document.body.removeAttribute('data-locked');
    if (abortController) abortController.abort();
    abortController = null;
    currentHtml = null;
    currentPageUrl = null;
    currentId = null;
    currentCdn = null;
    currentName = null;
    downloadBtn.disabled = true;
    writeToFrame('<html><body style="background:#11111b"></body></html>');
  }

  function stopFrame() {
    try {
      if (frame.contentWindow && frame.contentWindow.stop) {
        frame.contentWindow.stop();
      }
    } catch (err) {
      console.error('Failed to stop frame:', err);
    }
  }

  async function requestPage(url, signal) {
    const primary = 'https://cdn.jsdelivr.net/';
    if (isProxyGame() && url.startsWith(primary + 'gh/isoscelesstudy/main@')) {
      try {
        const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]) });
        if (response.ok) return { url, response };
      } catch (err) {
        if (signal.aborted) throw err;
      }
      url = url.replace(primary, 'https://fastly.jsdelivr.net/');
    } else if (window.CaesiumCdn) {
      return window.CaesiumCdn.load(url, { signal });
    }
    return { url, response: await fetch(url, { signal }) };
  }

  function loadPage(pageUrl) {
    pageUrl = cdnUrl(pageUrl);
    stopFrame();
    if (abortController) abortController.abort();
    abortController = new AbortController();

    currentPageUrl = pageUrl;
    currentHtml = null;
    downloadBtn.disabled = true;

    return requestPage(pageUrl, abortController.signal)
      .then(result => {
        if (!result.response.ok) throw new Error(`Could not find game at ${result.url}`);
        const resolvedUrl = result.url;
        currentPageUrl = resolvedUrl;
        return result.response.text().then(html => {
          const baseHref = resolvedUrl.substring(0, resolvedUrl.lastIndexOf('/') + 1);
          currentHtml = prepareHtml(html, baseHref);
          writeToFrame(currentHtml);
          downloadBtn.disabled = false;
        });
      });
  }

  async function loadGame(id, cdn, name) {
    currentId = id;
    currentCdn = cdn;
    currentName = name;
    currentHtml = null;
    downloadBtn.disabled = true;
    openPlayer();
    writeToFrame(loadingPage());

    await cdnReady;

    const proxyRelease = __PROXY_RELEASE__;
    const baseUrl = cdnUrl(isProxyGame() ? proxyRelease : gameCdns[cdn] || gameCdns.main);
    const pageUrl = `${baseUrl}/${id}/index.html?time=${Date.now()}`;

    try {
      await loadPage(pageUrl);
    } catch (err) {
      if (err.name === 'AbortError') return;
      console.error('Loading error:', err);
      writeToFrame(message('Game Load Failed', `${id} &mdash; ${err.message}`));
    }
  }

  
  function setTabsOpen(open) {
    tabs.classList.toggle('open', open);
    actions.inert = !open;
    handle.setAttribute('aria-expanded', String(open));
    handle.setAttribute('aria-label', open ? 'Close actions' : 'Open actions');
  }

  const labelTimers = new Map();

  function setLabel(button, text) {
    button.querySelector('.tab-action-label').textContent = text;
  }

  
  function flashLabel(button, text, original) {
    setLabel(button, text);
    clearTimeout(labelTimers.get(button));
    labelTimers.set(button, setTimeout(() => setLabel(button, original), 1500));
  }

  function isFullscreen() {
    return Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  }

  function exitFullscreen() {
    const leave = document.exitFullscreen || document.webkitExitFullscreen;
    if (leave) leave.call(document);
  }

  
  function requestFullscreen() {
    const enter = player.requestFullscreen || player.webkitRequestFullscreen;
    if (!enter) return Promise.reject(new Error('not supported by this browser'));
    try {
      return Promise.resolve(enter.call(player));
    } catch (err) {
      return Promise.reject(err);
    }
  }

  function toggleFullscreen() {
    if (isFullscreen()) {
      exitFullscreen();
      setTabsOpen(false);
      return;
    }

    requestFullscreen()
      .then(() => setTabsOpen(false))
      .catch(err => {
        console.error('Fullscreen failed:', err);
        flashLabel(fullscreenBtn, 'fullscreen blocked', 'fullscreen');
      });
  }

  function downloadHtml() {
    if (!currentHtml) return;
    const blob = new Blob([currentHtml], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${(currentId || 'game').replace(/[^a-z0-9._-]/gi, '-')}.html`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function syncFullscreenLabel() {
    const active = isFullscreen();
    fullscreenBtn.classList.toggle('active', active);
    setLabel(fullscreenBtn, active ? 'exit fullscreen' : 'fullscreen');
  }

  handle.addEventListener('click', () => setTabsOpen(!tabs.classList.contains('open')));
  fullscreenBtn.addEventListener('click', toggleFullscreen);
  downloadBtn.addEventListener('click', downloadHtml);
  reloadBtn.addEventListener('click', () => {
    if (currentPageUrl) {
      loadPage(currentPageUrl).catch(err => {
        if (err.name === 'AbortError') return;
        console.error('Loading error:', err);
        currentHtml = null;
        downloadBtn.disabled = true;
        writeToFrame(message('Game Load Failed', `${currentPageUrl} &mdash; ${err.message}`));
      });
    } else if (currentId) {
      loadGame(currentId, currentCdn, currentName);
    }
    setTabsOpen(false);
  });

  document.addEventListener('fullscreenchange', syncFullscreenLabel);
  document.addEventListener('webkitfullscreenchange', syncFullscreenLabel);

  exit.addEventListener('click', closePlayer);

  
  document.addEventListener('click', event => {
    const card = event.target.closest ? event.target.closest('a.game-card') : null;
    if (!card) return;
    const query = (card.getAttribute('href') || '').match(/iframe\.html\?(.*)$/);
    if (!query) return;
    const qs = new URLSearchParams(query[1].replace(/&amp;/g, '&'));
    const id = qs.get('id');
    const cdn = qs.get('cdn') || 'main';
    if (!id) return;
    event.preventDefault();
    loadGame(id, cdn, card.dataset.name);
  });

  
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if (tabs.classList.contains('open')) setTabsOpen(false);
    else if (player.hasAttribute('data-open')) closePlayer();
    else closeAnyModal();
  });
}());
