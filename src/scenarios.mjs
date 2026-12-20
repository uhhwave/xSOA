// Page-context helpers installed into Spotify's renderer before benchmarking.

export const SCENARIO_SOURCE = `
window.__xsoaScenarios = (() => {
  window.__xsoaBenchLongTasks = [];
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        window.__xsoaBenchLongTasks.push({ start: Math.round(e.startTime), duration: Math.round(e.duration) });
      }
    }).observe({ entryTypes: ['longtask'] });
  } catch (e) {}

  const now = () => performance.now();
  const find = (sels) => {
    for (const s of sels) {
      try { const el = document.querySelector(s); if (el) return { el, selector: s }; } catch (e) {}
    }
    return null;
  };
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const findVisible = (sels) => {
    for (const s of sels) {
      try {
        for (const el of document.querySelectorAll(s)) if (visible(el)) return { el, selector: s };
      } catch (e) {}
    }
    return null;
  };
  const click = async (sels, label) => {
    const t = now();
    const f = findVisible(sels) ?? find(sels);
    if (!f) return { label, ok: false, ms: Math.round(now() - t), reason: 'no element' };
    f.el.click();
    return { label, ok: true, selector: f.selector, ms: Math.round(now() - t) };
  };
  const waitFor = async (sels, timeout = 15000) => {
    const t = now();
    const deadline = t + timeout;
    while (now() < deadline) {
      const f = findVisible(sels);
      if (f) return { ok: true, selector: f.selector, ms: Math.round(now() - t) };
      await new Promise((r) => setTimeout(r, 60));
    }
    return { ok: false, ms: Math.round(now() - t) };
  };
  const type = async (sels, text) => {
    const t = now();
    const f = findVisible(sels);
    if (!f) return { ok: false, ms: Math.round(now() - t), reason: 'no input' };
    f.el.focus();
    try { document.execCommand('insertText', false, text); }
    catch (e) {
      const setter = Object.getOwnPropertyDescriptor(f.el.constructor.prototype, 'value')?.set;
      setter?.call(f.el, text);
      f.el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return { ok: true, selector: f.selector, ms: Math.round(now() - t) };
  };

  const HOME = ['a[href="#home"]', '[aria-label*="Home" i]', '[data-testid*="home" i]'];
  const SEARCH_NAV = ['a[href="#search"]', '[aria-label*="Search" i]', '[data-testid*="search" i]'];
  const LIBRARY = ['[aria-label="Open Your Library"]', 'a[href="#collection"]'];
  const SEARCH_INPUT = ['input.main-topBar-searchBar', 'input[class*="searchBar" i]', '[role="combobox"]', 'input[type="text"]', 'input[placeholder*="Search" i]'];
  const HOME_PAGE = ['[data-testid="home-page"]', '#main-view [data-testid*="home" i]'];
  const LIBRARY_PAGE = ['[data-testid="playlist-page"]', '[data-testid*="library" i]', '#main-view [data-testid*="collection" i]'];
  const RESULTS = ['[data-testid*="search-results" i]', '[data-testid="search-page"] [role="list"]', '[data-testid*="search-result" i]'];
  const PLAYLIST_LINK = ['a[href^="/playlist/"]', 'a[href^="/album/"]'];
  const PLAYLIST_PAGE = ['[data-testid="playlist-page"]', '[data-testid="album-page"]', '[data-testid*="playlist" i] [role="row"]'];

  const dismiss = async () => {
    const t = now();
    for (let i = 0; i < 5; i++) {
      const modal = document.querySelector('[data-testid="language-selection-modal"]');
      if (!modal) break;
      const close = modal.querySelector('[data-testid="close-button"]');
      if (close) close.click();
      modal.remove();
      await new Promise((r) => setTimeout(r, 80));
    }
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await new Promise((r) => setTimeout(r, 120));
    return { label: 'dismiss modal', ok: true, ms: Math.round(now() - t) };
  };
  const wait = async (label, sels, timeout) => ({ label, ...(await waitFor(sels, timeout)) });

  const run = async (name) => {
    window.__xsoaBenchLongTasks = [];
    const steps = [];
    const t0 = now();
    steps.push(await dismiss());
    if (name === 'nav') {
      steps.push(await click(HOME, 'click Home'));
      steps.push(await wait('home rendered', HOME_PAGE, 15000));
      steps.push(await click(SEARCH_NAV, 'click Search'));
      steps.push(await wait('search input ready', SEARCH_INPUT, 15000));
      steps.push(await click(HOME, 'click Home again'));
      steps.push(await wait('home rendered again', HOME_PAGE, 15000));
      steps.push(await click(PLAYLIST_LINK, 'open playlist/album'));
      steps.push(await wait('playlist rendered', PLAYLIST_PAGE, 15000));
      steps.push(await click(HOME, 'back Home'));
      steps.push(await wait('home rendered final', HOME_PAGE, 15000));
    } else if (name === 'search') {
      steps.push(await click(SEARCH_NAV, 'open Search'));
      steps.push(await wait('search input ready', SEARCH_INPUT, 15000));
      steps.push(await type(SEARCH_INPUT, 'lofi beats'));
      await new Promise((r) => setTimeout(r, 700));
      steps.push({ label: 'results settle', ok: true, ms: 700 });
    } else if (name === 'playlist') {
      steps.push(await click(PLAYLIST_LINK, 'open first playlist/album'));
      steps.push(await wait('playlist rendered', PLAYLIST_PAGE, 15000));
      steps.push(await click(HOME, 'back Home'));
      steps.push(await wait('home rendered', HOME_PAGE, 15000));
    } else {
      throw new Error('Unknown scenario: ' + name);
    }
    const longTasks = window.__xsoaBenchLongTasks.slice();
    return {
      name,
      total: Math.round(now() - t0),
      steps,
      longTasks,
      maxLongTask: longTasks.reduce((m, x) => Math.max(m, x.duration), 0),
      longTaskCount: longTasks.length,
    };
  };

  return { run, find, click, waitFor, type, HOME, SEARCH_NAV, LIBRARY, SEARCH_INPUT, RESULTS };
})();
`;
