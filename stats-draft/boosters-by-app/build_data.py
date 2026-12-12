# Report data for the three apps. Everything counts from 2026-08-03 (Reed, 2026-12-12).
# Test payments count; the 117 fake BMB notes from 2026-11-17 do not; duplicates do not.
import sqlite3, json, sys, datetime as dt
S = sys.argv[1]
START = dt.date(2026, 8, 3)
T0 = int(dt.datetime(2026, 8, 3, tzinfo=dt.timezone.utc).timestamp())
BOT = '3a87a19c801d57111b0905569225d2b20b39d154fc93bef5a8f2860c409b84d9'
c = sqlite3.connect('file:/home/reed/onlyboosts/bots/global-boost-scan/data/onlyboosts.db?mode=ro', uri=True)
c.execute("create temp table fake(id text primary key)")
FAKE = [e['id'] for e in json.load(open('/home/reed/onlyboosts/excludes.json'))['boosts']
        if e['reason'].startswith('Test data, not a payment: one of 117 boost notes that a Boost Me Bitch end-to-end test')]
c.executemany("insert into fake values (?)", [(i,) for i in FAKE])
OK = f"b.dup_of is null and b.created_at >= {T0} and b.event_id not in (select id from fake)"
today = dt.datetime.now(dt.timezone.utc).date()
asof = dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%d %H:%M UTC')

def people(where, split=False):
    out = []
    for r in c.execute(f"""select b.booster_pubkey, b.booster_npub, count(*), sum(b.sats), max(b.created_at),
        sum(b.client_id='boostmebitch'), sum(case when b.client_id='boostmebitch' then b.sats else 0 end),
        p.name, p.display_name, p.nip05, p.picture from boosts b left join profiles p on p.pubkey=b.booster_pubkey
        where {OK} and {where} group by 1 order by 3 desc, 4 desc"""):
        pk, npub, n, sats, last, nb, sb, name, dn, nip05, pic = r
        p = dict(pk=pk, npub=npub, n=n, sats=sats, last=last, name=(dn or name or '').strip() or None, nip05=nip05, picture=pic)
        if split: p.update(bmb=nb, bmb_sats=sb, buddy=n - nb, buddy_sats=sats - sb)
        out.append(p)
    return out

def weeks(rows, keys):
    ws = []; d = START
    while d <= today:
        ws.append(dict(start=d.isoformat(), sats=0, **{k: 0 for k in keys})); d += dt.timedelta(days=7)
    for ts, sats, k in rows:
        w = ws[(dt.datetime.fromtimestamp(ts, dt.timezone.utc).date() - START).days // 7]; w[k] += 1; w['sats'] += sats
    return ws

def before(where):
    return c.execute(f"select count(*) from boosts b where b.dup_of is null and b.created_at < {T0} and b.event_id not in (select id from fake) and {where}").fetchone()[0]

# OnlyBoosts: donor-signed, plus the bot's anonymous notes (not the Boostbot's relays, which name another app).
ob_w = f"b.client_id='onlyboosts' and (b.client_src='client-tag' or (b.booster_pubkey='{BOT}' and b.client_via is null))"
rows = c.execute(f"select created_at, sats, case when client_src='client-tag' then 'signed' else 'anon' end from boosts b where {OK} and {ob_w}").fetchall()
ob = dict(people=people("b.client_id='onlyboosts' and b.client_src='client-tag'"), weeks=weeks(rows, ['signed', 'anon']),
          total=len(rows), anon=sum(r[2] == 'anon' for r in rows), before_aug=before(ob_w),
          tests=c.execute(f"select count(*) from boosts b where {OK} and {ob_w} and b.excluded=1").fetchone()[0], asof=asof)

# BoostMeBitch and BoostMeBuddy: donor-signed on both, plus BMB's own account.
bmb_w = "b.client_id in ('boostmebitch','boostmebuddy')"
rows = c.execute(f"""select created_at, sats, case when client_id='boostmebuddy' then 'buddy' when client_src='publisher-pubkey' then 'acct' else 'bmb' end
    from boosts b where {OK} and {bmb_w}""").fetchall()
bmb = dict(people=people(f"{bmb_w} and b.client_src='client-tag'", split=True), weeks=weeks(rows, ['bmb', 'acct', 'buddy']),
           bmb_signed=sum(r[2] == 'bmb' for r in rows), acct=sum(r[2] == 'acct' for r in rows), buddy=sum(r[2] == 'buddy' for r in rows),
           before_aug=before(bmb_w), fake=len(FAKE),
           tests=c.execute(f"select count(*) from boosts b where {OK} and {bmb_w} and b.excluded=1").fetchone()[0], asof=asof)

# Local Bitcoiners: donor-signed, plus the show account's notes for website boosts (no other app named).
lb_w = "b.client_id='localbitcoiners' and (b.client_src='client-tag' or (b.client_src='publisher-pubkey' and b.client_via is null))"
rows = c.execute(f"select created_at, sats, case when client_src='client-tag' then 'signed' else 'anon' end from boosts b where {OK} and {lb_w}").fetchall()
lb = dict(people=people("b.client_id='localbitcoiners' and b.client_src='client-tag'"), weeks=weeks(rows, ['signed', 'anon']),
          total=len(rows), anon=sum(r[2] == 'anon' for r in rows), before_aug=before(lb_w),
          other_apps=c.execute(f"select count(*) from boosts b where {OK} and b.client_id='localbitcoiners' and b.client_src='publisher-pubkey' and b.client_via is not null").fetchone()[0],
          dups=c.execute(f"select count(*) from boosts b where b.dup_of is not null and b.created_at >= {T0} and {lb_w}").fetchone()[0],
          tests=c.execute(f"select count(*) from boosts b where {OK} and {lb_w} and b.excluded=1").fetchone()[0], asof=asof)

for name, d in [('ob2', ob), ('bmb', bmb), ('lb', lb)]:
    json.dump(d, open(f'{S}/{name}.json', 'w'))
    p = d['people']
    print(name, {k: v for k, v in d.items() if k not in ('people', 'weeks', 'asof')}, 'npubs', len(p), 'signed', sum(x['n'] for x in p),
          'ones', sum(x['n'] == 1 for x in p), 'top', [(x['name'], x['n']) for x in p[:10]])

# The other apps on /charts/2026's APP_CLIENTS list, and Fountain. Every one signs with the booster's own key.
APP_NAMES = {'fountain': 'Fountain', 'bullishboosts': 'Bullish Boosts', 'stablekraft': 'StableKraft', 'bowlafterbowl': 'Bowl After Bowl',
             'candr-space': 'candr.space', 'helipad': 'Helipad', 'nostrwall': 'Nostrwall', 'pv4v': 'PV4V'}
def simple(clients):
    w = "b.client_id in (" + ",".join(f"'{x}'" for x in clients) + ")"
    rows = c.execute(f"select created_at, sats, 'signed' from boosts b where {OK} and {w}").fetchall()
    ppl = people(w)
    for p in ppl:
        p['apps'] = [APP_NAMES[r[0]] for r in c.execute(f"select distinct client_id from boosts b where {OK} and {w} and b.booster_pubkey=? order by 1", (p['pk'],))]
    return dict(people=ppl, weeks=weeks(rows, ['signed', 'anon']), total=len(rows), anon=0, before_aug=before(w),
                tests=c.execute(f"select count(*) from boosts b where {OK} and {w} and b.excluded=1").fetchone()[0],
                per_app={APP_NAMES[k]: n for k, n in c.execute(f"select client_id, count(*) from boosts b where {OK} and {w} group by 1 order by 2 desc")},
                asof=asof)
for name, clients in [('fountain', ['fountain']), ('bullish', ['bullishboosts']),
                      ('other', ['stablekraft', 'bowlafterbowl', 'candr-space', 'helipad', 'nostrwall', 'pv4v'])]:
    d = simple(clients); json.dump(d, open(f'{S}/{name}.json', 'w'))
    p = d['people']
    print(name, {k: v for k, v in d.items() if k not in ('people', 'weeks', 'asof')}, 'npubs', len(p), 'ones', sum(x['n'] == 1 for x in p),
          'pics', sum(bool(x['picture']) for x in p), 'top', [(x['name'], x['n']) for x in p[:5]])

# The overview: one row per app, the same rules as its tab.
def row(app, tab, signed, unsigned=None):
    q = lambda w, e: c.execute(f"select {e} from boosts b where {OK} and {w}").fetchone()[0]
    r = dict(app=app, tab=tab, npubs=q(signed, 'count(distinct b.booster_pubkey)'), signed=q(signed, 'count(*)'),
             unsigned=q(unsigned, 'count(*)') if unsigned else 0,
             sats=q(signed, 'coalesce(sum(b.sats),0)') + (q(unsigned, 'coalesce(sum(b.sats),0)') if unsigned else 0),
             ones=c.execute(f"select count(*) from (select 1 from boosts b where {OK} and {signed} group by b.booster_pubkey having count(*)=1)").fetchone()[0])
    return r
BMB_UNSIGNED = "b.client_id='boostmebitch' and b.client_src='publisher-pubkey'"
rows_ = [
    row('Fountain', 'fountain', "b.client_id='fountain'"),
    row('BoostMeBitch', 'boostmebitch', "b.client_id='boostmebitch' and b.client_src='client-tag'", BMB_UNSIGNED),
    row('BoostMeBuddy', 'boostmebitch', "b.client_id='boostmebuddy'"),
    row('Local Bitcoiners', 'localbitcoiners', "b.client_id='localbitcoiners' and b.client_src='client-tag'", "b.client_id='localbitcoiners' and b.client_src='publisher-pubkey' and b.client_via is null"),
    row('OnlyBoosts', 'onlyboosts', "b.client_id='onlyboosts' and b.client_src='client-tag'", f"b.client_id='onlyboosts' and b.booster_pubkey='{BOT}' and b.client_via is null"),
    row('Bullish Boosts', 'bullish', "b.client_id='bullishboosts'"),
] + [row(n, 'other', f"b.client_id='{k}'") for k, n in APP_NAMES.items() if k not in ('fountain', 'bullishboosts')]
rows_ = [r for r in rows_ if r['signed'] or r['unsigned']]
apps_w = "b.client_id in ('fountain','boostmebitch','boostmebuddy','localbitcoiners','onlyboosts','bullishboosts','stablekraft','bowlafterbowl','candr-space','helipad','nostrwall','pv4v')"
signed_all = f"{apps_w} and b.client_src in ('client-tag','fountain-itag')"
distinct = c.execute(f"select count(distinct b.booster_pubkey) from boosts b where {OK} and {signed_all}").fetchone()[0]
multi = c.execute(f"select count(*) from (select 1 from boosts b where {OK} and {signed_all} group by b.booster_pubkey having count(distinct b.client_id) > 1)").fetchone()[0]
wrows = c.execute(f"""select created_at, sats, case when client_id='fountain' then 'fountain' else 'apps' end from boosts b where {OK} and (
    b.client_id='fountain' or (b.client_id in ('boostmebitch','boostmebuddy','bullishboosts','stablekraft','bowlafterbowl','candr-space','helipad','nostrwall','pv4v'))
    or (b.client_id='localbitcoiners' and (b.client_src='client-tag' or b.client_via is null))
    or (b.client_id='onlyboosts' and (b.client_src='client-tag' or (b.booster_pubkey='{BOT}' and b.client_via is null))))""").fetchall()
ov = dict(rows=rows_, distinct=distinct, multi=multi, weeks=weeks(wrows, ['fountain', 'apps']), asof=asof)
json.dump(ov, open(S + '/overview.json', 'w'))
print('overview', distinct, multi, [(r['app'], r['npubs'], r['signed'], r['unsigned']) for r in rows_], sum(w['fountain'] + w['apps'] for w in ov['weeks']))
