// The narrator repair must be safe to run against production: dry by default, capped, never
// overwriting a name that exists, and honest when the key is missing. Run with: npm run test:fill
const assert = require('assert');
const sunnah = require('../src/lib/sunnah');
const { fillNarrators } = require('../src/lib/narratorFill');

let pass = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; return; }
  console.error('FAIL:', name, extra === undefined ? '' : JSON.stringify(extra).slice(0, 300));
  process.exitCode = 1;
}

function fakeRes(status, body) {
  return { status, ok: status >= 200 && status < 300, json: async () => body };
}
function fakeSunnah(answers) {
  return {
    configured: () => true,
    getHadith: async (opts) => {
      const key = opts.collection + ' ' + opts.number;
      return answers[key] || { error: 'not found on sunnah.com' };
    }
  };
}
function fakeDb(rows, opts = {}) {
  const calls = [];
  return {
    calls,
    async query(text, params) {
      const flat = String(text).replace(/\s+/g, ' ').trim();
      calls.push({ text: flat, params });
      if (/^SELECT/i.test(flat)) return { rows };
      if (/^UPDATE/i.test(flat)) return { rowCount: opts.rowCount === undefined ? 1 : opts.rowCount };
      return { rows: [] };
    }
  };
}

(async () => {
  // ---- narrator extraction ----
  ok('the common prefix is read', sunnah.extractNarrator('Narrated Abu Hurairah: The Prophet said...') === 'Abu Hurairah');
  ok('a long name is kept whole', sunnah.extractNarrator("Narrated 'Abdullah bin 'Umar: ...") === "'Abdullah bin 'Umar");
  ok('the alternative opening is read', sunnah.extractNarrator('It was narrated that Aisha said: ...') === 'Aisha');
  ok('text without a chain yields nothing', sunnah.extractNarrator('The Prophet said: deeds are by intention') === null);
  ok('an empty body is handled', sunnah.extractNarrator('') === null && sunnah.extractNarrator(null) === null);

  // ---- the client ----
  const saved = process.env.SUNNAH_API_KEY;
  delete process.env.SUNNAH_API_KEY;
  ok('no key means not configured', sunnah.configured() === false);
  const noKey = await sunnah.getHadith({ collection: 'bukhari', book: 1, number: '1' });
  ok('no key is reported, not thrown', /not configured/.test(noKey.error || ''), noKey);

  process.env.SUNNAH_API_KEY = 'test-key';
  ok('a key means configured', sunnah.configured() === true);

  let seenUrl = '';
  let seenHeaders = {};
  const okFetch = async (url, opts) => {
    seenUrl = url; seenHeaders = opts.headers;
    return fakeRes(200, { data: [{ hadith: [{ lang: 'en', body: 'Narrated Ibn Umar: The Prophet said...' }] }] });
  };
  const found = await sunnah.getHadith({ collection: 'bukhari', book: 2, number: '7', fetchImpl: okFetch });
  ok('direct mode is the default', sunnah.mode() === 'direct', sunnah.mode());
  ok('the request carries the key', seenHeaders['X-API-Key'] === 'test-key', seenHeaders);
  ok('the URL names collection, book and number', /\/collections\/bukhari\/books\/2\/hadiths\/7$/.test(seenUrl), seenUrl);
  ok('the narrator comes back', found.narrator === 'Ibn Umar', found);

  const notFound = await sunnah.getHadith({ collection: 'bukhari', book: 2, number: '9', fetchImpl: async () => fakeRes(404, {}) });
  ok('a 404 is named', /not found/.test(notFound.error || ''), notFound);
  const rejected = await sunnah.getHadith({ collection: 'bukhari', book: 2, number: '9', fetchImpl: async () => fakeRes(403, {}) });
  ok('a rejected credential is named', /rejected the credential/.test(rejected.error || ''), rejected);
  const noBody = await sunnah.getHadith({ collection: 'bukhari', book: 2, number: '9', fetchImpl: async () => fakeRes(200, { data: [{ hadith: [] }] }) });
  ok('an empty body is named', /no English body/.test(noBody.error || ''), noBody);
  const badCollection = await sunnah.getHadith({ collection: 'madeup', book: 1, number: '1', fetchImpl: okFetch });
  ok('a collection sunnah.com does not publish is refused locally', /not on sunnah.com/.test(badCollection.error || ''), badCollection);
  const noBook = await sunnah.getHadith({ collection: 'bukhari', book: null, number: '1', fetchImpl: okFetch });
  ok('a row without a book number is refused', /no book number/.test(noBook.error || ''), noBook);

  // ---- borrowing the credential from Ilm Daily's guarded proxy ----
  delete process.env.SUNNAH_API_KEY;
  process.env.SUNNAH_PROXY_URL = 'https://ilm-daily.example/api/sunnah';
  process.env.SUNNAH_PROXY_KEY = 'proxy-secret';
  ok('a proxy alone counts as configured', sunnah.configured() === true);
  ok('proxy mode is reported', sunnah.mode() === 'proxy', sunnah.mode());
  let proxyCall = null;
  const viaProxy = await sunnah.getHadith({
    collection: 'muslim', book: 3, number: '42',
    fetchImpl: async (url, opts) => { proxyCall = { url, headers: opts.headers }; return fakeRes(200, { narrator: 'Abu Hurairah', body: 'Narrated Abu Hurairah: ...' }); }
  });
  ok('the proxy is called with the reference in the query', /ilm-daily\.example\/api\/sunnah\?collection=muslim&book=3&number=42$/.test(proxyCall.url), proxyCall.url);
  ok('the proxy carries its own credential, not the sunnah one', proxyCall.headers['x-proxy-key'] === 'proxy-secret' && !proxyCall.headers['X-API-Key'], proxyCall.headers);
  ok('the narrator comes back through the proxy', viaProxy.narrator === 'Abu Hurairah', viaProxy);
  const rateLimited = await sunnah.getHadith({ collection: 'muslim', book: 3, number: '42', fetchImpl: async () => fakeRes(429, {}) });
  ok('a rate limit is named', /rate limit/.test(rateLimited.error || ''), rateLimited);
  delete process.env.SUNNAH_PROXY_URL;
  delete process.env.SUNNAH_PROXY_KEY;

  // ---- the repair itself ----
  const rows = [
    { id: 11, hadith_number: '1', book_number: 1, collection: 'bukhari' },
    { id: 12, hadith_number: '2', book_number: 1, collection: 'bukhari' }
  ];
  const answers = {
    'bukhari 1': { narrator: 'Umar bin al-Khattab' },
    'bukhari 2': { error: 'not found on sunnah.com' }
  };

  const dryDb = fakeDb(rows);
  const dryOut = await fillNarrators({ limit: 25, db: dryDb, sunnah: fakeSunnah(answers), pause: async () => {} });
  ok('dry is the default', dryOut.dry === true, dryOut);
  ok('dry writes nothing', !dryDb.calls.some((c) => /^UPDATE/i.test(c.text)), dryDb.calls.map((c) => c.text.slice(0, 20)));
  ok('dry still reports what it would fill', dryOut.filled === 1 && dryOut.unmatched === 1, dryOut);
  ok('the sample shows the name it found', dryOut.samples[0].narrator === 'Umar bin al-Khattab', dryOut.samples);
  ok('the miss is explained', /not found/.test(dryOut.errors[0].error), dryOut.errors);

  const wetDb = fakeDb(rows);
  const wetOut = await fillNarrators({ limit: 25, dry: false, db: wetDb, sunnah: fakeSunnah(answers), pause: async () => {} });
  const updates = wetDb.calls.filter((c) => /^UPDATE/i.test(c.text));
  ok('a real run updates only the found row', updates.length === 1 && updates[0].params[1] === 11, updates);
  ok('the update refuses to overwrite a name', /narrator IS NULL OR narrator = ''/.test(updates[0].text), updates[0].text);
  ok('the real run counts what it filled', wetOut.filled === 1, wetOut);

  const raced = await fillNarrators({ limit: 25, dry: false, db: fakeDb(rows, { rowCount: 0 }), sunnah: fakeSunnah(answers), pause: async () => {} });
  ok('a row someone else filled is not counted', raced.filled === 0, raced);

  const capped = await fillNarrators({ limit: 10000, dry: true, db: fakeDb([]), sunnah: fakeSunnah({}), pause: async () => {} });
  ok('the cap is 100 per call', capped.limit === 100, capped.limit);

  const unconfigured = await fillNarrators({
    limit: 5,
    db: fakeDb([]),
    sunnah: { configured: () => false, getHadith: async () => ({}) },
    pause: async () => {}
  });
  ok('without the key the repair refuses to pretend', unconfigured.status === 503 && /not configured/.test(unconfigured.error), unconfigured);

  const sqlSeen = await (async () => {
    const d = fakeDb([]);
    await fillNarrators({ limit: 5, dry: true, db: d, sunnah: fakeSunnah({}), pause: async () => {} });
    return d.calls[0].text;
  })();
  ok('only blank narrators are selected', /narrator IS NULL OR h\.narrator = ''/.test(sqlSeen), sqlSeen);
  ok('rows without a book number are excluded', /book_number IS NOT NULL/.test(sqlSeen), sqlSeen);

  if (saved === undefined) delete process.env.SUNNAH_API_KEY; else process.env.SUNNAH_API_KEY = saved;
  console.log('\n' + pass + ' passed');
})().catch((e) => { console.error('crashed:', e && e.message); process.exit(1); });
