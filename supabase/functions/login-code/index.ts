// Sampadha v2 sign-in code: the second step after the password.
//
//   POST { action: 'send' }          → emails a 6-digit code to the signed-in person's own address.
//   POST { action: 'verify', code }  → checks it; on success this session may use the portal.
//   POST { action: 'request', identifier }
//        → sign in with an email code, no password: nobody is signed in yet. Emails a one-time
//          Supabase Auth code to the active account with that login ID or email; the sign-in page
//          verifies it itself (auth.verifyOtp). The answer is the same whether or not an account
//          matched. This caller has only the publishable key (the gateway lets it through);
//          'send' and 'verify' check the person's JWT themselves.
//   POST { action: 'password', identifier, password }   → { session } for a correct password
//   POST { action: 'email-code', identifier, code }     → { session } for a correct emailed code
//        → nobody is signed in yet. The account's email is looked up here and never sent to the
//          browser (v2.resolve_login is service-role only since 20261127010000).
//
// The three no-sign-in actions take the same time whether or not the ID exists: 'request' answers
// at once and sends the email afterwards, and 'password' / 'email-code' never answer faster than
// ANSWER_FLOOR_MS. Wrong tries are also counted here (migration 20261207000000), over 15 minutes:
// passwords, 10 for one ID or 40 from one network address; email codes, 10 for one ID from one
// network address or 40 from that address. A code is never refused for the ID alone, so nobody
// else's wrong tries can stop a person signing in with their emailed code.
//
// For 'send' and 'verify' the caller has just signed in with their password (their JWT). The code is
// sent by SMTP from the KYC mailbox (_shared/smtp.ts: SMTP_HOST, SMTP_KYC_USERNAME, SMTP_KYC_PASSWORD,
// MAIL_FROM_KYC) and stored only as an HMAC; it lasts 10 minutes and allows 5 tries. Enforcement is in
// the database (migration 20261028010000_v2_login_code.sql): until verify succeeds, every v2 API
// request and file in v2-research is refused for this session.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { withCors } from '../_shared/http.ts';
import { sender } from '../_shared/smtp.ts';

// Client onboarding and account mail goes from the KYC mailbox (_shared/smtp.ts).
const KYC = sender('kyc');
const FROM = KYC?.from;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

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
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const admin = createClient(Deno.env.get('SUPABASE_URL')!, SERVICE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const v2 = admin.schema('v2');
const transport = KYC?.transport ?? null;

declare const EdgeRuntime: { waitUntil(work: Promise<unknown>): void } | undefined;
const ANSWER_FLOOR_MS = 900;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
// Runs the work, and answers (or fails) no sooner than the floor.
async function steady<T>(work: () => Promise<T>, floorMs = ANSWER_FLOOR_MS): Promise<T> {
  const started = Date.now();
  try {
    return await work();
  } finally {
    await sleep(Math.max(0, floorMs - (Date.now() - started)));
  }
}

async function sha256(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
// The caller's network address as the platform reports it: Cloudflare's header when present, else
// the last hop added to x-forwarded-for (earlier entries can be typed in by the caller). '' when
// neither is there; then nothing is counted against an address.
function callerAddress(req: Request) {
  const direct = (req.headers.get('cf-connecting-ip') ?? '').trim();
  if (direct) return direct;
  const hops = (req.headers.get('x-forwarded-for') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return hops[hops.length - 1] ?? '';
}
// What tries are counted against, stored only as hashes. The first key is allowed 10 tries and the
// second 40 (v2.login_attempt_begin). Passwords: the ID as typed, then the address. Email codes:
// the ID from this address, then the address; never the ID alone.
async function attemptKeys(req: Request, body: Record<string, unknown>, kind: 'password' | 'code') {
  const identifier = String(body.identifier ?? '').trim().toLowerCase().slice(0, 200);
  const ip = callerAddress(req);
  const keys =
    kind === 'password'
      ? ['pw:id:' + identifier, ip ? 'pw:ip:' + ip : null]
      : [ip ? 'code:id:' + identifier + '|ip:' + ip : null, ip ? 'code:ip:' + ip : null];
  return Promise.all(keys.map((k) => (k ? sha256(k) : null)));
}
// Counts this try before it is made, in one step with the check, so a burst of tries at the same
// moment cannot all slip under the limit. Returns what to hand back if the try succeeds.
// A counter that cannot be reached must not stop people signing in: it is logged and let through.
async function beginAttempt(keys: (string | null)[], refused: string) {
  const { data, error } = await v2.rpc('login_attempt_begin', { p_keys: keys });
  if (error) {
    console.error('login throttle', error.message);
    return null;
  }
  if (data === null) throw new HttpError(429, refused);
  return data as number[];
}
// A try that succeeded is not a wrong try: its count is taken back.
async function attemptSucceeded(ids: number[] | null) {
  if (!ids?.length) return;
  const { error } = await v2.rpc('login_attempt_ok', { p_ids: ids });
  if (error) console.error('login throttle', error.message);
}

// The JWT was already checked by auth.getUser; this only reads its session_id claim.
function sessionId(token: string) {
  const part = token.split('.')[1] ?? '';
  const json = atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '='));
  const id = JSON.parse(json).session_id;
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) throw new HttpError(401, 'Sign in again.');
  return id;
}

async function caller(req: Request) {
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) throw new HttpError(401, 'Sign in again.');
  const { data: profile } = await v2
    .from('profiles')
    .select('id, login_id, full_name, email, is_active')
    .eq('id', data.user.id)
    .maybeSingle();
  if (!profile?.is_active) throw new HttpError(403, 'This account has no portal access.');
  return { profile, session: sessionId(token) };
}

// HMAC of session + code with the service key: a stolen table row is useless on its own.
async function codeHash(session: string, code: string) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(SERVICE_KEY),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(session + ':' + code));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function send(who: Awaited<ReturnType<typeof caller>>) {
  if (!transport) throw new HttpError(503, 'Email is not set up on the server, so no code can be sent.');
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
  const { data: stored, error } = await v2.rpc('login_code_store', {
    p_session: who.session,
    p_user: who.profile.id,
    p_hash: await codeHash(who.session, code),
  });
  if (error) throw new HttpError(500, 'Could not prepare a sign-in code.');
  if (!stored?.stored)
    throw new HttpError(
      429,
      stored?.reason === 'too_soon'
        ? 'A code was sent a moment ago. Check your email, or ask for a new one in 30 seconds.'
        : 'Too many codes were requested. Wait 15 minutes and sign in again.',
    );
  const { profile } = who;
  const subject = `${code} is your Sampadha sign-in code`;
  const text = `Hello ${profile.full_name},\n\nYour Sampadha sign-in code is ${code}. It expires in 10 minutes.\n\nIf you did not just sign in, someone may know your password: change it and tell your Sampadha administrator.\n\nSampadha`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.55;color:#13233a"><p>Hello ${profile.full_name.replace(/[&<>"]/g, '')},</p><p>Your Sampadha sign-in code is</p><p style="font-size:28px;font-weight:700;letter-spacing:6px;margin:8px 0 14px">${code}</p><p style="color:#5b6b80">It expires in 10 minutes. If you did not just sign in, someone may know your password: change it and tell your Sampadha administrator.</p><p>Sampadha</p></div>`;
  try {
    await transport.sendMail({ from: FROM, to: { name: profile.full_name, address: profile.email }, subject, text, html });
  } catch (err) {
    throw new HttpError(502, 'The sign-in code could not be emailed: ' + String((err as Error)?.message ?? err).slice(0, 200));
  }
  return { sentTo: profile.email.replace(/^(.)[^@]*/, '$1•••'), expiresInSeconds: 600 };
}

async function verify(who: Awaited<ReturnType<typeof caller>>, body: Record<string, unknown>) {
  const code = String(body.code ?? '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(code)) throw new HttpError(400, 'Enter the 6-digit code from the email.');
  const { data: result, error } = await v2.rpc('login_code_check', {
    p_session: who.session,
    p_user: who.profile.id,
    p_hash: await codeHash(who.session, code),
  });
  if (error) throw new HttpError(500, 'Could not check the code.');
  if (result === 'ok') return { verified: true };
  throw new HttpError(
    result === 'wrong' ? 400 : 410,
    {
      wrong: 'That code is not right. Check the latest email and try again.',
      expired: 'That code has expired. Send a new one.',
      locked: 'Too many wrong tries. Send a new code.',
      none: 'No code is waiting for this sign-in. Send a new one.',
    }[result as string] ?? 'Could not check the code.',
  );
}

// Sign in with an email code (no password). Supabase Auth makes the code (a magic-link OTP, so it
// works once and lasts Auth's email OTP expiry: 8 digits, 5 minutes on this project); we email it
// from the Sampadha mailbox.
async function request(body: Record<string, unknown>) {
  const identifier = String(body.identifier ?? '').trim();
  if (!identifier || identifier.length > 200)
    throw new HttpError(400, 'Enter your client ID, staff ID or email address.');
  if (!transport) throw new HttpError(503, 'Email is not set up on the server, so no code can be sent.');
  // The look-up and the email happen after the answer has gone, so the answer takes the same time
  // for an ID that exists and one that does not. A failure is logged; the person sees no code
  // arrive and asks again.
  const work = requestSend(identifier).catch((err) => console.error('email sign-in code', err));
  if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(work);
  else await work;
  return { requested: true };
}

async function requestSend(identifier: string) {
  const answer = { requested: true };
  const { data: email } = await v2.rpc('resolve_login', { identifier });
  if (!email) return answer;
  const { data: profile } = await v2
    .from('profiles')
    .select('id, full_name, email')
    .eq('email', email)
    .eq('is_active', true)
    .maybeSingle();
  if (!profile) return answer;
  const { data: allowed, error } = await v2.rpc('login_email_send', { p_user: profile.id });
  if (error) throw new HttpError(500, 'Could not prepare a sign-in code.');
  if (allowed !== 'ok') return answer;
  const { data: link, error: linkError } = await admin.auth.admin.generateLink({
    type: 'magiclink',
    email: profile.email,
  });
  const code = link?.properties?.email_otp;
  if (linkError || !code) throw new HttpError(500, 'Could not prepare a sign-in code.');
  const subject = `${code} is your Sampadha sign-in code`;
  const text = `Hello ${profile.full_name},\n\nYour Sampadha sign-in code is ${code}. Enter it on the sign-in page; it works once and expires in 5 minutes.\n\nIf you did not ask to sign in, ignore this email: nobody can use the code without your mailbox.\n\nSampadha`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.55;color:#13233a"><p>Hello ${profile.full_name.replace(/[&<>"]/g, '')},</p><p>Your Sampadha sign-in code is</p><p style="font-size:28px;font-weight:700;letter-spacing:6px;margin:8px 0 14px">${code}</p><p style="color:#5b6b80">Enter it on the sign-in page; it works once and expires in 5 minutes. If you did not ask to sign in, ignore this email: nobody can use the code without your mailbox.</p><p>Sampadha</p></div>`;
  try {
    await transport.sendMail({ from: FROM, to: { name: profile.full_name, address: profile.email }, subject, text, html });
  } catch (err) {
    console.error('email sign-in code not sent', err);
  }
  return answer;
}

// ───────────── sign-in by login ID, without telling the browser the email ─────────────
// Supabase Auth signs in by email. The browser used to ask the database for the email behind a
// login ID, which let anyone list account emails; now the look-up stays here and the browser gets
// only the session. An unknown ID is tried against an address that cannot exist, so the answer and
// the work done are the same as for a wrong password.
const AUTH_URL = Deno.env.get('SUPABASE_URL')! + '/auth/v1';
const NOBODY = 'nobody@sign-in.invalid';

async function accountEmail(body: Record<string, unknown>) {
  const identifier = String(body.identifier ?? '').trim();
  if (!identifier || identifier.length > 200)
    throw new HttpError(400, 'Enter your client ID, staff ID or email address.');
  const { data } = await v2.rpc('resolve_login', { identifier });
  return typeof data === 'string' && data ? data : NOBODY;
}

// Asks Supabase Auth for a session with the caller's own publishable key, never the service key.
async function authSession(req: Request, path: string, payload: Record<string, unknown>) {
  const apikey = req.headers.get('apikey') || Deno.env.get('SUPABASE_ANON_KEY') || '';
  let res: Response;
  try {
    res = await fetch(AUTH_URL + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey, Authorization: 'Bearer ' + apikey },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new HttpError(503, 'The sign-in service is not reachable. Try again in a moment.');
  }
  const body = await res.json().catch(() => ({}));
  if (res.status === 429) throw new HttpError(429, 'Too many sign-in attempts. Wait a few minutes and try again.');
  if (res.status >= 500) throw new HttpError(503, 'The sign-in service is not reachable. Try again in a moment.');
  if (!res.ok || typeof body.access_token !== 'string' || typeof body.refresh_token !== 'string')
    return null;
  return { access_token: body.access_token, refresh_token: body.refresh_token };
}

// Password sign-in. The session still has to pass the emailed sign-in code ('send' / 'verify').
async function password(req: Request, body: Record<string, unknown>) {
  const secret = typeof body.password === 'string' ? body.password : '';
  if (!secret || secret.length > 200) throw new HttpError(400, 'Enter your password.');
  const email = await accountEmail(body);
  const attempt = await beginAttempt(
    await attemptKeys(req, body, 'password'),
    'Too many wrong tries. Wait 15 minutes, or sign in with an email code instead.',
  );
  const session = await authSession(req, '/token?grant_type=password', { email, password: secret });
  if (!session) throw new HttpError(401, 'Incorrect ID/email or password. Please try again.');
  await attemptSucceeded(attempt);
  return { session };
}

// The second half of 'request': checks the emailed code and opens the session.
async function emailCode(req: Request, body: Record<string, unknown>) {
  const token = String(body.code ?? '').replace(/\s+/g, '');
  if (!/^\d{6,10}$/.test(token)) throw new HttpError(400, 'Enter the code from the email.');
  const email = await accountEmail(body);
  // Counted apart from wrong passwords, and never against the ID alone.
  const attempt = await beginAttempt(
    await attemptKeys(req, body, 'code'),
    'Too many wrong codes from this network. Wait 15 minutes and try again.',
  );
  const session = await authSession(req, '/verify', { type: 'email', email, token });
  if (!session)
    throw new HttpError(401, 'That code is not right or has expired. Check the latest email, or send a new code.');
  await attemptSucceeded(attempt);
  return { session };
}

Deno.serve(withCors(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return reply(405, { error: 'Use POST.' });
  try {
    const body = await req.json().catch(() => ({}));
    if (body.action === 'request') return reply(200, await steady(() => request(body), 300));
    if (body.action === 'password')
      return await steady(async () => {
        try {
          return reply(200, await password(req, body));
        } catch (error) {
          if (error instanceof HttpError) return reply(error.status, { error: error.message });
          throw error;
        }
      });
    if (body.action === 'email-code')
      return await steady(async () => {
        try {
          return reply(200, await emailCode(req, body));
        } catch (error) {
          if (error instanceof HttpError) return reply(error.status, { error: error.message });
          throw error;
        }
      });
    const who = await caller(req);
    if (body.action === 'send') return reply(200, await send(who));
    if (body.action === 'verify') return reply(200, await verify(who, body));
    return reply(400, { error: 'Unknown action.' });
  } catch (error) {
    if (error instanceof HttpError) return reply(error.status, { error: error.message });
    console.error(error);
    return reply(500, { error: 'Sign-in code service error.' });
  }
}));
