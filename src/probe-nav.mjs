import { CDP } from './cdp.mjs';

const cdp = await CDP.connect(Number(process.argv[2] || 8088));
await cdp.send('Runtime.enable');
await cdp.evaluate(`document.querySelector('[data-testid="language-selection-modal"]')?.remove()`);
await cdp.evaluate(`document.querySelector('[aria-label*="Home" i]')?.click()`);
await new Promise((r) => setTimeout(r, 800));

const labels = await cdp.evaluate(
  `[...document.querySelectorAll('[aria-label]')].filter(e => /library|collection|home|search/i.test(e.getAttribute('aria-label'))).slice(0,40).map(e => { const r=e.getBoundingClientRect(); return e.tagName+' | '+e.getAttribute('aria-label')+' | rect='+Math.round(r.width)+'x'+Math.round(r.height)+' | '+e.className.toString().slice(0,50); })`,
);
console.log((labels || []).join('\n'));
cdp.close();
