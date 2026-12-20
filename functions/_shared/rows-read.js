/* ROWS READ, PER REQUEST, IN A HEADER. D1 bills by rows read, so an endpoint
 * an app calls on a schedule reports what one call cost: D1's own
 * `meta.rows_read`, summed over every statement, sent as `X-OB-Rows-Read`.
 * A header, so no body's contract changes; nothing is stored. An answer the
 * edge cached carries the count of the call that filled it.
 *
 * `.first()` is answered through `.all()` (D1's `first` returns no meta, and
 * runs the same statement), giving back the first row, or that row's named
 * column, or null, as `first` does. Since 2026-12-19 on /api/v1/recommend;
 * shared since 2026-12-20, when the playlist endpoints took it for
 * OnlyBoosts Radio's playlists. */
export function countingDb(db, tally) {
  const add = (r) => { tally.rows += Number(r?.meta?.rows_read) || 0; return r; };
  const wrap = (st) => ({
    bind: (...a) => wrap(st.bind(...a)),
    all: async () => add(await st.all()),
    run: async () => add(await st.run()),
    raw: (...a) => st.raw(...a),
    first: async (col) => {
      const r = add(await st.all());
      const row = r?.results?.[0] ?? null;
      if (col == null) return row;
      return row && col in row ? row[col] : null;
    },
  });
  return { prepare: (sql) => wrap(db.prepare(sql)) };
}

/** A Pages handler that counts its D1 reads into `X-OB-Rows-Read`. */
export function withRowsRead(handler) {
  return async (context) => {
    const tally = { rows: 0 };
    const db = context?.env?.DB;
    const env = db ? { ...context.env, DB: countingDb(db, tally) } : context.env;
    const res = await handler({ ...context, env });
    try { res.headers.set("X-OB-Rows-Read", String(tally.rows)); } catch { /* an immutable cached response */ }
    return res;
  };
}
