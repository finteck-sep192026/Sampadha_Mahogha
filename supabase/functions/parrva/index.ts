// CARE PaRRVA reporting for Sampadha v2 research reports (RA API document 0.0.3).
//
//   POST { action: 'check' }            → probes the PDC endpoint (signs in only with signIn: true);
//                                          sends no recommendation.
//   POST { action: 'submit', reportId }
//        → Multi report: the Strategy API payload from its saved legs (rows sharing an AdviceName
//          are one strategy). Cash report: the Portfolio API payload from its rows (rows sharing a
//          PortfolioName are one portfolio, whose weightages add up to 1).
//          Gets a PaRRVA token and posts the encrypted payload to PDC. Every attempt is stored in
//          v2.parrva_submissions.
//
// Requests are JWE-encrypted (RSA-OAEP-256 + A256GCM) exactly as in PaRRVA's Postman collection:
// the token request with the PaRRVA public key, the PDC requests with the PDC public key.
// Credentials live in Edge Function secrets, never in the browser:
//   PARRVA_USERNAME (Enrolment ID), PARRVA_PASSWORD
//   optional PARRVA_AUTH_URL, PARRVA_STRATEGY_URL to override the documented endpoints
//   PDC_RELAY_KEY: NSE PDC answers whitelisted IPs only and Edge Functions have no fixed outgoing
//     IP, so with this key set the PDC calls go through the fixed-IP relay on the Hostinger site
//     (Sampadha-v2/relay/v1, which only forwards to the documented Strategy and Portfolio URLs);
//     optional PDC_RELAY_URL overrides its address
import { createClient } from 'npm:@supabase/supabase-js@2';

const AUTH_URL =
  Deno.env.get('PARRVA_AUTH_URL') ?? 'https://careparrva.com/api/parrva/pdc/auth/authenticate';
const RELAY_KEY = Deno.env.get('PDC_RELAY_KEY')?.trim();
const RELAY_URL = (
  Deno.env.get('PDC_RELAY_URL') ?? 'https://racrm.fintecindia.com/relay/v1'
).replace(/\/+$/, '');
const STRATEGY_URL = RELAY_KEY
  ? 'https://pdc.nseasl.com/advice/rainput/strategy'
  : (Deno.env.get('PARRVA_STRATEGY_URL') ?? 'https://pdc.nseasl.com/advice/rainput/strategy');
const PORTFOLIO_URL = 'https://pdc.nseasl.com/advice/rainput/portfolio';
// Each PDC API: its direct URL and its route on the relay.
const PDC = {
  strategy: { url: STRATEGY_URL, relayRoute: '/pdc/strategies' },
  portfolio: { url: PORTFOLIO_URL, relayRoute: '/pdc/portfolios' },
} as const;
type PdcApi = keyof typeof PDC;
// NSE's PDC edge drops requests it does not accept without answering; never wait on it forever.
const TIMEOUT_MS = 20000;
// Identify this application honestly to PaRRVA/NSE instead of the runtime's generic client name.
const USER_AGENT = 'Sampadha-RA-Portal/1.0 (+https://racrm.fintecindia.com)';
// Relay errors that prove the filing never left the relay for NSE. Anything else that goes wrong
// once the filing is on its way leaves the outcome unknown.
const RELAY_NOTHING_SENT = new Set([
  'upstream_connect_timeout',
  'upstream_no_connection',
  'unauthorized',
  'rate_limited',
  'invalid_json',
  'payload_too_large',
  'unsupported_media_type',
  'invalid_pdc_authorization',
  'curl_missing',
  'not_found',
  'method_not_allowed',
]);
const timedOut = (error: unknown) =>
  error instanceof DOMException && ['TimeoutError', 'AbortError'].includes(error.name);
// Public keys from the PaRRVA API pack (parrva.pem and pdc_public_key.pem).
const PARRVA_PUBLIC_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAtCTj4Oo+RbfXCWXuLLMIMSZVwy6nG4a0T3y5ALW2w7nDCk/SWmd1HMvj6R92Pk8ta1P3HNgmGvWikUMiAOgPNBe35mT0SUv7mFTcSQeTKnhto7tbr2R+hnwA/7o2Fn1iEqcqNdz4fSSULGaloVv/amwPVwKH1z0RQgaLjtvBTKwKxP6LUOJnUo0G9BuH0eNHfmG4En9sYZgs4sAyKK1a6oz+qDYatp2Bv/JRf0Kjnxi7GtiiKhCUWgW5jDIY42Q5D1Gsld8xeUeYYS6A1D/wu0WqJp1oJ9pEV5D+oRdQotYKQqoTllBaJ4NmsigfNr5a9/3UvDY5F7s7MnYhuMSkDQIDAQAB';
const PDC_PUBLIC_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAojQVs6yFZR/Gs46x6wqc8m1aeaSX3hXHvRDGKeEsJ7/Umb5GmPkUdlximFEPTyhCYSfR4WwtO4B3VaUStX35JbUoeRwFFuz+z4ZR1Dr1CyKrnLthhcyG7WFxZ1nITXVI32ZTBZFskpcQ/JGO0y/d9KbuVoLRU2r6IIoK3sfh4FhOkpmnyZA+jbuAU0ayUsjjHvbBcGja0Q3MOLlasxavlmPWLrUkVV7Gp79p4edONXw81yG6b+WeJhjUqs8M3hxmFJpPA4GfOYze8q0kA++ieEZIe30L4Te8GwkDYcNk1SBDScVHEcr+pwGoJB4DoCBODvSSzKn4G42z7ZKdmi1ppQIDAQAB';

const cors = {
  'Access-Control-Allow-Origin': Deno.env.get('ALLOWED_ORIGIN') ?? '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json' },
  });
class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
// An error raised by the relay itself (header X-Relay-Error), as opposed to an answer from PDC.
class RelayError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

const admin = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  { auth: { persistSession: false, autoRefreshToken: false } },
);
const v2 = admin.schema('v2');

// ───────────── JWE (compact): RSA-OAEP-256 key wrap, A256GCM content ─────────────
const b64url = (bytes: Uint8Array) => {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
async function encryptJwe(plaintext: string, spkiBase64: string) {
  const spki = Uint8Array.from(atob(spkiBase64), (c) => c.charCodeAt(0));
  const publicKey = await crypto.subtle.importKey(
    'spki',
    spki,
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['encrypt'],
  );
  const cek = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const encryptedKey = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'RSA-OAEP' },
      publicKey,
      await crypto.subtle.exportKey('raw', cek),
    ),
  );
  const header = b64url(
    new TextEncoder().encode(JSON.stringify({ alg: 'RSA-OAEP-256', enc: 'A256GCM' })),
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(header) },
      cek,
      new TextEncoder().encode(plaintext),
    ),
  );
  const ciphertext = sealed.slice(0, sealed.length - 16),
    tag = sealed.slice(sealed.length - 16);
  return [header, b64url(encryptedKey), b64url(iv), b64url(ciphertext), b64url(tag)].join('.');
}

async function readBody(res: Response) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 2000) };
  }
}
const parrvaMessage = (body: Record<string, unknown>) => {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  return (
    messages
      .map((m: Record<string, unknown>) =>
        [m.errcode, m.field, m.message].filter(Boolean).join(' '),
      )
      .filter(Boolean)
      .join('; ') ||
    (typeof body?.message === 'string' ? body.message : '') ||
    (typeof body?.raw === 'string' ? body.raw.slice(0, 200) : '')
  );
};

// ───────────── PaRRVA calls ─────────────
async function parrvaToken() {
  const username = Deno.env.get('PARRVA_USERNAME')?.trim(),
    password = Deno.env.get('PARRVA_PASSWORD');
  if (!username || !password)
    throw new HttpError(503, 'CARE PaRRVA is not configured on the server yet.');
  const jwe = await encryptJwe(
    JSON.stringify({ username, password, role: 'RA' }),
    PARRVA_PUBLIC_KEY,
  );
  const res = await fetch(AUTH_URL, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    method: 'POST',
    headers: { accept: '*/*', 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
    body: JSON.stringify({ data: jwe }),
  });
  const body = await readBody(res);
  const token = body?.data?.jwe ?? body?.data?.token;
  if (!res.ok || body?.status === 'error' || !token)
    throw new HttpError(
      502,
      'CARE PaRRVA sign-in failed' +
        (parrvaMessage(body) ? ': ' + parrvaMessage(body) : ' (HTTP ' + res.status + ')'),
    );
  return token as string;
}

// POSTs a body to a PDC API: through the fixed-IP relay when PDC_RELAY_KEY is set, otherwise
// directly. Returns PDC's response; relay failures throw RelayError.
async function postPdc(api: PdcApi, body: string, token?: string) {
  if (!RELAY_KEY)
    return fetch(PDC[api].url, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      method: 'POST',
      headers: {
        accept: '*/*',
        'Content-Type': 'application/json',
        'User-Agent': USER_AGENT,
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body,
    });
  const res = await fetch(RELAY_URL + PDC[api].relayRoute, {
    // The relay waits up to 20 seconds for PDC; leave it time to report that.
    signal: AbortSignal.timeout(TIMEOUT_MS + 8000),
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': USER_AGENT,
      'X-Relay-Key': RELAY_KEY,
      ...(token ? { 'X-PDC-Authorization': 'Bearer ' + token } : {}),
    },
    body,
  });
  if (res.headers.get('X-Relay-Upstream') === 'pdc') return res;
  const answer = await readBody(res);
  throw new RelayError(
    res.headers.get('X-Relay-Error') ?? 'http_' + res.status,
    typeof answer?.error?.message === 'string'
      ? answer.error.message
      : 'The relay answered HTTP ' + res.status + '.',
  );
}
// The address NSE sees the Strategy call coming from (the relay's, when it is used).
async function egressIp() {
  try {
    const res = RELAY_KEY
      ? await fetch(RELAY_URL + '/egress-ip', {
          signal: AbortSignal.timeout(15000),
          headers: { 'User-Agent': USER_AGENT, 'X-Relay-Key': RELAY_KEY },
        })
      : await fetch('https://api.ipify.org?format=json', { signal: AbortSignal.timeout(5000) });
    const answer = await readBody(res);
    return typeof answer?.ip === 'string' ? answer.ip : (answer?.error?.message ?? 'unknown');
  } catch {
    return 'unknown';
  }
}

// Rows sharing an AdviceName are one strategy; each row is a leg (Strategy API, section 6.6).
function strategyPayload(legs: Record<string, unknown>[]) {
  const groups = new Map<string, Record<string, unknown>>();
  for (const l of legs) {
    let group = groups.get(l.advice_name as string);
    if (!group) {
      group = {
        ProductName: l.product,
        AdviceName: l.advice_name,
        ExchangeName: l.exchange_name,
        StrategyName: l.strategy_name,
        IfIntraday: l.if_intraday,
        strategyDetails: [] as Record<string, unknown>[],
      };
      groups.set(l.advice_name as string, group);
    }
    (group.strategyDetails as Record<string, unknown>[]).push({
      PriceType: l.price_type,
      BuyOrSell: l.side,
      Instrument: l.instrument,
      CEorPE: l.option_type ?? null,
      ContractName: l.contract_name,
      ContractExpiryDate: l.expiry,
      // Prices the analyst left out (allowed for non-intraday legs, stop-loss for all) go as null.
      EntryPriceStart: l.initiation_price == null ? null : Number(l.initiation_price),
      EntryPriceEnd: l.entry_price_end == null ? null : Number(l.entry_price_end),
      Lot: l.lots,
      TargetPrice: l.t1 == null ? null : Number(l.t1),
      StopLoss: l.stop_loss == null ? null : Number(l.stop_loss),
      ExitPrice: l.exit_price == null ? null : Number(l.exit_price),
      OptionStrikePrice: l.strike == null ? null : Number(l.strike),
      LegId: Number(l.leg_ref),
    });
  }
  return [...groups.values()];
}

// Rows sharing a PortfolioName are one portfolio, each row a holding (Portfolio API, section 2.4).
function portfolioPayload(rows: Record<string, unknown>[]) {
  const groups = new Map<string, Record<string, unknown>>();
  for (const r of rows) {
    let group = groups.get(r.portfolio_name as string);
    if (!group) {
      group = {
        ProductName: r.product_name,
        PortfolioName: r.portfolio_name,
        PortfolioType: r.portfolio_type,
        StopPortfolio: r.stop_portfolio,
        details: [] as Record<string, unknown>[],
      };
      groups.set(r.portfolio_name as string, group);
    }
    (group.details as Record<string, unknown>[]).push({
      ISIN: r.isin,
      Weightage: Number(r.weightage),
      ExchangeName: r.exchange_name,
      IfMutualFund: r.if_mutual_fund,
    });
  }
  return [...groups.values()];
}
// PaRRVA's portfolio rules ("The weightage of portfolios should be 1"; the submission form: "minimum
// 2 distinct securities and maximum up to 100"): what is wrong with the first failing portfolio, or ''.
function portfolioProblem(payload: Record<string, unknown>[]) {
  for (const p of payload) {
    const details = p.details as { ISIN: string; Weightage: number }[],
      total = details.reduce((sum, d) => sum + d.Weightage, 0),
      distinct = new Set(details.map((d) => d.ISIN)).size;
    if (Math.abs(total - 1) > 0.0005)
      return `The weightages of portfolio "${p.PortfolioName}" add up to ${total.toFixed(4)}; CARE PaRRVA needs exactly 1.`;
    if (distinct < 2 || distinct > 100)
      return `Portfolio "${p.PortfolioName}" has ${distinct} distinct securities; CARE PaRRVA needs 2 to 100.`;
  }
  return '';
}

// Multi: the Strategy API payload from the report's legs.
async function multiPayload(reportId: string) {
  const { data: legs } = await v2
    .from('research_legs')
    .select('*')
    .eq('report_id', reportId)
    .order('position');
  if (!legs?.length) throw new HttpError(400, 'This report has no recommendation legs.');
  const missing = legs.find(
    (l) =>
      !l.advice_name ||
      !l.strategy_name ||
      !l.instrument ||
      !l.price_type ||
      !l.leg_ref,
  );
  if (missing)
    throw new HttpError(
      400,
      'Leg ' +
        missing.position +
        ' is missing PaRRVA Strategy fields. Recreate the report from the advice CSV.',
    );
  const payload = strategyPayload(legs);
  return {
    api: 'strategy' as PdcApi,
    payload,
    counts: { strategies: payload.length, legs: legs.length },
  };
}

// Cash: the Portfolio API payload from the report's rows.
async function cashPayload(reportId: string) {
  const { data: rows } = await v2
    .from('cash_report_rows')
    .select('*')
    .eq('report_id', reportId)
    .order('position');
  if (!rows?.length) throw new HttpError(400, 'This report has no portfolio rows.');
  const payload = portfolioPayload(rows);
  const problem = portfolioProblem(payload);
  if (problem) throw new HttpError(400, problem);
  return {
    api: 'portfolio' as PdcApi,
    payload,
    counts: { portfolios: payload.length, holdings: rows.length },
  };
}

// ───────────── caller and report checks ─────────────
// The sign-in code (login-code function) must be done for this session, unless the session was
// opened from an emailed link: the same rule the database applies (migration 20261028010000).
async function signInCodeDone(token: string, userId: string) {
  const part = token.split('.')[1] ?? '';
  const claims = JSON.parse(
    atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=')),
  );
  const viaEmail = ['otp', 'recovery', 'magiclink', 'invite', 'email/signup'];
  if ((claims.amr ?? []).some((a: { method?: string }) => viaEmail.includes(a.method ?? '')))
    return true;
  const { data } = await v2.rpc('login_session_verified', {
    p_session: claims.session_id,
    p_user: userId,
  });
  return data === true;
}

async function caller(req: Request) {
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) throw new HttpError(401, 'Sign in again.');
  if (!(await signInCodeDone(token, data.user.id)))
    throw new HttpError(401, 'Enter the sign-in code we emailed you, then try again.');
  const { data: profile } = await v2
    .from('profiles')
    .select('id, login_id, role, is_active')
    .eq('id', data.user.id)
    .maybeSingle();
  if (!profile?.is_active || !['ra', 'admin'].includes(profile.role))
    throw new HttpError(403, 'Research workspace access required.');
  return profile;
}

// A database write that must not be lost: tried up to three times, and logged if it still fails.
async function saved(what: string, write: () => PromiseLike<{ error: unknown }>) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const { error } = await write();
    if (!error) return true;
    console.error('parrva: could not save ' + what + ' (attempt ' + attempt + ')', error);
  }
  return false;
}

async function submit(profile: Awaited<ReturnType<typeof caller>>, body: Record<string, unknown>) {
  const reportId = body.reportId;
  if (typeof reportId !== 'string' || !/^[0-9a-f-]{36}$/.test(reportId))
    throw new HttpError(400, 'Unknown report.');
  const { data: report } = await v2
    .from('research_reports')
    .select('id, report_ref, author_id, segment, esign_status, parrva_status')
    .eq('id', reportId)
    .maybeSingle();
  if (!report || (profile.role !== 'admin' && report.author_id !== profile.id))
    throw new HttpError(404, 'Report not found.');
  if (!['Multi', 'Cash'].includes(report.segment))
    throw new HttpError(400, 'Only Multi and Cash Segment reports are sent to CARE PaRRVA.');
  // Multi goes to CARE PaRRVA first, before the Aadhaar eSign (user's order, 30 Oct 2026); Cash
  // reports are still signed first.
  if (report.segment === 'Cash' && report.esign_status !== 'Signed')
    throw new HttpError(409, 'Complete the Aadhaar eSign before sending to CARE PaRRVA.');
  if (report.parrva_status === 'Submitted')
    throw new HttpError(409, 'This report was already submitted to CARE PaRRVA.');

  const { api, payload, counts } =
    report.segment === 'Cash' ? await cashPayload(report.id) : await multiPayload(report.id);
  // Take the report for this one submission (v2.parrva_claim locks the row), so a double click or a
  // second tab cannot file it with NSE twice.
  const { data: claim, error: claimError } = await v2.rpc('parrva_claim', { p_report: report.id });
  if (claimError) {
    console.error('parrva: claim failed', claimError);
    throw new HttpError(500, 'Could not start the CARE PaRRVA submission. Try again.');
  }
  if (claim?.result === 'submitted')
    throw new HttpError(409, 'This report was already submitted to CARE PaRRVA.');
  if (claim?.result === 'busy')
    throw new HttpError(
      409,
      'This report is being sent to CARE PaRRVA right now. Wait a minute, then open it again to see the result.',
    );
  if (claim?.result === 'unknown')
    throw new HttpError(
      409,
      'The last attempt may have reached NSE. An Admin has to check CARE PaRRVA and record what it shows before this report is sent again.',
    );
  if (claim?.result !== 'ok') throw new HttpError(404, 'Report not found.');
  const release = () =>
    saved('the released claim', () =>
      v2
        .from('research_reports')
        .update({ parrva_status: claim.previous === 'Failed' ? 'Failed' : 'Not sent', parrva_claimed_at: null })
        .eq('id', report.id)
        .eq('parrva_status', 'Submitting'),
    );

  let httpStatus: number | null = null,
    // False while signing in to PaRRVA: a failure there sent no advice anywhere.
    sentToPdc = false,
    response: Record<string, unknown> = {},
    ok = false,
    // The filing left this server and no answer came back: NSE may or may not have it.
    unknown = false,
    message = '';
  try {
    const token = await parrvaToken();
    const jwe = await encryptJwe(JSON.stringify(payload), PDC_PUBLIC_KEY);
    sentToPdc = true;
    const res = await postPdc(api, JSON.stringify([{ data: jwe }]), token);
    httpStatus = res.status;
    response = await readBody(res);
    ok = res.ok && response?.status !== 'error' && response?.success !== false;
    // A gateway in front of PDC answering 502/503/504 says nothing about whether PDC took the filing.
    unknown = !ok && [502, 503, 504].includes(res.status) && !parrvaMessage(response);
    message = ok
      ? 'Accepted by CARE PaRRVA'
      : unknown
        ? 'NSE PDC answered HTTP ' +
          res.status +
          ' with no result, so it is not known whether the filing was received. An Admin has to check CARE PaRRVA before it is sent again.'
        : 'CARE PaRRVA rejected the submission' +
          (parrvaMessage(response) ? ': ' + parrvaMessage(response) : ' (HTTP ' + res.status + ')');
  } catch (error) {
    message =
      error instanceof HttpError
        ? error.message
        : error instanceof RelayError
          ? error.code === 'upstream_timeout'
            ? 'NSE PDC did not answer the relay within 20 seconds. Ask CARE PaRRVA / NSE to whitelist the relay IP.'
            : 'The PDC relay failed: ' + error.message
          : timedOut(error)
            ? 'NSE PDC did not answer within 20 seconds. Ask CARE PaRRVA to confirm this server can reach the PDC API.'
            : 'Could not reach CARE PaRRVA.';
    // Once the filing is on its way, only proof that it was never delivered makes this a plain
    // failure: an error of our own, or the relay saying it did not connect or refused the call.
    // A timeout, a broken connection or an unreadable answer leaves the outcome unknown.
    unknown =
      sentToPdc &&
      !(error instanceof HttpError) &&
      !(error instanceof RelayError && RELAY_NOTHING_SENT.has(error.code));
    if (unknown)
      message =
        'No answer came back from NSE PDC, so it is not known whether the filing was received. An Admin has to check CARE PaRRVA before it is sent again.';
    response = { error: message };
    if (error instanceof HttpError && error.status === 503) {
      // Not set up on this server: nothing was sent, so the report goes back to how it was.
      await release();
      throw error;
    }
  }

  // The attempt is recorded first: an accepted attempt on record is what stops a second filing
  // (v2.parrva_claim), even if the status below cannot be saved.
  const recorded = await saved('the submission record', () =>
    v2.from('parrva_submissions').insert({
      report_id: report.id,
      endpoint: RELAY_KEY ? PDC[api].url + ' via ' + RELAY_URL : PDC[api].url,
      request_payload: payload,
      http_status: httpStatus,
      response,
      ok,
      submitted_by: profile.id,
    }),
  );
  const submittedAt = new Date().toISOString();
  const statusSaved = await saved('the report status', () =>
    v2
      .from('research_reports')
      .update({
        parrva_status: ok ? 'Submitted' : 'Failed',
        parrva_submitted_at: ok ? submittedAt : null,
        parrva_message: message.slice(0, 500),
        parrva_claimed_at: null,
        parrva_outcome_unknown: unknown,
      })
      .eq('id', report.id),
  );
  await saved('the audit entry', () =>
    v2.from('audit_log').insert({
      actor_id: profile.id,
      actor_login: profile.login_id,
      action: ok ? 'report.parrva_submitted' : unknown ? 'report.parrva_unknown' : 'report.parrva_failed',
      entity: 'research_report',
      entity_ref: report.report_ref,
      detail: { api, ...counts, http_status: httpStatus },
    }),
  );
  if (ok && !recorded && !statusSaved)
    throw new HttpError(
      500,
      'CARE PaRRVA accepted this report, but the portal could not record it. Do not send it again: tell your administrator.',
    );
  if (!ok) throw new HttpError(502, message);
  return { status: 'Submitted', submittedAt, api, ...counts };
}

// Connection check without sending any recommendation: probes the PDC Strategy endpoint with an
// empty, unauthenticated POST (no data), which shows whether PDC answers this server, and signs in
// to PaRRVA only when asked (signIn: true), since repeated failed logins can lock the account.
async function check(body: Record<string, unknown>) {
  let pdc: Record<string, unknown>;
  try {
    const res = await postPdc('strategy', '[]');
    pdc = { reachable: true, http_status: res.status, body: (await res.text()).slice(0, 300) };
  } catch (error) {
    pdc = {
      reachable: false,
      error:
        error instanceof RelayError
          ? 'relay: ' + error.code + ' (' + error.message + ')'
          : timedOut(error)
            ? 'no answer within 20 seconds'
            : String(error).slice(0, 300),
    };
  }
  let signIn = 'not attempted';
  if (body.signIn === true) {
    try {
      await parrvaToken();
      signIn = 'ok';
    } catch (error) {
      signIn = error instanceof Error ? error.message : String(error);
    }
  }
  return {
    parrva_sign_in: signIn,
    pdc,
    strategy_url: STRATEGY_URL,
    relay: RELAY_KEY ? RELAY_URL : 'not used (PDC_RELAY_KEY is not set)',
    // The address NSE sees the Strategy call coming from: the one to whitelist.
    egress_ip: await egressIp(),
  };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return reply(405, { error: 'Use POST.' });
  try {
    const profile = await caller(req);
    const body = await req.json().catch(() => ({}));
    if (body.action === 'submit') return reply(200, await submit(profile, body));
    if (body.action === 'check') return reply(200, await check(body));
    return reply(400, { error: 'Unknown action.' });
  } catch (error) {
    if (error instanceof HttpError) return reply(error.status, { error: error.message });
    console.error(error);
    return reply(500, { error: 'PaRRVA service error.' });
  }
});
