import json, sys, re
S = sys.argv[1]

# The OnlyBoosts page, rebuilt from the template with the tests left out.
t = open(S + '/page_template.html').read()
old = '<li>Three test boosts to the OB-000 practice episode are included; they are hidden from the public site by the exclusion list, but they were real payments from the site.</li>'
assert t.count(old) == 1
t = t.replace(old, '<li>Three test boosts to the OB-000 practice episode are counted; the public site hides them, but they were real payments from the site.</li>')
d = json.load(open(S + '/ob2.json')); pf = json.load(open(S + '/pfps_all.json'))
for p in d['people']:
    p['pic'] = pf.get(p['pk']); [p.pop(k) for k in ('pk', 'picture')]
old = '<script>\nconst DATA = __DATA__;'
assert t.count(old) == 1
t = t.replace(old, '<script type="application/json" id="report-data">' + json.dumps(d, ensure_ascii=False).replace('</', '<\\/') + '</script>\n<script>\nconst DATA = JSON.parse(document.getElementById(\'report-data\').textContent);')
open(S + '/ob2-boosters.html', 'w').write(t)

def bmb_page():
    d = json.load(open(S + '/bmb.json')); pf = json.load(open(S + '/pfps_all.json'))
    for p in d['people']:
        p['pic'] = pf.get(p['pk']); [p.pop(k) for k in ('pk', 'picture')]
    t = open(S + '/bmb_head.html').read()
    a = '<script>\nconst DATA = __DATA__;'
    assert t.count(a) == 1
    return t.replace(a, '<script type="application/json" id="report-data">' + json.dumps(d, ensure_ascii=False).replace('</', '<\\/') + '</script>\n<script>\nconst DATA = JSON.parse(document.getElementById(\'report-data\').textContent);')


def esc(s):
    return s.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')

def simple_page(key, label, eyebrow, data_file, notes, before_text, show_apps=False):
    t = open(S + '/page_template.html').read()
    def rep(a, b):
        nonlocal t
        assert t.count(a) == 1, (key, a[:60]); t = t.replace(a, b)
    rep('<div class="eyebrow">Boosts sent from onlyboosts.social</div>', f'<div class="eyebrow">{esc(eyebrow)}</div>')
    rep('<h1>OnlyBoosts.social Boosters</h1>', f'<h1>{esc(label)} Boosters</h1>')
    rep('<h2>Top Boosters by Boosts Sent</h2>', '<h2>Top 10 Boosters by Boosts Sent</h2>')
    rep('<span><i style="background:var(--brand)"></i>Signed by the booster\'s npub</span><span><i style="background:var(--anon)"></i>Anonymous, signed by the site\'s bot</span>',
        '<span><i style="background:var(--brand)"></i>Boosts signed by the booster\'s npub</span>')
    i = t.index('<ul class="notes">'); j = t.index('</ul>', i)
    t = t[:i] + '<ul class="notes">' + ''.join(f'<li>{esc(n)}</li>' for n in notes) + '</ul>' + t[j + 5:]
    d = json.load(open(S + '/' + data_file)); pf = json.load(open(S + '/pfps_all.json'))
    for p in d['people']:
        p['pic'] = pf.get(p['pk']); [p.pop(k) for k in ('pk', 'picture')]
    rep('<script>\nconst DATA = __DATA__;', '<script type="application/json" id="report-data">' + json.dumps(d, ensure_ascii=False).replace('</', '<\\/') + '</script>\n<script>\nconst DATA = JSON.parse(document.getElementById(\'report-data\').textContent);\nconst SHOW_APPS = ' + ('true' if show_apps else 'false') + ';')
    rep("const sub = p.nip05 ? p.nip05.replace(/^_@/, '') : short(p.npub);",
        "const sub = (SHOW_APPS && p.apps ? p.apps.join(', ') + ' · ' : '') + (p.nip05 ? p.nip05.replace(/^_@/, '') : short(p.npub));")
    rep("[DATA.anon, 'anonymous boosts, no npub'],", "[DATA.weeks.reduce((a, x) => a + x.sats, 0), 'sats in those boosts'],")
    rep("const multi = ranked.filter((p) => p.n > 1);", "let topRows = ranked.filter((p) => p.rank <= 10);\nconst cut = topRows.length > 10 ? topRows[topRows.length - 1] : null;\nif (cut) topRows = topRows.filter((p) => p.rank < cut.rank);")
    rep("$('top').tBodies[0].innerHTML = multi.map(", "$('top').tBodies[0].innerHTML = topRows.map(")
    i = t.index("$('topnote').textContent"); j = t.index('\n', i)
    t = t[:i] + "$('topnote').textContent = cut ? `${ranked.filter((p) => p.rank === cut.rank).length} npubs are tied for ${cut.rank}th place with ${cut.n === 1 ? 'one boost each' : cut.n + ' boosts each'}, so the table stops at ${topRows.length}.` : '';" + t[j:]
    i = t.index("$('onenote').innerHTML"); j = t.index("\n$('all')", i)
    t = t[:i] + "if (!ones.length) { $('onenote').textContent = 'Nobody has sent exactly one boost from this app.'; $('ones').closest('.table').hidden = true; }\nelse {\n" + t[i:j] + "\n}" + t[j:]
    i = t.index("${fmt(DATA.before_aug)} earlier boosts"); j = t.index("`;", i)
    t = t[:i] + before_text + t[j:]
    return t

ov = open(S + '/overview_page.html').read().replace('__DATA__', json.dumps(json.load(open(S + '/overview.json')), ensure_ascii=False).replace('</', '<\\/'))
fd = json.load(open(S + '/fountain.json')); od = json.load(open(S + '/other.json'))
pages = [
    ('overview', 'All Apps', ov),
    ('onlyboosts', 'OnlyBoosts', t),
    ('boostmebitch', 'BoostMeBitch', bmb_page()),
    ('localbitcoiners', 'Local Bitcoiners', open(S + '/lb-boosters.html').read()),
    ('fountain', 'Fountain', simple_page('fountain', 'Fountain', 'Boosts sent from Fountain', 'fountain.json', [
        'A boost counts toward an npub when its note was published from Fountain under the booster\'s own key. Fountain signs with each listener\'s key, so every Fountain boost on Nostr has an npub.',
        'Fountain only publishes a note when the listener has Nostr posting turned on; boosts without a note cannot be counted.',
        'Weeks start on Monday (UTC). The last week is incomplete.'],
        f"{fd['before_aug']:,} earlier Fountain boosts in the index are not counted anywhere here.")),
    ('bullish', 'Bullish Boosts', simple_page('bullish', 'Bullish Boosts', 'Boosts sent from Bullish Boosts', 'bullish.json', [
        'A boost counts toward an npub when its note was signed by the booster\'s own key and names Bullish Boosts as its client.',
        'Weeks start on Monday (UTC). The last week is incomplete.'],
        "The index has no Bullish Boosts boosts before August 3.")),
    ('other', 'Other Apps', simple_page('other', 'Other Apps', 'Boosts sent from ' + ', '.join(od['per_app']), 'other.json', [
        'The smaller apps on the 2026 charts\' app list, together: ' + '; '.join(f'{k} {v}' for k, v in od['per_app'].items()) + ' boosts since August 3. Each booster\'s apps are named under their name.',
        'A boost counts toward an npub when its note was signed by the booster\'s own key and names the app as its client.',
        'Weeks start on Monday (UTC). The last week is incomplete.'],
        f"{od['before_aug']:,} earlier boosts from these apps are not counted anywhere here.", show_apps=True)),
]
style = open(S + '/bmb_head.html').read()
style = style[style.index('<style>'):style.index('</style>') + 8]

panels, scripts = [], []
for key, label, html in pages:
    body = html[html.index('</style>') + 8:]
    markup = body[:body.index('<script')]
    data_block = re.search(r'<script type="application/json" id="report-data">.*?</script>', body, re.S).group(0)
    code = body[body.rindex('<script>') + 8:body.rindex('</script>')]
    markup = markup.strip()
    assert markup.startswith('<div class="wrap">') and markup.endswith('</div>')
    markup = markup[len('<div class="wrap">'):-len('</div>')]
    markup = markup.replace('<h1>', '<h2 class="ptitle">').replace('</h1>', '</h2>')
    markup = re.sub(r'\bid="', 'data-id="', markup)
    data_block = data_block.replace('id="report-data"', 'data-id="report-data"')
    for a, b in [("JSON.parse(document.getElementById('report-data').textContent)", "JSON.parse(root.querySelector('[data-id=\"report-data\"]').textContent)"),
                 ("const $ = (id) => document.getElementById(id);", "const $ = (id) => root.querySelector('[data-id=\"' + id + '\"]');")]:
        assert code.count(a) == 1, (key, a)
        code = code.replace(a, b)
    assert 'document.' not in code.replace("root.querySelector", ""), key
    panels.append(f'<div class="panel" id="{key}" role="tabpanel" aria-labelledby="tab-{key}">{data_block}{markup}</div>')
    scripts.append(f"try {{ (function (root) {{\n{code}\n}})(document.getElementById('{key}')); }} catch (e) {{ console.error('{key}', e); }}")

tabs = ''.join(f'<button type="button" role="tab" id="tab-{k}" aria-controls="{k}" data-tab="{k}">{l}</button>' for k, l, _ in pages)
style = style.replace('<style>', '<style>\n/* Three reports under one roof: a tab bar picks the app, each panel is the original report. */', 1)
style = style.replace('</style>', """.ptitle { font-size: clamp(26px, 4.5vw, 36px); line-height: 1.1; }
.top h1 { font-size: clamp(30px, 5vw, 44px); line-height: 1.1; }
.tabs { display: flex; gap: 4px; flex-wrap: wrap; border-bottom: 1px solid var(--line); }
.tabs button { font: 600 15px var(--sans); color: var(--muted); background: none; border: 0; border-bottom: 3px solid transparent;
  padding: 10px 14px; margin-bottom: -1px; cursor: pointer; border-radius: 6px 6px 0 0; }
.tabs button:hover { color: var(--ink); background: var(--tint); }
.tabs button[aria-selected="true"] { color: var(--ink); border-bottom-color: var(--brand); }
.tabs button:focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }
.panel { display: grid; gap: 44px; }
.panel[hidden] { display: none; }
</style>""")
page = f"""<title>Boosters by App</title>
<meta name="claude:viewport-fit-sides" content="cover">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Outfit:wght@400;500;600;700&family=Source+Serif+4:opsz,wght@8..60,400;8..60,600&display=swap">
{style}
<div class="wrap">
  <header class="top" style="display:grid;gap:10px">
    <div class="eyebrow">From the OnlyBoosts index of Nostr boosts</div>
    <h1>Boosters by App</h1>
    <p class="muted">Who sends Nostr boosts from which app: every npub, the top ten, the people with exactly one boost, and boosts per week, for Fountain and every app on the 2026 charts' app list. Every figure counts from August 3, 2026.</p>
  </header>
  <nav class="tabs" role="tablist" aria-label="App">{tabs}</nav>
  {''.join(panels)}
</div>
<script>
{chr(10).join(scripts)}
(function () {{
  const keys = [...document.querySelectorAll('[data-tab]')].map((b) => b.dataset.tab);
  function show(key, focus) {{
    if (!keys.includes(key)) key = keys[0];
    for (const k of keys) {{
      const on = k === key, btn = document.getElementById('tab-' + k);
      document.getElementById(k).hidden = !on;
      btn.setAttribute('aria-selected', on); btn.tabIndex = on ? 0 : -1;
      if (on && focus) btn.focus();
    }}
    if (location.hash.slice(1) !== key) history.replaceState(null, '', '#' + key);
  }}
  document.querySelector('.tabs').addEventListener('click', (e) => {{ const b = e.target.closest('[data-tab]'); if (b) show(b.dataset.tab); }});
  document.querySelector('.tabs').addEventListener('keydown', (e) => {{
    const i = keys.indexOf(document.activeElement.dataset.tab);
    if (e.key === 'ArrowRight') show(keys[(i + 1) % keys.length], true);
    if (e.key === 'ArrowLeft') show(keys[(i - 1 + keys.length) % keys.length], true);
  }});
  addEventListener('hashchange', () => show(location.hash.slice(1)));
  show(location.hash.slice(1));
}})();
</script>
"""
open(S + '/boosters-by-app.html', 'w').write(page)
print(len(page))
