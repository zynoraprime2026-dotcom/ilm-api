// Filling missing hadith narrators from sunnah.com.
//
// Kept out of the route so it can be exercised without Express or a live database: every
// dependency (the database, the sunnah.com client, the pause between calls) is injectable,
// and the defaults are only resolved when a real call happens.
//
// Rules that make it safe to point at production:
//   - dry by default; a real write has to be asked for explicitly
//   - capped per call, so a mistake is bounded
//   - the UPDATE only matches rows whose narrator is still blank, so it can never overwrite a
//     name, and a concurrent fill simply wins
//   - rows without a book number are skipped rather than guessed at
const sunnahDefault = require('./sunnah');

const GAP_SQL = `
  SELECT h.id, h.hadith_number, h.book_number, c.slug AS collection
    FROM hadiths h
    JOIN hadith_collections c ON c.id = h.collection_id
   WHERE (h.narrator IS NULL OR h.narrator = '')
     AND h.book_number IS NOT NULL
   ORDER BY h.id
   LIMIT $1`;

async function fillNarrators(opts = {}) {
  const limit = Math.max(1, Math.min(Number(opts.limit) || 25, 100));
  const dry = opts.dry !== false;
  const sunnah = opts.sunnah || sunnahDefault;
  const db = opts.db || require('../config/db');
  const pause = opts.pause || ((ms) => new Promise((r) => setTimeout(r, ms)));

  if (!sunnah.configured()) {
    return { ok: false, status: 503, error: 'sunnah.com access is not configured on this deployment' };
  }

  const rows = (await db.query(GAP_SQL, [limit])).rows || [];
  const out = { ok: true, dry, limit, source: typeof sunnah.mode === 'function' ? sunnah.mode() : 'direct', scanned: rows.length, filled: 0, unmatched: 0, errors: [], samples: [] };

  for (const row of rows) {
    const found = await sunnah.getHadith({
      collection: row.collection,
      book: row.book_number,
      number: row.hadith_number
    });
    const ref = row.collection + ' ' + row.hadith_number;
    if (found.error || !found.narrator) {
      out.unmatched++;
      if (out.errors.length < 8) out.errors.push({ id: row.id, ref, error: found.error || 'no narrator in the text' });
      continue;
    }
    if (out.samples.length < 5) out.samples.push({ id: row.id, ref, narrator: found.narrator });
    if (dry) {
      out.filled++;
    } else {
      const r = await db.query(
        "UPDATE hadiths SET narrator = $1 WHERE id = $2 AND (narrator IS NULL OR narrator = '')",
        [found.narrator, row.id]
      );
      if ((r.rowCount || 0) > 0) out.filled++;
    }
    // sunnah.com asks for no more than two requests a second.
    await pause(500);
  }
  return out;
}

module.exports = { GAP_SQL, fillNarrators };
