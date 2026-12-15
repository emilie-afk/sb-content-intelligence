// Read-only API: pipeline records (synthetic rows; Supabase REST is faked). GET only, allowlisted columns.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildHandler, config } from '../../netlify/functions/readonly-api.mjs';

const TOKEN = 'synthetic-readonly-token-aaaaaaaaaaaaaaaaaaaa';
const SERVICE = 'synthetic-service-role-key-zzzzzzzzzzzzzzzzzzzz';
const env = { READONLY_API_ENABLED: 'true', READONLY_API_TOKEN: TOKEN, READONLY_API_DATASETS: 'signals,clusters,opportunities,briefs,scripts,published-videos', SUPABASE_URL: 'https://synthetic.supabase.example', SUPABASE_SERVICE_ROLE_KEY: SERVICE };
const S1 = '11111111-1111-4111-8111-111111111111';
const ROWS = {
  signals: [{ id: S1, platform: 'TikTok', topic: 'Synthetic topic', status: 'New', creator_name: 'SYNTHETIC CREATOR', source_account_handle: '@synthetic', created_by: 'SYNTHETIC STAFF', created_at: '2026-03-01T00:00:00Z', updated_at: '2026-03-02T00:00:00Z', caption_summary: 'cap' }],
  script_outputs: [{ id: S1, script_title: 'Synthetic script', review_status: 'Approved', full_voiceover_script: 'SYNTHETIC SCRIPT BODY', reviewer_notes: 'SYNTHETIC NOTE', approved_by: 'SYNTHETIC APPROVER', updated_at: '2026-03-02T00:00:00Z' }],
};
function fake(status = 200) {
  const calls = [];
  const f = async (url, init) => { const u = new URL(url); calls.push({ u, init }); const rows = (ROWS[u.pathname.split('/').pop()] || []).slice(0, Number(u.searchParams.get('limit'))); return new Response(JSON.stringify(rows), { status }); };
  f.calls = calls; return f;
}
const call = async (f, p, token = TOKEN) => { const r = await buildHandler({ fetchImpl: f })(new Request('https://example.test/api/readonly/v1' + p, { headers: { authorization: 'Bearer ' + token } }), env); return { r, j: await r.json() }; };

test('mounted on the read-only path; six datasets', async () => {
  assert.deepEqual(config.path, ['/api/readonly/v1', '/api/readonly/v1/*']);
  const meta = (await call(fake(), '')).j;
  assert.deepEqual(meta.data.datasets.map((d) => d.name), ['signals', 'clusters', 'opportunities', 'briefs', 'scripts', 'published-videos']);
});

test('lists withhold third-party and staff identities; filters map to the right columns; GET only', async () => {
  const f = fake();
  const { j } = await call(f, '/datasets/signals?status=New&from=2026-03-01&to=2026-03-31');
  const t = JSON.stringify(j);
  for (const s of ['SYNTHETIC CREATOR', '@synthetic', 'SYNTHETIC STAFF', 'caption_summary']) assert.ok(!t.includes(s), s);
  const c = f.calls[0];
  assert.equal(c.init.method, 'GET'); assert.equal(c.u.pathname, '/rest/v1/signals');
  assert.deepEqual(c.u.searchParams.getAll('status'), ['eq.New']);
  assert.deepEqual(c.u.searchParams.getAll('created_at'), ['gte.2026-03-01T00:00:00Z', 'lte.2026-03-31T23:59:59.999Z']);
  await call(f, '/datasets/scripts?status=Approved');
  assert.deepEqual(f.calls[1].u.searchParams.getAll('review_status'), ['eq.Approved']);
});

test('detail adds content fields but never reviewer notes or approver; bad id and errors', async () => {
  const f = fake();
  const d = (await call(f, '/datasets/scripts/' + S1)).j;
  assert.equal(d.data.full_voiceover_script, 'SYNTHETIC SCRIPT BODY');
  assert.ok(!JSON.stringify(d).includes('SYNTHETIC NOTE') && !JSON.stringify(d).includes('SYNTHETIC APPROVER'));
  assert.equal((await call(f, '/datasets/scripts/xyz')).r.status, 400);
  assert.equal((await call(f, '/datasets/briefs/' + S1)).r.status, 404);
  const bad = await call(fake(500), '/datasets/signals');
  assert.equal(bad.r.status, 503); assert.equal(bad.j.error.code, 'source_unavailable');
  assert.equal((await call(fake(), '/datasets/signals', SERVICE)).r.status, 401);
});

test('every dataset is off until READONLY_API_DATASETS names it; nothing is fetched while off', async () => {
  const f = fake();
  const h = buildHandler({ fetchImpl: f });
  const off = { ...env, READONLY_API_DATASETS: '' };
  const r = await h(new Request('https://example.test/api/readonly/v1/datasets/signals', { headers: { authorization: 'Bearer ' + TOKEN } }), off);
  assert.equal(r.status, 403); assert.equal((await r.json()).error.code, 'dataset_disabled');
  assert.equal(f.calls.length, 0);
  const m = await (await h(new Request('https://example.test/api/readonly/v1', { headers: { authorization: 'Bearer ' + TOKEN } }), off)).json();
  assert.ok(m.data.datasets.length === 6 && m.data.datasets.every((d) => d.enabled === false && d.opt_in === true));
});
