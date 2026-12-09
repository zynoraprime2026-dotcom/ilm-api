// Maintenance endpoints. Mounted before the public API-key gate because they are not part of
// the customer API, and guarded by their own key so a developer key can never reach them.
const express = require('express');
const router = express.Router();
const { fillNarrators } = require('../lib/narratorFill');
const sunnah = require('../lib/sunnah');

function authorised(req) {
  const expected = String(process.env.FILL_ADMIN_KEY || '');
  if (!expected) return { ok: false, status: 503, error: 'FILL_ADMIN_KEY is not configured on this deployment' };
  const given = String(req.get('x-admin-key') || '');
  if (!given || given.length !== expected.length) return { ok: false, status: 403, error: 'admin key required' };
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  if (diff !== 0) return { ok: false, status: 403, error: 'admin key required' };
  return { ok: true };
}

router.post('/fill-narrators', async (req, res) => {
  const auth = authorised(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });
  try {
    const body = req.body || {};
    const out = await fillNarrators({ limit: body.limit, dry: body.dry });
    if (out.status) return res.status(out.status).json({ ok: false, error: out.error });
    res.json(out);
  } catch (e) {
    res.status(500).json({ ok: false, error: String((e && e.message) || e).slice(0, 200) });
  }
});

router.get('/fill-narrators', (req, res) => {
  res.json({
    ok: true,
    sunnahConfigured: sunnah.configured(),
    adminKeyConfigured: Boolean(process.env.FILL_ADMIN_KEY),
    hint: 'POST with x-admin-key; body {limit:1-100, dry:true|false}. Dry is the default.'
  });
});

module.exports = router;
