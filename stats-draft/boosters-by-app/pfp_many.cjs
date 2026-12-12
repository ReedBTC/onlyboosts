// Profile pictures for many people: serial per host, several hosts at once, cached by pubkey.
const sharp = require('/home/reed/sites/bmb/node_modules/sharp');
const fs = require('fs');
const [cacheFile, ...inFiles] = process.argv.slice(2);
const cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
const MAX = 8_000_000, HOSTS_AT_ONCE = 8;
async function get(url) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 15000);
  try {
    const res = await fetch(url, { signal: ac.signal, redirect: 'follow', headers: { 'User-Agent': 'onlyboosts-backend-report' } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const chunks = []; let n = 0;
    for await (const c of res.body) { n += c.length; if (n > MAX) throw new Error('too large'); chunks.push(c); }
    return Buffer.concat(chunks);
  } finally { clearTimeout(t); }
}
const want = new Map();
for (const f of inFiles) for (const p of JSON.parse(fs.readFileSync(f, 'utf8')).people)
  if (!cache[p.pk] && p.picture && /^https:\/\//.test(p.picture)) want.set(p.pk, p.picture);
const byHost = new Map();
for (const [pk, url] of want) { const h = new URL(url).host; if (!byHost.has(h)) byHost.set(h, []); byHost.get(h).push([pk, url]); }
let ok = 0, fail = 0;
async function host(list) {
  for (const [pk, url] of list) {
    try {
      const small = await sharp(await get(url), { animated: false, limitInputPixels: 50e6 }).resize(160, 160, { fit: 'cover' }).webp({ quality: 78 }).toBuffer();
      cache[pk] = 'data:image/webp;base64,' + small.toString('base64'); ok++;
    } catch { fail++; }
  }
}
(async () => {
  const queues = [...byHost.values()];
  console.log('to fetch', want.size, 'hosts', queues.length);
  const workers = Array.from({ length: HOSTS_AT_ONCE }, async () => { while (queues.length) await host(queues.shift()); });
  await Promise.all(workers);
  fs.writeFileSync(cacheFile, JSON.stringify(cache));
  console.log('ok', ok, 'failed', fail);
})();
