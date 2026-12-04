// NSE closing prices for the Cash Segment stock tables (migration 20261203020000).
//
//   POST { action: 'cron' }     → header x-cron-secret (NSE_PRICES_CRON_SECRET), no user
//                                 token: the evening schedule (supabase/golive/5-schedule-nse-prices.sql).
//   POST { action: 'refresh' }  → a signed-in Research Analyst or Admin (sign-in code done): the
//                                 table's "Update NSE prices" button, and right after an upload.
// Both read NSE's free end-of-day file (_shared/nse.ts) for the latest trading day and store the
// close of every stock in a list still being held. Then, for finished lists that lack the close
// of their last day, they read that day's file too (at most four such days a run). Stocks not in
// NSE's file are recorded as not found, so a wrong symbol shows in the table and is not looked
// for again. Every run is recorded in v2.nse_price_runs, with its error if it failed.
// Secrets: NSE_PRICES_CRON_SECRET (the mailer's MAILER_CRON_SECRET is accepted too until
// NSE_PRICES_OWN_SECRET_ONLY is "true"), and the usual SUPABASE_URL and
// SUPABASE_SERVICE_ROLE_KEY.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { withCors } from '../_shared/http.ts';
import {
  latestCandidates,
  NSE_USER_AGENT,
  nseClosesFromCsv,
  nseFileUrl,
  weekdaysBack,
  type NseDay,
} from '../_shared/nse.ts';

// Its own secret, NSE_PRICES_CRON_SECRET. Until NSE_PRICES_OWN_SECRET_ONLY is set to "true" the
// mailer's secret is accepted too, so the schedule keeps working while the secret is changed over.
const CRON_SECRETS = [
  Deno.env.get('NSE_PRICES_CRON_SECRET'),
  Deno.env.get('NSE_PRICES_OWN_SECRET_ONLY') === 'true' ? '' : Deno.env.get('MAILER_CRON_SECRET'),
].filter((s): s is string => Boolean(s));
const PAST_DAYS_PER_RUN = 4;

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json' },
  });
class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const v2 = admin.schema('v2');

const encoder = new TextEncoder();
function sameSecret(a: string, b: string) {
  const x = encoder.encode(a),
    y = encoder.encode(b);
  let difference = x.length ^ y.length;
  for (let i = 0, n = Math.max(x.length, y.length); i < n; i++) difference |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return difference === 0;
}

// ───────────── who is calling ─────────────
// A session from an emailed code or link already proved the mailbox; a password session must have
// passed its sign-in code (migration 20261028010000).
async function signInCodeDone(token: string, userId: string) {
  const part = token.split('.')[1] ?? '';
  const claims = JSON.parse(
    atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=')),
  );
  const viaEmail = ['otp', 'recovery', 'magiclink', 'invite', 'email/signup'];
  if ((claims.amr ?? []).some((a: { method?: string }) => viaEmail.includes(a.method ?? ''))) return true;
  const { data } = await v2.rpc('login_session_verified', { p_session: claims.session_id, p_user: userId });
  return data === true;
}
async function researchCaller(req: Request) {
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) throw new HttpError(401, 'Sign in again.');
  if (!(await signInCodeDone(token, data.user.id)))
    throw new HttpError(401, 'Enter the sign-in code we emailed you, then try again.');
  const { data: profile } = await v2
    .from('profiles')
    .select('id, role, is_active')
    .eq('id', data.user.id)
    .maybeSingle();
  if (!profile?.is_active || !['ra', 'admin'].includes(profile.role))
    throw new HttpError(403, 'Research workspace access required.');
}

// ───────────── NSE ─────────────
// One day's file as text, or null when NSE has none for that date (not a trading day, or not out yet).
async function nseFile(date: string): Promise<string | null> {
  let res: Response;
  try {
    res = await fetch(nseFileUrl(date), {
      headers: { 'User-Agent': NSE_USER_AGENT, Accept: 'text/csv,*/*', Referer: 'https://www.nseindia.com/' },
      signal: AbortSignal.timeout(20000),
    });
  } catch (error) {
    throw new Error('NSE could not be reached: ' + String((error as Error)?.message ?? error).slice(0, 150));
  }
  if (res.status === 404) {
    await res.body?.cancel();
    return null;
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`NSE refused the price file for ${date} (HTTP ${res.status})`);
  }
  const text = await res.text();
  if (!/^\s*SYMBOL\s*,/i.test(text)) throw new Error(`NSE sent something other than the price file for ${date}`);
  return text;
}
// The first file that exists among the dates, newest first.
async function firstFile(dates: string[], symbols: string[]): Promise<NseDay | null> {
  for (const date of dates) {
    const text = await nseFile(date);
    if (text) return nseClosesFromCsv(text, new Set(symbols));
  }
  return null;
}

// Stores the closes found and marks the symbols that were not there. Returns how many were stored.
async function store(day: NseDay, symbols: string[]) {
  const rows = [...day.closes.values()].map((c) => ({
    symbol: c.symbol,
    trade_date: day.tradeDate,
    close_price: c.close,
    series: c.series,
  }));
  if (rows.length) {
    const { error } = await v2.from('nse_closes').upsert(rows, { onConflict: 'symbol,trade_date' });
    if (error) throw new Error('Could not save the prices: ' + error.message);
  }
  const missing = symbols.filter((s) => !day.closes.has(s));
  if (missing.length) {
    const { error } = await v2
      .from('nse_not_found')
      .upsert(missing.map((symbol) => ({ symbol, trade_date: day.tradeDate })), {
        onConflict: 'symbol,trade_date',
        ignoreDuplicates: true,
      });
    if (error) throw new Error('Could not save the stocks NSE does not list: ' + error.message);
  }
  return { saved: rows.length, missing };
}

async function record(run: Record<string, unknown>) {
  const { error } = await v2.from('nse_price_runs').insert(run);
  if (error) console.error('nse-prices: could not record the run', error);
  // Runs older than 90 days are of no further use.
  await v2.from('nse_price_runs').delete().lt('run_at', new Date(Date.now() - 90 * 86400e3).toISOString());
}

async function refresh(source: 'schedule' | 'manual') {
  const run = {
    source,
    trade_date: null as string | null,
    dates_read: [] as string[],
    symbols: 0,
    prices_saved: 0,
    missing: [] as string[],
    error: null as string | null,
  };
  try {
    const { data: needs, error } = await v2.rpc('nse_price_needs');
    if (error) throw new Error('Could not read the stock lists: ' + error.message);
    const active: string[] = needs?.active ?? [];
    const past: { date: string; symbols: string[] }[] = needs?.past ?? [];
    run.symbols = active.length;
    if (active.length) {
      const day = await firstFile(latestCandidates(), active);
      if (!day) throw new Error('NSE has no price file for the last few trading days.');
      const stored = await store(day, active);
      run.trade_date = day.tradeDate;
      run.dates_read.push(day.tradeDate);
      run.prices_saved += stored.saved;
      run.missing = stored.missing;
    }
    for (const need of past.slice(0, PAST_DAYS_PER_RUN)) {
      // No file in the week up to that day (older than NSE keeps): marked not found, not retried.
      const day = (await firstFile(weekdaysBack(need.date, 6), need.symbols)) ?? {
        tradeDate: need.date,
        closes: new Map(),
      };
      const stored = await store(day, need.symbols);
      run.dates_read.push(day.tradeDate);
      run.prices_saved += stored.saved;
    }
  } catch (error) {
    run.error = String((error as Error)?.message ?? error).slice(0, 300);
  }
  await record(run);
  if (run.error) throw new HttpError(502, run.error);
  return {
    tradeDate: run.trade_date,
    pricesSaved: run.prices_saved,
    notOnNse: run.missing,
    datesRead: run.dates_read,
  };
}

Deno.serve(withCors(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return reply(405, { error: 'Use POST.' });
  try {
    const body = await req.json().catch(() => ({}));
    if (body.action === 'cron') {
      const given = req.headers.get('x-cron-secret');
      if (!given || !CRON_SECRETS.some((secret) => sameSecret(given, secret)))
        return reply(401, { error: 'Not allowed.' });
      return reply(200, await refresh('schedule'));
    }
    if (body.action === 'refresh') {
      await researchCaller(req);
      return reply(200, await refresh('manual'));
    }
    return reply(400, { error: 'Unknown action.' });
  } catch (error) {
    if (error instanceof HttpError) return reply(error.status, { error: error.message });
    console.error(error);
    return reply(500, { error: 'NSE price service error.' });
  }
}));
