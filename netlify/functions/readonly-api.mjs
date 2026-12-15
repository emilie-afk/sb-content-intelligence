// GET /api/readonly/v1[/...] — read-only API for the management dashboard's server (contract: netlify/lib/readonly-api.mjs).
//
// Reports the pipeline records this app keeps in Supabase: signals, clusters, opportunities, briefs, scripts and
// published videos, with their review and production statuses. Reads go to Supabase's REST API with GET only,
// explicit column lists, a row limit and a timeout. It never runs the agent, clustering, AI analysis, sheet
// writes, calendar pushes or metric syncs, and writes nothing. Users, prompts, locks, tokens and learning notes are
// never read.
//
// Fields withheld on purpose: creator names and account handles on signals (third-party people), created_by /
// owner / reviewer identities, reviewer notes.
import { createReadonlyApi, unavailable, notFound, encodeCursor, invalid } from '../lib/readonly-api.mjs';

export const app = {
  id: 'sb-content-intelligence', name: 'Content Intelligence', url: 'https://sb-content-intelligence.netlify.app/',
  notes: ['Creator names/handles and staff identities are withheld.'],
};
const READ_TIMEOUT_MS = 6000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUS = /^[A-Za-z][A-Za-z ]{0,40}$/;

// table, list columns, extra detail columns, date column, status column, order
const T = {
  signals: { table: 'signals', date: 'created_at', status: 'status', order: 'created_at.desc,id.desc',
    cols: ['id', 'date_found', 'post_date', 'platform', 'signal_type', 'source_url', 'topic', 'plant_or_product', 'status', 'reject_reason', 'score', 'priority', 'shelf_life', 'revenue_priority_match', 'is_manual_submission', 'likes', 'comments_count', 'created_at', 'updated_at'],
    detail: ['caption_summary', 'metrics_summary', 'comment_theme_summary', 'audience_problem'] },
  clusters: { table: 'discovery_clusters', date: 'updated_at', status: 'status', order: 'updated_at.desc,id.desc',
    cols: ['id', 'title', 'summary', 'plant_or_product', 'primary_question', 'status', 'reviewer_status', 'novelty_status', 'verification_status', 'contradiction_status', 'signal_count', 'question_count', 'distinct_source_count', 'platforms', 'first_seen_at', 'last_seen_at', 'recent_mention_count', 'previous_mention_count', 'growth_rate', 'revenue_priority_match', 'reviewed_at', 'created_at', 'updated_at'],
    detail: ['problems_mentioned', 'tips_mentioned', 'evidence_types', 'related_published_urls', 'ai_confidence', 'ai_reason'] },
  opportunities: { table: 'opportunities', date: 'created_at', status: 'reviewer_decision', order: 'created_at.desc,id.desc',
    cols: ['id', 'topic', 'plant_or_product', 'primary_signal_id', 'total_ai_score', 'priority', 'shelf_life', 'recommended_action', 'recommended_deadline', 'reviewer_decision', 'reviewed_at', 'revenue_priority_match', 'created_at', 'updated_at'],
    detail: ['external_demand_score', 'comment_demand_score', 'cross_platform_score', 'production_ease_score', 'catalog_fit_score', 'why_now', 'evidence_summary', 'suggested_hook', 'suggested_format'] },
  briefs: { table: 'briefs', date: 'updated_at', status: 'status', order: 'updated_at.desc,id.desc',
    cols: ['id', 'opportunity_id', 'cluster_id', 'title', 'featured_product', 'product_url', 'stock_confirmed', 'video_format', 'deadline', 'status', 'created_at', 'updated_at'],
    detail: ['audience_problem', 'opening_hook', 'visual_hook', 'video_flow', 'caption', 'cover_text', 'keywords', 'hashtags', 'cta', 'follow_up_idea'] },
  scripts: { table: 'script_outputs', date: 'updated_at', status: 'review_status', order: 'updated_at.desc,id.desc',
    cols: ['id', 'brief_id', 'platform', 'script_title', 'script_version', 'script_type', 'review_status', 'performance_tier', 'estimated_duration_seconds', 'approved_at', 'sheet_exported_at', 'created_at', 'updated_at'],
    detail: ['thumbnail_title', 'opening_hook', 'full_voiceover_script', 'on_screen_text', 'shot_list', 'broll_notes', 'product_mention', 'cta', 'caption', 'cover_text', 'hashtags'] },
  'published-videos': { table: 'published_videos', date: 'publish_datetime', status: 'learning_status', order: 'publish_datetime.desc.nullslast,id.desc',
    cols: ['id', 'brief_id', 'cluster_id', 'script_output_id', 'platform', 'video_url', 'video_title', 'topic', 'plant_or_product', 'publish_datetime', 'views_count', 'snapshot_24h_status', 'snapshot_72h_status', 'snapshot_7d_status', 'learning_status', 'final_recommendation', 'created_at', 'updated_at'],
    detail: ['hypothesis', 'hook_used', 'original_opportunity_score'] },
};

export async function select(table, cols, { filters = [], order, limit, offset = 0 }, { env, fetchImpl, signal }) {
  const url = (env.SUPABASE_URL || '').replace(/\/+$/, ''), key = env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!url || !key) throw unavailable('The database is not configured.');
  const qs = new URLSearchParams({ select: cols.join(','), limit: String(limit), offset: String(offset) });
  if (order) qs.set('order', order);
  for (const [k, v] of filters) qs.append(k, v);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), READ_TIMEOUT_MS);
  // The request is also cancelled when the read-only API gives up on this read (its timeout), so no work outlives it.
  const stop = () => ctrl.abort();
  if (signal) { if (signal.aborted) ctrl.abort(); else signal.addEventListener('abort', stop, { once: true }); }
  let res;
  try { res = await fetchImpl(`${url}/rest/v1/${table}?${qs}`, { method: 'GET', redirect: 'error', signal: ctrl.signal, headers: { apikey: key, Authorization: `Bearer ${key}`, Accept: 'application/json' } }); }
  catch { throw unavailable('The database could not be read.'); } finally { clearTimeout(timer); if (signal) signal.removeEventListener('abort', stop); }
  if (!res.ok) throw unavailable('The database could not be read.');
  const rows = await res.json().catch(() => null);
  if (!Array.isArray(rows)) throw unavailable('The database answer was not readable.');
  return rows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c] === undefined ? null : r[c]])));
}

export function buildHandler(deps = {}) {
  const d = (ctx) => ({ env: deps.env || ctx.env, fetchImpl: deps.fetchImpl || fetch, signal: ctx.signal });
  const datasets = {};
  for (const [name, t] of Object.entries(T)) {
    datasets[name] = {
      optIn: true, // the app is kept inactive; nothing is served until READONLY_API_DATASETS names a dataset
      description: `Saved ${name.replace('-', ' ')} with their statuses (newest first). Date filters use ${t.date}.`,
      pollMinutes: 60, cacheMs: 2 * 60_000, timezone: 'UTC',
      query: { params: { status: { re: STATUS } }, dates: { maxDays: 366 }, page: { default: 50, max: 200 } },
      list: async (ctx) => {
        const q = ctx.query;
        const offset = q.cursor ? Number(q.cursor.o) : 0;
        if (!Number.isInteger(offset) || offset < 0 || offset > 100000) throw invalid('Invalid cursor.');
        const filters = [];
        if (q.from) filters.push([t.date, `gte.${q.from}T00:00:00Z`], [t.date, `lte.${q.to}T23:59:59.999Z`]);
        if (q.filters.status) filters.push([t.status, `eq.${q.filters.status}`]);
        const rows = await select(t.table, t.cols, { filters, order: t.order, limit: q.limit + 1, offset }, d(ctx));
        const more = rows.length > q.limit;
        return { data: rows.slice(0, q.limit), pagination: { limit: q.limit, next_cursor: more ? encodeCursor({ o: offset + q.limit }) : null, has_more: more },
          filters: q.filters.status ? { status_field: t.status } : {} };
      },
      idRe: UUID,
      detail: async (ctx, id) => {
        const rows = await select(t.table, [...t.cols, ...t.detail], { filters: [['id', `eq.${id}`]], limit: 1 }, d(ctx));
        if (!rows.length) throw notFound();
        return { data: rows[0], data_updated_at: rows[0].updated_at || null };
      },
    };
  }
  return createReadonlyApi({
    app,
    otherSecrets: ['SUPABASE_SERVICE_ROLE_KEY', 'CLAUDE_API_KEY', 'CALENDAR_SCRIPT_SECRET', 'SCRIPT_SHEET_TOKEN', 'GOOGLE_SERVICE_ACCOUNT_JSON'],
    datasets,
  });
}

export const readonlyHandler = buildHandler();
export default async (req) => readonlyHandler(req, process.env);
export const config = { path: ['/api/readonly/v1', '/api/readonly/v1/*'] };
