// Diagnose selectors in the attached renderer.
import { CDP } from './cdp.mjs';

const cdp = await CDP.connect(Number(process.argv[2] || 8088));
await cdp.send('Runtime.enable');

const selector = process.argv[3] || '[aria-label*="Your Library" i]';
await cdp.evaluate(`document.querySelector(${JSON.stringify(selector)})?.click()`);
await new Promise((r) => setTimeout(r, 5000));

console.log('URL after click: ' + (await cdp.evaluate('location.href')));
console.log('hash: ' + (await cdp.evaluate('location.hash')));

const ids = await cdp.evaluate(
  `[...new Set([...document.querySelectorAll('[data-testid]')].map(e => e.dataset.testid))].slice(0, 150)`,
);
console.log('data-testid values after click:\n' + (ids || []).join('\n'));

const links = await cdp.evaluate(
  `[...document.querySelectorAll('a[href]')].slice(0, 60).map(a => a.getAttribute('href') + ' | ' + (a.getAttribute('aria-label') || a.textContent.trim().slice(0, 40)))`,
);
console.log('\nlibrary candidates:\n' + ((await cdp.evaluate(`[...document.querySelectorAll('[aria-label],[title]')].filter(e => /library|collection/i.test((e.getAttribute('aria-label')||'')+' '+(e.getAttribute('title')||''))).slice(0,20).map(e => e.tagName+' href='+e.getAttribute('href')+' aria='+e.getAttribute('aria-label')+' class='+(e.className||'').toString().slice(0,80))`)) || []).join('\n'));

console.log('\ninputs:\n' + ((await cdp.evaluate(`[...document.querySelectorAll('input')].slice(0,20).map(i => i.outerHTML.slice(0,240))`)) || []).join('\n'));

console.log('\nlinks:\n' + (links || []).join('\n'));
cdp.close();
