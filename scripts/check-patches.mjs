// CI-only: verifies every default patch transform matches a representative
// fixture. Keeps the Node implementation honest while Swift parity lands.
import { PATCHES } from '../src/patches.mjs';

const index = `<head><script defer src='extensions/marketplace/extension.js'></script><link rel="preconnect" href="https://pixel.spotify.com"></head><body></body>`;
const ubi = `startObserver(){let a=1}stopObserver(){}`;
const lottie = `if(!u.current)return()=>{};a.current?.destroy();let e=a.current=o().loadAnimation({...i,container:u.current,renderer:"svg"});return e.addEventListener("complete",r),()=>{e.removeEventListener("complete",r),e.destroy()}`;
const snapshot = `n.O(0,[7207],()=>{[2457,3142,6725,9914,1242,4694,6530,6787,4406,1389,8299,4851,846,1498,1723].map(n.E)},5);`;
const modules = [
  `ensurePolling(){this.pollForVisibleElements||(this.pollForVisibleElements=setInterval(()=>{if(0===this._targetToAbsoluteLocation.size){clearInterval(this.pollForVisibleElements),this.pollForVisibleElements=void 0;return}this.checkForElementMeetCriteria()},1e3))}`,
  `addToObservableEntities(e){return old()}flushAndRestartSegments(){}`,
  `class r{static listeners=[];static intervalId=null;static previousFocus=!1;static kPollTimeout=500;static reset(){r.listeners=[],r.previousFocus=!1,r.intervalId&&(clearInterval(r.intervalId),r.intervalId=null)}static maybeStartPolling(){null===r.intervalId&&(r.intervalId=setInterval(r.checkFocusState,r.kPollTimeout))}static maybeStopPolling(){r.intervalId&&0===r.listeners.length&&(clearInterval(r.intervalId),r.intervalId=null)}static addFocusListener(e){e.onFocusChanged(document.hasFocus()),r.listeners.push(e),r.maybeStartPolling()}static removeFocusListener(e){r.listeners=r.listeners.filter(t=>t!==e),r.maybeStopPolling()}static checkFocusState=()=>{let e=document.hasFocus();e!==r.previousFocus&&(r.previousFocus=e,r.listeners.forEach(t=>{t.onFocusChanged(e)}))}}class n{listeners;`,
  `de32132fc06e4b28965ecf25332c3a25 tx=(e,t,i={},r,n)=>{try{let a;`,
  `function I(e){var t=S(e),i=t.overflow,r=t.overflowX,n=t.overflowY;return/auto|scroll|overlay|hidden/.test(i+n+r)}`,
  `if("number"==typeof t){let e=t?T:g,i=t?S:_;return r=>{let n=e(()=>r(),t);return()=>{i(n)}}}return t&&t._`,
  `let r,n,a,o,s,l,c=i(18208).Zq,u=(r=[],n=0,a=e=>{e()},o=e=>{e()},s=c,{batch:e=>{let t;n++;try{t=e()}finally{let e;--n||(e=r,r=[],e.length&&s(()=>{o(()=>{e.forEach(e=>{a(e)})})}))}return t},batchCalls:e=>(...t)=>{l(()=>{e(...t)})},schedule:l=e=>{n?r.push(e):s(()=>{a(e)})},setNotifyFunction:e=>{a=e},setBatchNotifyFunction:e=>{o=e},setScheduler:e=>{s=e}});`,
  `new MutationObserver(e=>{for(let t of e)if("childList"===t.type&&![...d,...p].some(e=>e.contains(t.target)))for(let e of t.addedNodes)(e instanceof HTMLElement||e instanceof SVGElement)&&("true"===e.dataset.liveAnnouncer||"true"===e.dataset.reactAriaTopLayer)?d.add(e):e instanceof Element&&h(e)})`,
  `new MutationObserver(e=>{for(let i of e)if("childList"===i.type&&i.target.isConnected&&![...l,...c].some(e=>J(e,i.target)))for(let e of i.addedNodes){var t;(e instanceof HTMLElement||e instanceof SVGElement)&&("true"===(t=e).dataset.liveAnnouncer||void 0!==t.dataset.reactAriaTopLayer)?l.add(e):e instanceof Element&&d(e)}})`,
].join('\n');

const fixtures = {
  'index.html': index,
  'ubi-highlighting.js': ubi,
  'lottie-animation.js': lottie,
  'xpui-snapshot.js': snapshot,
  'xpui-modules.js': modules,
};

const missing = [];
for (const patch of PATCHES) {
  if (!patch.enabledByDefault) continue;
  if (!patch.transform(fixtures[patch.target])) missing.push(patch.id);
}
if (missing.length) {
  console.error('Patch fixtures failed:', missing.join(', '));
  process.exit(1);
}
console.log(`Patch fixtures OK (${PATCHES.filter((p) => p.enabledByDefault).length} default patches)`);
