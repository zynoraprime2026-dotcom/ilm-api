// sunnah.com API client, kept deliberately small.
//
// It exists for one job: given a collection, book and hadith number that we already hold,
// ask sunnah.com for the same hadith and read the narrator out of the English body. The API
// returns the isnad inside the text ("Narrated Abu Hurairah: ..."), so the extraction is the
// same rule the existing enrichment scripts use, and nothing is inferred beyond it.
const BASE = 'https://api.sunnah.com/v1';

// The six collections we hold that sunnah.com also publishes under these names.
const COLLECTIONS = ['bukhari', 'muslim', 'abudawud', 'tirmidhi', 'nasai', 'ibnmajah'];

function key() {
  return String(process.env.SUNNAH_API_KEY || '').trim();
}

function configured() {
  return key().length > 0;
}

function extractNarrator(text) {
  const body = String(text || '').trim();
  const m = body.match(/^Narrated\s+(.{2,120}?):/);
  if (m) return m[1].trim();
  // Some editions open with "It was narrated that X said:" instead.
  const alt = body.match(/^It was narrated (?:from|that)\s+(.{2,120}?)\s+(?:said|that)\b/i);
  return alt ? alt[1].trim() : null;
}

function englishBody(payload) {
  const row = payload && Array.isArray(payload.data) ? payload.data[0] : null;
  const list = row && Array.isArray(row.hadith) ? row.hadith : [];
  const eng = list.find((h) => /^en/i.test(String(h.lang || ''))) || list[0] || null;
  return eng ? String(eng.body || '') : '';
}

async function getHadith(opts) {
  const collection = String(opts.collection || '').toLowerCase();
  const book = Number(opts.book);
  const number = String(opts.number == null ? '' : opts.number).trim();
  if (!COLLECTIONS.includes(collection)) return { error: 'collection not on sunnah.com: ' + collection };
  if (!Number.isFinite(book) || book <= 0) return { error: 'no book number' };
  if (!number) return { error: 'no hadith number' };
  if (!configured()) return { error: 'SUNNAH_API_KEY is not set' };

  const url = BASE + '/collections/' + collection + '/books/' + book + '/hadiths/' + encodeURIComponent(number);
  const doFetch = opts.fetchImpl || fetch;
  let res;
  try {
    res = await doFetch(url, { headers: { 'X-API-Key': key(), Accept: 'application/json' } });
  } catch (e) {
    return { error: 'network: ' + String((e && e.message) || e).slice(0, 120) };
  }
  if (res.status === 401 || res.status === 403) return { error: 'sunnah.com rejected the key (' + res.status + ')' };
  if (res.status === 404) return { error: 'not found on sunnah.com' };
  if (!res.ok) return { error: 'sunnah.com answered ' + res.status };
  let payload;
  try { payload = await res.json(); } catch (e) { return { error: 'unreadable response' }; }
  const body = englishBody(payload);
  if (!body) return { error: 'no English body in the response' };
  return { body, narrator: extractNarrator(body) };
}

module.exports = { BASE, COLLECTIONS, configured, extractNarrator, englishBody, getHadith };
