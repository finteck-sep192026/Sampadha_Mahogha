// Aadhaar eSign (NSDL, via the FinAnalyz gateway) for Sampadha v2 research reports.
//
//   POST { action: 'start', reportId, mobile, returnUrl }
//        → sends <reportId>/preview.pdf for signing and returns { url } of the hosted signing
//          page. After signing, the signer is sent back to returnUrl.
//   POST { action: 'verify', reportId }
//        → asks FinAnalyz whether signing finished; if so stores the signed PDF at
//          <reportId>/signed.pdf and marks the report Signed.
//
// Only this function (service role) can mark a report signed; send_research_report() refuses
// unsigned reports. The API key lives in an Edge Function secret, never in the browser:
//   FINANALYZ_API_KEY   (required)
//   ESIGN_RETURN_ORIGINS  comma-separated origins allowed as returnUrl (optional)
import { createClient } from 'npm:@supabase/supabase-js@2';
import { withCors } from '../_shared/http.ts';

const TRACK_LOCATION = (Deno.env.get('ESIGN_TRACK_LOCATION') ?? 'true').trim().toLowerCase() !== 'false';
import { pdfPages, signBoxFor, stampVerifyLine } from '../_shared/pdf-pages.ts';
import { signerFromPdf } from '../_shared/esign-cert.ts';
import { providerRecord, sanitiseReply } from '../_shared/esign-record.ts';
import { signPositions } from '../_shared/sign-spot.ts';
import { writeAudit } from '../_shared/audit.ts';

const BUCKET = 'v2-research';
// Same registration as _shared/disclosure.ts and config.js.
const SEBI_REGISTRATION = 'SEBI RA INH000031107';
const PORTAL_URL = Deno.env.get('PORTAL_URL')?.trim() || 'https://racrm.fintecindia.com';
// 'Aadhaar: Avadutha Bhanuprakash; SEBI RA INH000031107; CASH-27238' (the Aadhaar part once known).
const signReason = (aadhaarName: string | null | undefined, reportRef: string) =>
  [aadhaarName ? 'Aadhaar: ' + aadhaarName.trim() : '', SEBI_REGISTRATION, reportRef].filter(Boolean).join('; ');
const MAX_PDF_BYTES = 10 * 1024 * 1024;
// The signed copy is the PDF sent for signing plus a signature: anything far larger is not it.
const MAX_SIGNED_BYTES = MAX_PDF_BYTES + 5 * 1024 * 1024;
// The gateway is given this long to answer; without a limit a stuck call holds the request open.
const GATEWAY_TIMEOUT_MS = 25000;
const gatewayTimedOut = (error: unknown) =>
  error instanceof DOMException && ['TimeoutError', 'AbortError'].includes(error.name);
const API_BASE = 'https://console.finanalyz.com/production/esign';
// The eSign service fails on non-HTTPS callback URLs, so only HTTPS origins are accepted.
const RETURN_ORIGINS = (Deno.env.get('ESIGN_RETURN_ORIGINS') ?? 'https://racrm.fintecindia.com')
  .split(',')
  .map((o) => o.trim())
  .filter((o) => o.startsWith('https://'));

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

const admin = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  { auth: { persistSession: false, autoRefreshToken: false } },
);
const v2 = admin.schema('v2');

// Calls the gateway and unwraps its { data: { data: ... } } / { data: ... } envelopes.
async function gateway(path: string, init: RequestInit = {}, timeoutMs = GATEWAY_TIMEOUT_MS) {
  const key = Deno.env.get('FINANALYZ_API_KEY');
  if (!key) throw new HttpError(503, 'Aadhaar eSign is not configured on the server yet.');
  const res = await fetch(API_BASE + path, {
    ...init,
    headers: { XApiKey: key, Accept: 'application/json', ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(timeoutMs),
  }).catch((error) => {
    if (gatewayTimedOut(error))
      throw new HttpError(504, 'eSign: the signing service did not answer in time. Try again in a minute.');
    throw error;
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.success === false) {
    const messages: Record<number, string> = {
      401: 'The eSign API key was rejected.',
      402: 'Not enough eSign credits. Top up the FinAnalyz account.',
      403: 'eSign is not enabled for this FinAnalyz account.',
    };
    throw new HttpError(502, 'eSign: ' + (messages[res.status] ?? body.message ?? res.statusText));
  }
  return body.data?.data ?? body.data ?? body;
}

const sha256 = async (bytes: Uint8Array) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

// NSDL Aadhaar eSign sends the OTP to the Aadhaar-linked mobile; the gateway wants a
// 10-digit mobile number for the signer.
function normaliseMobile(value: unknown) {
  const digits = String(value ?? '')
    .replace(/[\s-]/g, '')
    .replace(/^(\+91|91|0)(?=\d{10}$)/, '');
  if (/^[6-9]\d{9}$/.test(digits)) return digits;
  throw new HttpError(400, 'Enter a 10-digit mobile number.');
}
function allowedReturnUrl(value: unknown) {
  try {
    const url = new URL(String(value ?? ''));
    if (RETURN_ORIGINS.includes(url.origin)) return url.toString();
  } catch {
    /* fall through */
  }
  throw new HttpError(400, 'This website is not allowed to receive eSign results.');
}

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
    .select('id, login_id, role, full_name, esign_name, email, is_active')
    .eq('id', data.user.id)
    .maybeSingle();
  if (!profile?.is_active || !['ra', 'admin'].includes(profile.role))
    throw new HttpError(403, 'Research workspace access required.');
  return profile;
}

async function ownedReport(profile: { id: string; role: string }, reportId: unknown) {
  if (typeof reportId !== 'string' || !/^[0-9a-f-]{36}$/.test(reportId))
    throw new HttpError(400, 'Unknown report.');
  const { data: report } = await v2
    .from('research_reports')
    .select('id, report_ref, title, author_id, esign_status, signed_at, replacing')
    .eq('id', reportId)
    .maybeSingle();
  if (!report || (profile.role !== 'admin' && report.author_id !== profile.id))
    throw new HttpError(404, 'Report not found.');
  return report;
}

const audit = (
  profile: { id: string; login_id: string },
  action: string,
  ref: string,
  detail: Record<string, unknown>,
) =>
  writeAudit(v2, profile.id, action, 'research_report', ref, detail);

async function start(profile: Awaited<ReturnType<typeof caller>>, body: Record<string, unknown>) {
  const report = await ownedReport(profile, body.reportId);
  if (report.esign_status === 'Signed') throw new HttpError(409, 'This report is already signed.');
  // The stored PDF may be half way through being replaced: nothing is signed until that is finished.
  if (report.replacing)
    throw new HttpError(409, "This report's PDF is being replaced. Finish the replacement before it is signed.");
  const mobile = normaliseMobile(body.mobile);
  const returnUrl = allowedReturnUrl(body.returnUrl);

  const path = report.id + '/preview.pdf';
  const { data: file, error } = await admin.storage.from(BUCKET).download(path);
  if (error || !file) throw new HttpError(400, 'Generate the report PDF before signing.');
  const pdf = new Uint8Array(await file.arrayBuffer());
  if (pdf.length > MAX_PDF_BYTES) throw new HttpError(400, 'The report PDF is larger than 10 MB.');
  if (new TextDecoder().decode(pdf.subarray(0, 5)) !== '%PDF-')
    throw new HttpError(400, 'The uploaded preview is not a PDF.');
  // The signature goes fully inside the bottom right of the last page, whatever its size
  // (_shared/sign-spot.ts).
  // The box is as wide as its longest line, so the reason is chosen first: the most complete one
  // whose box fits the last page (with the Aadhaar name, then without it, then the report number).
  let positions, signBox;
  try {
    const pages = await pdfPages(pdf);
    signBox = await signBoxFor(
      profile.full_name,
      [signReason(profile.esign_name, report.report_ref), signReason(null, report.report_ref), report.report_ref],
      pages.slice(-1),
    );
    positions = signPositions(pages, 'last', signBox.width);
  } catch (error) {
    throw new HttpError(400, (error as Error).message);
  }
  // The copy that is signed carries a line on every page: the report number and where to verify
  // it (verify.html?r=…). It is kept at <id>/to-sign.pdf; the uploaded PDF stays as it was. If the
  // line cannot be added, the PDF is signed as uploaded.
  let toSign = pdf,
    signPath = path;
  try {
    const stamped = await stampVerifyLine(pdf, report.report_ref, PORTAL_URL);
    const { error: stampError } = await admin.storage
      .from(BUCKET)
      .upload(report.id + '/to-sign.pdf', stamped, { contentType: 'application/pdf', upsert: true });
    if (stampError) throw stampError;
    toSign = stamped;
    signPath = report.id + '/to-sign.pdf';
  } catch (error) {
    console.error('esign: verify line not added, signing the PDF as uploaded', error);
  }

  const session = await gateway('/initiate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      pdf_pre_uploaded: true,
      callback_url: returnUrl,
      config: {
        auth_mode: '1',
        // The box reads: Digitally signed by <portal account name> / Date / Reason: <this>.
        // The reason carries the name as on Aadhaar (learned from the signer's certificate after
        // their first signing), the SEBI registration and our own report number.
        reason: signBox.reason,
        accept_selfie: false,
        allow_selfie_upload: false,
        accept_virtual_sign: false,
        // The signer's location at signing (their browser asks for permission on the eSign page).
        // On by default; Edge Function secret ESIGN_TRACK_LOCATION=false turns it off.
        track_location: TRACK_LOCATION,
        positions,
      },
      prefill_options: {
        // First line of the box: the portal account (e.g. Sampadha Research).
        full_name: profile.full_name,
        mobile_number: mobile,
        user_email: profile.email,
      },
    }),
  });
  if (!session?.client_id || !session?.url)
    throw new HttpError(502, 'eSign: the gateway did not return a signing session.');

  // The gateway fetches the PDF itself; give it a short-lived link to the private file.
  const { data: link, error: linkError } = await admin.storage
    .from(BUCKET)
    .createSignedUrl(signPath, 15 * 60);
  if (linkError || !link) throw new HttpError(500, 'Could not share the PDF for signing.');
  const uploaded = await gateway('/upload-pdf', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: session.client_id, link: link.signedUrl }),
    // The gateway fetches the PDF itself during this call, so it gets longer.
  }, 60000);
  if (uploaded?.uploaded !== true) throw new HttpError(502, 'eSign: the PDF was not accepted.');

  const hash = await sha256(toSign);
  const { error: insertError } = await v2.from('esign_requests').insert({
    report_id: report.id,
    provider: 'finanalyz',
    document_id: session.client_id,
    signer_identifier: mobile,
    pdf_sha256: hash,
    requested_by: profile.id,
    provider_status: { status: 'initiated' },
  });
  if (insertError) throw new HttpError(500, insertError.message);
  // The database refuses this while the report's PDF is being replaced.
  const { error: requestedError } = await v2
    .from('research_reports')
    .update({ esign_status: 'Requested' })
    .eq('id', report.id);
  if (requestedError) {
    await v2.from('esign_requests').update({ status: 'Expired' }).eq('document_id', session.client_id);
    throw new HttpError(409, requestedError.message);
  }
  await audit(profile, 'report.esign_requested', report.report_ref, {
    client_id: session.client_id,
    pdf_sha256: hash,
    provider: 'finanalyz',
  });
  return { url: session.url };
}

async function verify(profile: Awaited<ReturnType<typeof caller>>, body: Record<string, unknown>) {
  const report = await ownedReport(profile, body.reportId);
  if (report.esign_status === 'Signed') return { status: 'Signed', signedAt: report.signed_at };
  if (report.replacing)
    throw new HttpError(409, "This report's PDF is being replaced. Finish the replacement before it is signed.");
  const { data: request } = await v2
    .from('esign_requests')
    .select('id, document_id, requested_by')
    .eq('report_id', report.id)
    .eq('status', 'Requested')
    .order('requested_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!request) throw new HttpError(400, 'Start the Aadhaar eSign first.');

  const clientId = encodeURIComponent(request.document_id);
  const state = await gateway('/status?client_id=' + clientId);
  const providerStatus = {
    status: state?.status,
    completed: state?.completed,
    esign_error: state?.esign_error,
    nsdl_error: state?.error_message_from_nsdl,
  };

  if (state?.completed === true && !state?.esign_error) {
    const download = await gateway('/download?client_id=' + clientId);
    if (!download?.url) throw new HttpError(502, 'eSign: no download link for the signed PDF.');
    if (!/^https:\/\//i.test(String(download.url)))
      throw new HttpError(502, 'eSign: the signed PDF could not be downloaded.');
    const res = await fetch(download.url, { signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS) }).catch(
      (error) => {
        if (gatewayTimedOut(error))
          throw new HttpError(504, 'eSign: the signed PDF did not download in time. Check the signing status again.');
        throw error;
      },
    );
    if (Number(res.headers.get('content-length') ?? 0) > MAX_SIGNED_BYTES)
      throw new HttpError(502, 'eSign: the signed PDF is larger than expected, so it was not saved.');
    const signed = new Uint8Array(
      await res.arrayBuffer().catch((error) => {
        if (gatewayTimedOut(error))
          throw new HttpError(504, 'eSign: the signed PDF did not download in time. Check the signing status again.');
        throw error;
      }),
    );
    if (signed.length > MAX_SIGNED_BYTES)
      throw new HttpError(502, 'eSign: the signed PDF is larger than expected, so it was not saved.');
    if (!res.ok || new TextDecoder().decode(signed.subarray(0, 5)) !== '%PDF-')
      throw new HttpError(502, 'eSign: the signed PDF could not be downloaded.');
    const path = report.id + '/signed.pdf';
    const { error: uploadError } = await admin.storage
      .from(BUCKET)
      .upload(path, signed, { contentType: 'application/pdf', upsert: true });
    if (uploadError) throw new HttpError(500, uploadError.message);
    // FinAnalyz's full replies, the signed file's name and NSDL's transaction number (evidence).
    const provider = providerRecord(state, download);
    const signedHash = await sha256(signed);
    const signedAt = new Date().toISOString();
    // The signer as on Aadhaar (certificate name, state, PIN), kept as evidence and shown in the
    // Reason line of this person's next signature boxes.
    const signer = signerFromPdf(signed);
    const signerName = signer?.commonName || profile.full_name;
    // Saved on the person who signed (who asked for this signature), not on whoever pressed
    // "Check signing status": an Admin confirming an analyst's signature is not the signer.
    if (signer?.commonName)
      await v2
        .from('profiles')
        .update({ esign_name: signer.commonName })
        .eq('id', request.requested_by ?? profile.id);
    await v2
      .from('esign_requests')
      .update({
        status: 'Signed',
        signed_at: signedAt,
        signer_name: signerName,
        signer_certificate: signer,
        // Looked up by the public Verify page (migration 20261204020000).
        signed_sha256: signedHash,
        provider_status: providerStatus,
        ...provider,
      })
      .eq('id', request.id);
    const { error: signedError } = await v2
      .from('research_reports')
      .update({
        esign_status: 'Signed',
        signed_at: signedAt,
        signer_name: signerName,
        signed_pdf_path: path,
      })
      .eq('id', report.id);
    // Refused by the database (the PDF is being replaced, or the report was withdrawn): the
    // report is not signed, and saying so beats reporting a signature it does not have.
    if (signedError) throw new HttpError(409, signedError.message);
    await audit(profile, 'report.esigned', report.report_ref, {
      client_id: request.document_id,
      signed_pdf_sha256: signedHash,
      nsdl_transaction: provider.nsdl_transaction,
      provider_file_name: provider.provider_file_name,
      signer: signer
        ? { name: signer.commonName, state: signer.state, postal_code: signer.postalCode, issuer: signer.issuer, serial: signer.serial }
        : null,
    });
    return { status: 'Signed', signedAt };
  }

  if (state?.esign_error) {
    await v2
      .from('esign_requests')
      .update({ status: 'Failed', provider_status: providerStatus, provider_reply: sanitiseReply({ status: state }) })
      .eq('id', request.id);
    await v2.from('research_reports').update({ esign_status: 'Unsigned' }).eq('id', report.id);
    return {
      status: 'Unsigned',
      message:
        'Signing failed' +
        (state.error_message_from_nsdl ? ': ' + state.error_message_from_nsdl : '') +
        '. Start again.',
    };
  }

  await v2
    .from('esign_requests')
    .update({ provider_status: providerStatus, provider_reply: sanitiseReply({ status: state }) })
    .eq('id', request.id);
  return { status: 'Requested' };
}

Deno.serve(withCors(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return reply(405, { error: 'Use POST.' });
  try {
    const profile = await caller(req);
    const body = await req.json().catch(() => ({}));
    if (body.action === 'start') return reply(200, await start(profile, body));
    if (body.action === 'verify') return reply(200, await verify(profile, body));
    return reply(400, { error: 'Unknown action.' });
  } catch (error) {
    if (error instanceof HttpError) return reply(error.status, { error: error.message });
    console.error(error);
    return reply(500, { error: 'eSign service error.' });
  }
}));
