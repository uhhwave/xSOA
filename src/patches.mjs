import { readFile, writeFile, mkdir, rm, readdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';

const BACKUP_DIR = join(process.cwd(), '.xsoa-backup');
const STATE_FILE = join(BACKUP_DIR, 'state.json');

const RUNTIME_SOURCE = readFileSync(new URL('./runtime/xsoa-runtime.js', import.meta.url), 'utf8');

const START = '<!-- xsoa:start -->';
const END = '<!-- xsoa:end -->';

function withMarkers(code) {
  return `${START}\n${code}\n${END}`;
}

export const PATCHES = [
  {
    id: 'runtime-shim',
    description:
      'Inject the xSOA runtime (global rAF pacing with focus/battery smart pacing, console filter with dedupe, telemetry upload stub, hidden GC, away CSS animation pause, ResizeObserver coalescing, scroll no-ops, GPU hint, preconnect, safe CSS, observer-driven image downscale/loading hints, long-task + LoAF observers, live HUD) before Spotify boots',
    risk: 'low',
    enabledByDefault: true,
    target: 'index.html',
    transform(content) {
      if (content.includes('xsoa-runtime.js')) return null;
      if (!content.includes('<head>')) return null;
      return {
        content: content.replace('<head>', `<head><script src='xsoa-runtime.js'></script>`),
        extraFiles: { 'xsoa-runtime.js': RUNTIME_SOURCE },
      };
    },
  },
  {
    id: 'lazy-marketplace-extension',
    description: 'Defer Marketplace extension script until the page is idle (keeps the mod, loads it later)',
    risk: 'low',
    enabledByDefault: true,
    target: 'index.html',
    transform(content) {
      const tag = `<script defer src='extensions/marketplace/extension.js'></script>`;
      if (!content.includes(tag)) return null;
      const loader = withMarkers(`<script>
window.addEventListener('load', function () {
  function inject() {
    if (document.querySelector('script[data-xsoa-marketplace]')) return;
    var s = document.createElement('script');
    s.src = 'extensions/marketplace/extension.js';
    s.dataset.xsoaMarketplace = '1';
    document.body.appendChild(s);
  }
  if (window.requestIdleCallback) requestIdleCallback(inject, { timeout: 1200 });
  else setTimeout(inject, 250);
});
</script>`);
      return { content: content.replace(tag, loader) };
    },
  },
  {
    id: 'disable-ubi-observer',
    description: 'Stop the UBI highlight MutationObserver from rescanning the React tree on every DOM change',
    risk: 'medium',
    enabledByDefault: true,
    target: 'ubi-highlighting.js',
    transform(content) {
      const pattern = /startObserver\(\)\{[\s\S]*?\}stopObserver\(\)\{/;
      if (!pattern.test(content)) return null;
      return { content: content.replace(pattern, 'startObserver(){}stopObserver(){') };
    },
  },
  {
    id: 'disable-ubi-impression-polling',
    description: 'Stop UBI impression tracking: no 1s visibility poll, no per-element IntersectionObserver or entity maps',
    risk: 'low',
    enabledByDefault: true,
    target: 'xpui-modules.js',
    transform(content) {
      const from =
        'ensurePolling(){this.pollForVisibleElements||(this.pollForVisibleElements=setInterval(()=>{if(0===this._targetToAbsoluteLocation.size){clearInterval(this.pollForVisibleElements),this.pollForVisibleElements=void 0;return}this.checkForElementMeetCriteria()},1e3))}';
      if (!content.includes(from)) return null;
      let next = content.replace(from, 'ensurePolling(){}');
      /* Impression logging and segment timekeepers are already early-returned
         in this build, so observing every card/row only builds maps, closures
         and IntersectionObserver registrations that nobody consumes. Return a
         no-op unsubscribe so React effects still clean up normally. */
      const observePattern = /addToObservableEntities\(e\)\{[\s\S]*?\}flushAndRestartSegments\(\)\{/;
      if (!observePattern.test(next)) return null;
      next = next.replace(observePattern, 'addToObservableEntities(e){return()=>{}}flushAndRestartSegments(){');
      return { content: next };
    },
  },
  {
    id: 'focus-events-not-polling',
    description: 'Replace the 500 ms document.hasFocus() polling loop with focus/blur/visibilitychange listeners',
    risk: 'low',
    enabledByDefault: true,
    target: 'xpui-modules.js',
    transform(content) {
      const from =
        'class r{static listeners=[];static intervalId=null;static previousFocus=!1;static kPollTimeout=500;static reset(){r.listeners=[],r.previousFocus=!1,r.intervalId&&(clearInterval(r.intervalId),r.intervalId=null)}static maybeStartPolling(){null===r.intervalId&&(r.intervalId=setInterval(r.checkFocusState,r.kPollTimeout))}static maybeStopPolling(){r.intervalId&&0===r.listeners.length&&(clearInterval(r.intervalId),r.intervalId=null)}static addFocusListener(e){e.onFocusChanged(document.hasFocus()),r.listeners.push(e),r.maybeStartPolling()}static removeFocusListener(e){r.listeners=r.listeners.filter(t=>t!==e),r.maybeStopPolling()}static checkFocusState=()=>{let e=document.hasFocus();e!==r.previousFocus&&(r.previousFocus=e,r.listeners.forEach(t=>{t.onFocusChanged(e)}))}}class n{listeners;';
      const to =
        'class r{static listeners=[];static intervalId=null;static previousFocus=!1;static onFocusEvent=()=>r.checkFocusState();static stopEvents(){r.intervalId&&(r.intervalId=null,window.removeEventListener("focus",r.onFocusEvent),window.removeEventListener("blur",r.onFocusEvent),document.removeEventListener("visibilitychange",r.onFocusEvent))}static reset(){r.listeners=[],r.previousFocus=!1,r.stopEvents()}static maybeStartPolling(){null===r.intervalId&&(r.intervalId=1,r.previousFocus=document.hasFocus(),window.addEventListener("focus",r.onFocusEvent),window.addEventListener("blur",r.onFocusEvent),document.addEventListener("visibilitychange",r.onFocusEvent),r.checkFocusState())}static maybeStopPolling(){r.intervalId&&0===r.listeners.length&&r.stopEvents()}static addFocusListener(e){e.onFocusChanged(document.hasFocus()),r.listeners.push(e),r.maybeStartPolling()}static removeFocusListener(e){r.listeners=r.listeners.filter(t=>t!==e),r.maybeStopPolling()}static checkFocusState=()=>{let e=document.hasFocus();e!==r.previousFocus&&(r.previousFocus=e,r.listeners.forEach(t=>{t.onFocusChanged(e)}))}}class n{listeners;';
      if (!content.includes(from)) return null;
      return { content: content.replace(from, to) };
    },
  },
  {
    id: 'lottie-pause-offscreen',
    description: 'Pause SVG Lottie animations while offscreen, hidden or unfocused and resume them when visible',
    risk: 'low',
    enabledByDefault: true,
    target: 'lottie-animation.js',
    transform(content) {
      const from =
        'if(!u.current)return()=>{};a.current?.destroy();let e=a.current=o().loadAnimation({...i,container:u.current,renderer:"svg"});return e.addEventListener("complete",r),()=>{e.removeEventListener("complete",r),e.destroy()}';
      const to =
        'if(!u.current)return()=>{};a.current?.destroy();let s=!1!==i.autoplay,e=a.current=o().loadAnimation({...i,autoplay:!1,container:u.current,renderer:"svg"}),v=!0,h=!1,p=!1;' +
        'let f=()=>{if(!e)return;let t=s&&v&&!h&&!document.hidden&&document.hasFocus();if(t===p)return;p=t;try{t?e.play():e.pause()}catch(x){}};' +
        'let m=()=>{h=!0,f(),r()};e.addEventListener("complete",m);' +
        'let y=null;if(typeof IntersectionObserver=="function"){v=!1,y=new IntersectionObserver(t=>{let i=t[t.length-1];v=!!(i&&i.isIntersecting),f()},{threshold:0}),y.observe(u.current)}' +
        'let g=()=>{f()};document.addEventListener("visibilitychange",g),window.addEventListener("focus",g),window.addEventListener("blur",g),f();' +
        'return()=>{y&&y.disconnect(),document.removeEventListener("visibilitychange",g),window.removeEventListener("focus",g),window.removeEventListener("blur",g),e.removeEventListener("complete",m),e.destroy()}';
      if (!content.includes(from)) return null;
      return { content: content.replace(from, to) };
    },
  },
  {
    id: 'strip-telemetry-preconnects',
    description: 'Drop the pixel.spotify.com / pixel-static.spotify.com preconnect hints from index.html',
    risk: 'low',
    enabledByDefault: true,
    target: 'index.html',
    transform(content) {
      const pattern = /<link\b[^>]*href=["']https?:\/\/(?:pixel|pixel-static)\.spotify\.com\/?["'][^>]*>\s*/g;
      if (!pattern.test(content)) return null;
      pattern.lastIndex = 0;
      const next = content.replace(pattern, '');
      if (next === content) return null;
      return { content: next };
    },
  },
  {
    id: 'defer-route-prefetch',
    description: 'Defer the 1 MB bundle of route-chunk prefetch hints until after load and idle',
    risk: 'low',
    enabledByDefault: true,
    target: 'xpui-snapshot.js',
    transform(content) {
      const from =
        'n.O(0,[7207],()=>{[2457,3142,6725,9914,1242,4694,6530,6787,4406,1389,8299,4851,846,1498,1723].map(n.E)},5);';
      if (!content.includes(from)) return null;
      const to =
        'n.O(0,[7207],()=>{var prefetch=function(){[2457,3142,6725,9914,1242,4694,6530,6787,4406,1389,8299,4851,846,1498,1723].map(n.E)};' +
        'if(document.readyState==="complete"&&window.requestIdleCallback)requestIdleCallback(prefetch,{timeout:2500});' +
        'else window.addEventListener("load",function(){if(window.requestIdleCallback)requestIdleCallback(prefetch,{timeout:2500});else setTimeout(prefetch,1200)},{once:true})},5);';
      return { content: content.replace(from, to) };
    },
  },
  {
    id: 'disable-sentry',
    description: "Stop Spotify's bundled Sentry SDK from initializing (no error hooks, breadcrumbs or upload envelopes)",
    risk: 'low',
    enabledByDefault: true,
    target: 'xpui-modules.js',
    transform(content) {
      const from = 'tx=(e,t,i={},r,n)=>{try{let a;';
      const to = 'tx=(e,t,i={},r,n)=>{return;try{let a;';
      // Anchor on the Sentry DSN as well so a minifier rename can never make
      // this edit land on an unrelated function.
      if (!content.includes('de32132fc06e4b28965ecf25332c3a25') || !content.includes(from)) return null;
      return { content: content.replace(from, to) };
    },
  },
  {
    id: 'popper-cache-scrollable',
    description: 'Cache Popper/floating-ui isScrollable() per element for 1s instead of calling getComputedStyle on every ancestor for every probe',
    risk: 'low',
    enabledByDefault: true,
    target: 'xpui-modules.js',
    transform(content) {
      const from = 'function I(e){var t=S(e),i=t.overflow,r=t.overflowX,n=t.overflowY;return/auto|scroll|overlay|hidden/.test(i+n+r)}';
      const to =
        'function I(e){var t=Date.now(),c=e.__xsoaSc;if(c&&t-c.t<1000)return c.v;var s=S(e),i=s.overflow,r=s.overflowX,n=s.overflowY,v=/auto|scroll|overlay|hidden/.test(i+n+r);try{e.__xsoaSc={t:t,v:v}}catch(x){}return v}';
      if (!content.includes(from)) return null;
      return { content: content.replace(from, to) };
    },
  },
  {
    id: 'scrollbars-debounce-raf',
    description: 'Coalesce OverlayScrollbars debug/debounce updates into a frame (or a 0 ms task when hidden) instead of timer churn',
    risk: 'medium',
    enabledByDefault: true,
    target: 'xpui-modules.js',
    transform(content) {
      const from =
        'if("number"==typeof t){let e=t?T:g,i=t?S:_;return r=>{let n=e(()=>r(),t);return()=>{i(n)}}}return t&&t._';
      if (!content.includes(from)) return null;
      const to =
        'if("number"==typeof t){return r=>{let useRaf=!document.hidden&&!document.hasFocus(),n=useRaf?g(()=>r()):T(()=>r(),document.hidden?0:t);' +
        'return()=>{useRaf?_(n):S(n)}}}return t&&t._';
      return { content: content.replace(from, to) };
    },
  },
  {
    id: 'react-query-away-batching',
    description: 'Coalesce React Query mutation notifications into 1 s batches while Spotify is away, flush on focus',
    risk: 'medium',
    enabledByDefault: true,
    target: 'xpui-modules.js',
    transform(content) {
      const from =
        'let r,n,a,o,s,l,c=i(18208).Zq,u=(r=[],n=0,a=e=>{e()},o=e=>{e()},s=c,{batch:e=>{let t;n++;try{t=e()}finally{let e;--n||(e=r,r=[],e.length&&s(()=>{o(()=>{e.forEach(e=>{a(e)})})}))}return t},batchCalls:e=>(...t)=>{l(()=>{e(...t)})},schedule:l=e=>{n?r.push(e):s(()=>{a(e)})},setNotifyFunction:e=>{a=e},setBatchNotifyFunction:e=>{o=e},setScheduler:e=>{s=e}});';
      if (!content.includes(from)) return null;
      const to =
        'let r,n,a,o,s,l,c=i(18208).Zq,qp=[],qt=null,qf=()=>{let e=qp;qp=[];qt=null;e.length&&o(()=>{e.forEach(t=>{a(t)})})},' +
        'qq=e=>{qp.push(...e);qt||(qt=setTimeout(qf,1e3))},u=(r=[],n=0,a=e=>{e()},o=e=>{e()},s=c,' +
        '{batch:e=>{let t;n++;try{t=e()}finally{let e;--n||(e=r,r=[],e.length&&' +
        '((document.hidden||!document.hasFocus())?qq(e):s(()=>{o(()=>{e.forEach(e=>{a(e)})})})))}return t},' +
        'batchCalls:e=>(...t)=>{l(()=>{e(...t)})},schedule:l=e=>{n?r.push(e):s(()=>{a(e)})},' +
        'setNotifyFunction:e=>{a=e},setBatchNotifyFunction:e=>{o=e},setScheduler:e=>{s=e}});' +
        'if(typeof window!=="undefined"){window.addEventListener("focus",qf);' +
        'document.addEventListener("visibilitychange",()=>{document.hidden||qf()})}';
      return { content: content.replace(from, to) };
    },
  },
  {
    id: 'coalesce-top-layer-mutations',
    description: 'Batch React Aria top-layer / live-announcer MutationObserver records into one frame instead of walking the DOM on every mutation',
    risk: 'medium',
    enabledByDefault: true,
    target: 'xpui-modules.js',
    transform(content) {
      const helper =
        ';window.__xsoaTopLayerMO=window.__xsoaTopLayerMO||function(cb){var Native=MutationObserver,pending=[],scheduled=false;' +
        'return new Native(function(records,observer){pending.push.apply(pending,records);if(scheduled)return;scheduled=true;' +
        'var run=function(){scheduled=false;var batch=pending;pending=[];' +
        'if(document.hidden||typeof requestAnimationFrame!=="function")setTimeout(function(){cb(batch.filter(function(r){return r.target&&r.target.isConnected}),observer)},0);' +
        'else requestAnimationFrame(function(){cb(batch.filter(function(r){return r.target&&r.target.isConnected}),observer)})};run()})};';
      let next = content;
      if (!next.includes('window.__xsoaTopLayerMO')) next = helper + next;

      const first =
        'new MutationObserver(e=>{for(let t of e)if("childList"===t.type&&![...d,...p].some(e=>e.contains(t.target)))for(let e of t.addedNodes)(e instanceof HTMLElement||e instanceof SVGElement)&&("true"===e.dataset.liveAnnouncer||"true"===e.dataset.reactAriaTopLayer)?d.add(e):e instanceof Element&&h(e)})';
      const second =
        'new MutationObserver(e=>{for(let i of e)if("childList"===i.type&&i.target.isConnected&&![...l,...c].some(e=>J(e,i.target)))for(let e of i.addedNodes){var t;(e instanceof HTMLElement||e instanceof SVGElement)&&("true"===(t=e).dataset.liveAnnouncer||void 0!==t.dataset.reactAriaTopLayer)?l.add(e):e instanceof Element&&d(e)}})';
      const hits = Number(next.includes(first)) + Number(next.includes(second));
      if (!hits) return null;
      next = next.split(first).join('new window.__xsoaTopLayerMO(e=>{for(let t of e)if("childList"===t.type&&![...d,...p].some(e=>e.contains(t.target)))for(let e of t.addedNodes)if(e.isConnected)(e instanceof HTMLElement||e instanceof SVGElement)&&("true"===e.dataset.liveAnnouncer||"true"===e.dataset.reactAriaTopLayer)?d.add(e):e instanceof Element&&h(e)})');
      next = next.split(second).join('new window.__xsoaTopLayerMO(e=>{for(let i of e)if("childList"===i.type&&i.target.isConnected&&![...l,...c].some(e=>J(e,i.target)))for(let e of i.addedNodes)if(e.isConnected){var t;(e instanceof HTMLElement||e instanceof SVGElement)&&("true"===(t=e).dataset.liveAnnouncer||void 0!==t.dataset.reactAriaTopLayer)?l.add(e):e instanceof Element&&d(e)}})');
      return { content: next };
    },
  },
  {
    id: 'popper-skip-scale',
    description: 'Skip Popper scale detection (offsetWidth/offsetHeight + scrollWidth reads) for non-transformed elements',
    risk: 'experimental',
    enabledByDefault: false,
    target: 'xpui-modules.js',
    transform(content) {
      const from = 't&&(0,l.sb)(e)&&(n=e.offsetWidth>0&&d(r.width)/e.offsetWidth||1,a=e.offsetHeight>0&&d(r.height)/e.offsetHeight||1);';
      if (!content.includes(from)) return null;
      return { content: content.replace(from, '') };
    },
  },
  {
    id: 'no-animations',
    description: 'Suppress UI transitions/animations for a snappier feel (cosmetic)',
    risk: 'experimental',
    enabledByDefault: false,
    target: 'index.html',
    transform(content) {
      const css = `*,*::before,*::after{animation-duration:0.01ms!important;animation-delay:0ms!important;transition-duration:0.01ms!important;transition-delay:0ms!important;scroll-behavior:auto!important}`;
      if (content.includes('xsoa.css')) return null;
      return {
        content: content.replace('</body>', `<link rel='stylesheet' href='xsoa.css'></body>`),
        extraFiles: { 'xsoa.css': css },
      };
    },
  },
];

async function readState() {
  try {
    return JSON.parse(await readFile(STATE_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function backupPath(rel) {
  return join(BACKUP_DIR, rel.replace(/[\\/]/g, '__'));
}

function hash(content) {
  return createHash('sha256').update(content).digest('hex');
}

export async function optimize(info, requestedIds) {
  const ids = requestedIds?.length
    ? requestedIds
    : PATCHES.filter((p) => p.enabledByDefault).map((p) => p.id);
  const unknown = ids.filter((id) => !PATCHES.some((p) => p.id === id));
  if (unknown.length) throw new Error(`Unknown patch(es): ${unknown.join(', ')}`);

  await mkdir(BACKUP_DIR, { recursive: true });
  const oldState = await readState();
  const oldBackups = new Set(oldState?.backedUp ?? []);
  const oldCreated = new Set(oldState?.created ?? []);
  const oldPatched = oldState?.patched ?? {};
  // State written before content hashes existed: backups are trusted once.
  const legacyState = Boolean(oldState) && !oldState.patched;
  const xpuiPath = info.spotify.xpuiPath;

  const working = new Map();
  const originals = new Map();
  const backedUp = new Set();
  const extraFiles = {};
  const applied = [];
  const failed = [];

  const targetRels = new Set(ids.map((id) => PATCHES.find((p) => p.id === id).target));

  // Restore any previously patched target that is not part of this run.
  for (const rel of oldBackups) {
    if (targetRels.has(rel)) continue;
    const original = await readFile(backupPath(rel), 'utf8').catch(() => null);
    if (original === null) continue;
    const current = await readFile(join(xpuiPath, rel), 'utf8').catch(() => null);
    if (current === null) continue;
    // Only undo our own edit; if something else (Spicetify, Spotify update)
    // already replaced the file, leave the newer content alone.
    if (legacyState || !oldPatched[rel] || hash(current) === oldPatched[rel]) {
      await writeFile(join(xpuiPath, rel), original);
    }
  }

  async function loadBase(rel) {
    if (working.has(rel)) return;
    const current = await readFile(join(xpuiPath, rel), 'utf8');
    const backup = oldBackups.has(rel) ? await readFile(backupPath(rel), 'utf8').catch(() => null) : null;
    const stillOurs =
      (legacyState && oldBackups.has(rel)) || (Boolean(oldPatched[rel]) && hash(current) === oldPatched[rel]);
    if (backup !== null && stillOurs) {
      // Already patched by us: transform the saved original again so repeated
      // `xsoa apply` runs are idempotent.
      working.set(rel, backup);
      originals.set(rel, backup);
    } else {
      // Fresh/unpatched file (first run, or Spicetify/Spotify replaced it):
      // back up the current content as the new original.
      working.set(rel, current);
      originals.set(rel, current);
    }
    backedUp.add(rel);
  }

  for (const id of ids) {
    const patch = PATCHES.find((p) => p.id === id);
    const rel = patch.target;
    await loadBase(rel);
    const result = patch.transform(working.get(rel));
    if (!result) {
      failed.push(`${id}: pattern not found (Spotify version may have changed)`);
      continue;
    }
    working.set(rel, result.content);
    Object.assign(extraFiles, result.extraFiles ?? {});
    applied.push({ id, risk: patch.risk });
  }

  for (const [rel, content] of working) {
    await writeFile(backupPath(rel), originals.get(rel));
    await writeFile(join(xpuiPath, rel), content);
  }

  // Drop helper files created by patches that are no longer active.
  for (const name of oldCreated) {
    if (!(name in extraFiles)) await rm(join(xpuiPath, name), { force: true });
  }

  const created = [];
  for (const [name, content] of Object.entries(extraFiles)) {
    const dest = join(xpuiPath, name);
    const existing = await readFile(dest, 'utf8').catch(() => null);
    // Files we ship (the runtime bundle) are always ours, even if an older
    // xSOA build mistakenly saved one as a "backup" on re-apply.
    const existingIsOurs = existing !== null && existing.startsWith('/*\n * xSOA runtime');
    if (existing === null || oldCreated.has(name) || existingIsOurs) {
      created.push(name);
      if (backedUp.has(name) || oldBackups.has(name)) {
        backedUp.delete(name);
        await rm(backupPath(name), { force: true });
      }
    } else if (!backedUp.has(name)) {
      // A pre-existing file we are about to overwrite: remember it.
      await writeFile(backupPath(name), existing);
      backedUp.add(name);
    }
    await writeFile(dest, content);
  }

  const patched = {};
  for (const rel of targetRels) {
    if (working.has(rel)) patched[rel] = hash(working.get(rel));
  }

  const state = {
    spotifyVersion: info.spotify.version,
    appliedAt: new Date().toISOString(),
    patches: applied,
    backedUp: [...backedUp],
    created,
    patched,
  };
  await writeFile(STATE_FILE, JSON.stringify(state, null, 2));
  return { applied, failed, state };
}

export async function restoreTo(xpuiPath) {
  const state = await readState();
  if (!state) return { restored: false, reason: 'no xSOA state found' };
  for (const name of state.created ?? []) {
    await rm(join(xpuiPath, name), { force: true });
  }
  for (const rel of state.backedUp ?? []) {
    const original = await readFile(backupPath(rel), 'utf8').catch(() => null);
    if (original === null) continue;
    const dest = join(xpuiPath, rel);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, original);
    await rm(backupPath(rel), { force: true });
  }
  for (const name of state.created ?? []) {
    await rm(backupPath(name), { force: true });
  }
  await rm(STATE_FILE, { force: true });
  // Only remove the backup directory when nothing else (prefs, flags, GPU,
  // shortcuts) is still waiting to be restored.
  const remaining = await readdir(BACKUP_DIR).catch(() => []);
  if (!remaining.length) await rm(BACKUP_DIR, { recursive: true, force: true });
  return { restored: true, files: state.backedUp.length, keptBackups: remaining };
}

export async function patchState() {
  return await readState();
}

export function formatOptimize(result) {
  const lines = [];
  for (const p of result.applied) lines.push(`  applied  ${p.id} (${p.risk} risk)`);
  for (const f of result.failed) lines.push(`  skipped  ${f}`);
  if (!result.applied.length && !result.failed.length) lines.push('  nothing to do');
  return lines.join('\n');
}
