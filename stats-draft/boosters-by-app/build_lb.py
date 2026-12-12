import json, sys
S = sys.argv[1]
t = open(S + '/page_template.html').read()
def rep(old, new):
    global t
    assert t.count(old) == 1, old[:60]
    t = t.replace(old, new)
rep('<title>OnlyBoosts.social Boosters</title>', '<title>Local Bitcoiners Boosters</title>')
rep('<div class="eyebrow">Boosts sent from onlyboosts.social</div>', '<div class="eyebrow">Boosts sent from localbitcoiners.com</div>')
rep('<h1>OnlyBoosts.social Boosters</h1>', '<h1>Local Bitcoiners Boosters</h1>')
rep('<h2>Top Boosters by Boosts Sent</h2>', '<h2>Top 10 Boosters by Boosts Sent</h2>')
rep('<span><i style="background:var(--anon)"></i>Anonymous, signed by the site\'s bot</span>', '<span><i style="background:var(--anon)"></i>Published by the Local Bitcoiners show account</span>')
i = t.index('<ul class="notes">'); j = t.index('</ul>', i)
t = t[:i] + '<ul class="notes" id="notes"></ul>' + t[j + 5:]
rep('<script>\nconst DATA = __DATA__;', '<script type="application/json" id="report-data">__DATA__</script>\n<script>\nconst DATA = JSON.parse(document.getElementById(\'report-data\').textContent);')
rep("[DATA.anon, 'anonymous boosts, no npub'],", "[DATA.anon, 'boosts published by the show account, no npub'],")
rep("const multi = ranked.filter((p) => p.n > 1);", "let topRows = ranked.filter((p) => p.rank <= 10);\nconst cut = topRows.length > 10 ? topRows[topRows.length - 1] : null;\nif (cut) topRows = topRows.filter((p) => p.rank < cut.rank);")
rep("$('top').tBodies[0].innerHTML = multi.map(", "$('top').tBodies[0].innerHTML = topRows.map(")
i = t.index("$('topnote').textContent"); j = t.index('\n', i)
t = t[:i] + "$('topnote').textContent = cut ? `${ranked.filter((p) => p.rank === cut.rank).length} npubs are tied for ${cut.rank}th place with ${cut.n === 1 ? 'one boost each' : cut.n + ' boosts each'}, so the table stops at ${topRows.length}; the rest are listed in the next section.` : '';\n" + t[j + 1:]
rep("aria-label=\"Boosts per week from onlyboosts.social since August 2026\"", "aria-label=\"Boosts per week from localbitcoiners.com since August 2026\"")
rep("${fmt(DATA.before_aug)} earlier boosts, sent in July while the site was being built, are not counted anywhere here.`;",
    "${fmt(DATA.before_aug)} earlier boosts, from April 29 to August 2, are not counted anywhere here.`;")
k = t.rindex('</script>')
t = t[:k] + """$('notes').innerHTML = [
  'A boost counts toward an npub when its public note was signed by the booster\\'s own key and carries the localbitcoiners.com client tag.',
  `When a website boost produced no note of the booster's own (an anonymous boost, or a donor who did not sign), the Local Bitcoiners show account published one instead. Those ${fmt(DATA.anon)} boosts appear in the chart and the headline figures but in none of the booster lists. Some of them name a donor's npub in the text; the index does not credit that name, because nothing can verify the donor authorised it.`,
  `The show account also publishes for boosts made in other apps, such as Fountain, Castamatic and PodcastGuru. Those ${fmt(DATA.other_apps)} boosts were not sent from the website and are left out.`,
  'The sats figures are what each note reports.',
  'A boost whose note never reached a relay cannot be seen by the collector and is missing from every figure.',
  'Weeks start on Monday (UTC). The last week is incomplete.',
].map((s) => `<li>${esc(s)}</li>`).join('');
""" + t[k:]
d = json.load(open(S + '/lb.json')); pf = json.load(open(S + '/pfps_all.json'))
for p in d['people']:
    p['pic'] = pf.get(p['pk']); [p.pop(k) for k in ('pk', 'picture')]
t = t.replace('__DATA__', json.dumps(d, ensure_ascii=False).replace('</', '<\\/'))
open(S + '/lb-boosters.html', 'w').write(t)
