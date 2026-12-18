import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const containerId = process.env.GOOGLE_TAG_MANAGER_ID?.trim();
const outputRoot = path.resolve(process.argv[2] || '.');

if (!containerId) {
  console.log('GOOGLE_TAG_MANAGER_ID is not set; skipping GTM injection.');
  process.exit(0);
}
if (!/^GTM-[A-Z0-9]+$/.test(containerId)) {
  console.error(`Invalid GOOGLE_TAG_MANAGER_ID: ${containerId}`);
  process.exit(1);
}
if (!fs.existsSync(outputRoot)) {
  console.error(`Output directory does not exist: ${outputRoot}`);
  process.exit(1);
}

function allHtmlFiles(directory) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...allHtmlFiles(fullPath));
    else if (entry.isFile() && entry.name.toLowerCase().endsWith('.html')) files.push(fullPath);
  }
  return files;
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('base64');
}

function addCspDomains(html) {
  return html.replace(/<meta\s+http-equiv=["']Content-Security-Policy["']\s+content=["']([^"']+)["']\s*\/?>/gi, (full, policy) => {
    let directives = new Map();
    for (const part of policy.split(';').map((value) => value.trim()).filter(Boolean)) {
      const match = /^([a-z0-9-]+)\s+(.+)$/.exec(part);
      if (match) directives.set(match[1], match[2].split(/\s+/));
      else directives.set(part, []);
    }

    const add = (name, values) => {
      const current = new Set(directives.get(name) || []);
      for (const value of values) current.add(value);
      directives.set(name, [...current]);
    };

    const gtmDomains = ['https://*.googletagmanager.com', 'https://*.google-analytics.com', 'https://*.google.com'];
    add('script-src', gtmDomains);
    add('connect-src', gtmDomains);
    add('img-src', gtmDomains);
    add('frame-src', gtmDomains);

    const initHash = sha256(`window.dataLayer=window.dataLayer||[];window.dataLayer.push({'gtm.start':new Date().getTime(),'event':'gtm.js'});`);
    const scriptSources = new Set(directives.get('script-src') || []);
    if (![...scriptSources].some((value) => value === "'unsafe-inline'")) {
      scriptSources.add(`'sha256-${initHash}'`);
      directives.set('script-src', [...scriptSources]);
    }

    const nextPolicy = [...directives]
      .map(([name, values]) => values.length ? `${name} ${values.join(' ')}` : name)
      .join('; ');
    return full.replace(/content=["'][^"']+["']/, `content="${nextPolicy}"`);
  });
}

const initScript = `window.dataLayer=window.dataLayer||[];window.dataLayer.push({'gtm.start':new Date().getTime(),'event':'gtm.js'});`;
let changed = 0;
for (const file of allHtmlFiles(outputRoot)) {
  let html = fs.readFileSync(file, 'utf8');
  if (html.includes(`googletagmanager.com/gtm.js?id=${containerId}`)) continue;

  html = addCspDomains(html);
  const headInjection = `<script>${initScript}</script><script async src="https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(containerId)}&l=dataLayer"></script>`;
  if (/<\/head>/i.test(html)) html = html.replace(/<\/head>/i, `${headInjection}</head>`);
  else html = `${headInjection}${html}`;

  const noscript = `<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=${encodeURIComponent(containerId)}&l=dataLayer" height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>`;
  if (/<body\b[^>]*>/i.test(html)) html = html.replace(/<body\b[^>]*>/i, (tag) => `${tag}${noscript}`);
  else html = `${noscript}${html}`;

  fs.writeFileSync(file, html);
  changed++;
}

console.log(`Injected ${containerId} into ${changed} HTML file(s) under ${outputRoot}.`);
