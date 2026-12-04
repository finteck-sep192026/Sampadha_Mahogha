// Data layer: everything the portal reads or writes goes through here.
// Security lives in Postgres (RLS + SECURITY DEFINER functions in schema v2), Storage policies and
// the esign Edge Function; this file only calls them.
(() => {
  const cfg = window.SAMPADHA_CONFIG;
  const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
    db: { schema: 'v2' },
  });
  const BUCKET = 'v2-research';

  const IST = 'Asia/Kolkata';
  const stampParts = (iso) => {
    const parts = {};
    new Intl.DateTimeFormat('en-GB', {
      timeZone: IST,
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    })
      .formatToParts(new Date(iso))
      .forEach((p) => (parts[p.type] = p.value));
    return parts;
  };
  // '12 Aug 2026 • 09:24'  (add seconds for mail timestamps)
  const stamp = (iso, seconds = false) => {
    if (!iso) return '';
    const p = stampParts(iso);
    return `${p.day} ${p.month} ${p.year} • ${p.hour}:${p.minute}${seconds ? ':' + p.second : ''}`;
  };
  // value for <input type="datetime-local"> style 'YYYY-MM-DDTHH:mm' in IST
  const istLocal = (iso) => {
    const p = stampParts(iso),
      months = {
        Jan: '01',
        Feb: '02',
        Mar: '03',
        Apr: '04',
        May: '05',
        Jun: '06',
        Jul: '07',
        Aug: '08',
        Sep: '09',
        Oct: '10',
        Nov: '11',
        Dec: '12',
      };
    return `${p.year}-${months[p.month]}-${p.day}T${p.hour}:${p.minute}`;
  };
  const dateOnly = (d) => {
    if (!d) return '';
    const [y, m, day] = String(d).split('-');
    const names = [
      'Jan',
      'Feb',
      'Mar',
      'Apr',
      'May',
      'Jun',
      'Jul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
      'Dec',
    ];
    return `${day} ${names[Number(m) - 1]} ${y}`;
  };
  // A price left blank (a non-intraday Multi leg) reads "—", not ₹0.
  const rupee = (n, decimals = 0) =>
    n === '' || n == null
      ? '—'
      : '₹' +
        Number(n).toLocaleString('en-IN', {
          minimumFractionDigits: decimals,
          maximumFractionDigits: decimals,
        });
  const must = ({ data, error }) => {
    if (error) throw new Error(error.message);
    return data;
  };
  // Postgres/PostgREST errors arrive as "message"; strip nothing, but keep ours readable.
  const rpc = async (name, args) => must(await sb.rpc(name, args));

  const CHANNEL_ICON = { Email: '✉', WhatsApp: '◉', 'In-app': '🔔' };

  // ───────────── session ─────────────
  // A login ID (CL-1001, RA-024) or email is turned into the account's email on the server (the
  // login-code function), which answers with the session only: the browser never learns the email
  // behind an ID.
  async function openSession(action, body) {
    const { session } = (await loginCode(action, body)) || {};
    const { error } = session ? await sb.auth.setSession(session) : { error: true };
    if (error) throw new Error('Could not sign in. Please try again.');
  }
  const login = (identifier, password) =>
    openSession('password', { identifier: String(identifier || '').trim(), password });
  // Sign in with an email code, no password: loginCode('request') emails it, this checks it. The
  // session came from the mailbox, so the database counts it as through the sign-in code too.
  async function loginWithEmailCode(identifier, code) {
    const token = String(code || '').replace(/\s+/g, '');
    if (!/^\d{6,10}$/.test(token)) throw new Error('Enter the code from the email.');
    await openSession('email-code', { identifier: String(identifier || '').trim(), code: token });
  }
  const logout = () => sb.auth.signOut();
  // Sign-in code (login-code Edge Function): after the password, the database refuses this
  // session until the code emailed to the person is verified.
  const loginCodeStatus = async () => (await sb.rpc('login_code_status')).data;
  async function loginCode(action, body = {}) {
    const { data, error } = await sb.functions.invoke('login-code', { body: { action, ...body } });
    if (error) {
      let message = error.message;
      try {
        message = (await error.context.json()).error || message;
      } catch {
        /* keep the generic message */
      }
      throw new Error(
        error.name === 'FunctionsFetchError' ? 'The sign-in code service is not reachable.' : message,
      );
    }
    return data;
  }
  async function currentProfile() {
    const { data } = await sb.auth.getSession();
    if (!data.session) return null;
    const { data: row } = await sb
      .from('profiles')
      .select('*')
      .eq('id', data.session.user.id)
      .maybeSingle();
    return row?.is_active ? row : null; // null: no profile, or access turned off (no access)
  }

  // ───────────── set-password links (accounts Edge Function emails them) ─────────────
  // The link lands here as #access_token=…&refresh_token=…&type=recovery, or #error=… when it has
  // expired or was used. Returns { ok } after storing the session, { error } or null (no link).
  async function sessionFromLink() {
    const hash = new URLSearchParams(location.hash.slice(1));
    if (!hash.has('access_token') && !hash.has('error')) return null;
    history.replaceState(null, '', location.pathname + location.search);
    if (hash.has('error'))
      return { error: hash.get('error_description') || 'This link has expired or was already used.' };
    const { error } = await sb.auth.setSession({
      access_token: hash.get('access_token'),
      refresh_token: hash.get('refresh_token'),
    });
    return error ? { error: error.message } : { ok: true, type: hash.get('type') };
  }
  async function setPassword(password) {
    const { error } = await sb.auth.updateUser({ password });
    if (error) throw new Error(error.message);
  }

  // ───────────── mapping rows to the shapes the screens already render ─────────────
  const mapAlert = (r) => ({
    id: r.alert_ref,
    channel: r.channel,
    icon: CHANNEL_ICON[r.channel] || '🔔',
    title: r.title,
    detail: r.detail,
    time: stamp(r.created_at) + ' IST',
    unread: r.unread,
  });
  const mapApplication = (r) => ({
    id: r.app_ref,
    name: r.full_name,
    pan: r.pan,
    mobile: r.mobile,
    email: r.email,
    broker: r.broker || '—',
    demat: r.demat_id || '—',
    segments: (r.segments || []).join(', ') || '—',
    risk: r.risk_profile || '—',
    amount: r.proposed_amount == null ? '—' : rupee(r.proposed_amount),
    submitted: stamp(r.submitted_at) + ' IST',
    status: r.status,
    clientId: r.client_id,
    products: (r.products || []).join(', ') || '—',
    services: (r.services || []).join(', ') || '—',
    pdfPath: r.pdf_path,
    raw: r,
    netWorth: r.net_worth || '—',
    accounts: r.broker_accounts || [],
    quoted: r.quoted_annual == null ? '' : rupee(r.quoted_annual),
    horizon: r.horizon || '—',
    objective: r.objective || '—',
    mfExperience: r.mf_experience || '—',
    stockExperience: r.stock_experience || '—',
    foExperience: r.fo_experience || '—',
  });
  const mapMail = (r, reportRefs) => ({
    id: r.mail_ref,
    application: r.application_ref || reportRefs.get(r.report_id) || '—',
    to: r.recipient_email,
    cc: r.cc_emails || [],
    clientId: r.client_id,
    name: r.recipient_name || '',
    subject: r.subject,
    type: r.mail_type,
    status: r.status,
    sent: stamp(r.sent_at, true) + ' IST',
    sentAt: r.sent_at,
    delivered: r.delivered_at ? stamp(r.delivered_at, true) + ' IST' : '',
    note: r.provider_message || '',
    body: r.body,
    sendVia: r.send_via || 'smtp',
  });
  const mapLeg = (l, exits, signedAt) => ({
    id: l.id,
    position: l.position,
    product: l.product,
    symbol: l.symbol,
    expiry: l.expiry,
    strike: l.strike == null ? '' : Number(l.strike),
    option: l.option_type || '',
    side: l.side,
    lots: l.lots,
    lotSize: l.lot_size,
    quantity: l.quantity,
    price: l.initiation_price == null ? '' : Number(l.initiation_price),
    t1: l.t1 == null ? '' : Number(l.t1),
    t2: l.t2 == null ? '' : Number(l.t2),
    t3: l.t3 == null ? '' : Number(l.t3),
    // Columns of the 19-column advice CSV (older typed-in legs fall back to their base fields).
    productName: l.product,
    adviceName: l.advice_name || '',
    exchangeName: l.exchange_name || '',
    strategyName: l.strategy_name || '',
    ifIntraday: l.if_intraday || '',
    priceType: l.price_type || '',
    buyOrSell: l.side,
    instrument: l.instrument || l.symbol,
    ceOrPe: l.option_type || '',
    contractName: l.contract_name || '',
    contractExpiryDate: l.expiry,
    entryPriceStart: l.initiation_price == null ? '' : Number(l.initiation_price),
    entryPriceEnd: l.entry_price_end == null ? '' : Number(l.entry_price_end),
    lot: l.lots,
    targetPrice: l.t1 == null ? '' : Number(l.t1),
    stopLoss: l.stop_loss == null ? '' : Number(l.stop_loss),
    exitPrice: l.exit_price == null ? '' : Number(l.exit_price),
    optionStrikePrice: l.strike == null ? '' : Number(l.strike),
    legId: l.leg_ref || '',
    published: istLocal(l.published_at),
    delivered: l.delivered_at ? stamp(l.delivered_at, true) + ' IST' : '',
    signed: signedAt ? stamp(signedAt, true) + ' IST' : '',
    status: l.status,
    closedLots: l.closed_lots,
    closedQty: l.closed_qty,
    remainingLots: l.remaining_lots,
    remainingQty: l.remaining_qty,
    closingPrice: l.avg_closing_price == null ? 0 : Number(l.avg_closing_price),
    lastExit: l.last_exit_at ? stamp(l.last_exit_at, true) + ' IST' : '',
    closedAt: l.closed_at ? stamp(l.closed_at, true) + ' IST' : '',
    exits: (exits || []).map((e) => ({
      id: e.exit_ref,
      sequence: e.sequence,
      lots: e.lots,
      quantity: e.quantity,
      price: Number(e.price),
      remainingLotsAfter: e.remaining_lots_after,
      remainingAfter: e.remaining_qty_after,
      statusAfter: e.status_after,
      at: stamp(e.at, true) + ' IST',
      recordedAt: Date.parse(e.at),
    })),
    statusHistory: (exits || []).map((e) => ({
      status: e.status_after,
      at: stamp(e.at, true) + ' IST',
      reference: e.exit_ref,
    })),
  });
  const mapCashRow = (c) => ({
    productName: c.product_name,
    portfolioName: c.portfolio_name,
    portfolioType: c.portfolio_type,
    stopPortfolio: c.stop_portfolio,
    isin: c.isin,
    weightage: Number(c.weightage),
    exchangeName: c.exchange_name,
    ifMutualFund: c.if_mutual_fund,
    stock: c.stock,
    action: c.action,
    price: Number(c.initiation_price),
    quantity: c.quantity,
  });
  const mapReport = (r, legs, deliveries, exitsByLeg, attachments, cashRows) => ({
    id: r.id,
    ref: r.report_ref,
    segment: r.segment,
    cashProduct: r.cash_product,
    frequency: r.frequency,
    fileName: r.source_file || '',
    createdAt: r.created_at,
    sentAt: r.sent_at,
    signedAt: r.signed_at,
    title: r.title,
    sections: r.sections,
    product: r.product,
    authorId: r.author_id,
    created: stamp(r.created_at, true) + ' IST',
    status: r.status,
    sent: r.sent_at ? stamp(r.sent_at, true) + ' IST' : '',
    esignStatus: r.esign_status,
    parrvaStatus: r.parrva_status,
    parrvaSubmitted: r.parrva_submitted_at ? stamp(r.parrva_submitted_at, true) + ' IST' : '',
    parrvaMessage: r.parrva_message || '',
    // The last filing may have reached NSE: an Admin has to check before it is sent again.
    parrvaUnknown: r.parrva_outcome_unknown === true,
    // A PDF replacement that was started and not finished yet (and when it was started).
    replacing: r.replacing === true,
    replacingSince: r.replacing_since || null,
    // A replaced PDF whose clients have not been told: with approval on, it waits for an Admin.
    replacementUntold: r.replacement_untold === true,
    replacedBy: r.replacement_by || null,
    signed: r.signed_at ? stamp(r.signed_at, true) + ' IST' : '',
    signerName: r.signer_name || '',
    signedPdfPath: r.signed_pdf_path,
    pdfVersion: r.pdf_version || 1,
    // Withdrawn (voided) by the analyst, with the reason clients were given; and the withdrawn
    // report this one replaces, if any.
    voided: !!r.voided_at,
    voidedAt: r.voided_at ? stamp(r.voided_at, true) + ' IST' : '',
    voidReason: r.void_reason || '',
    supersedes: r.supersedes || null,
    // Second-person approval (migration 20261201000000): who approved it for sending, and when.
    approved: !!r.approved_at,
    approvedAt: r.approved_at ? stamp(r.approved_at, true) + ' IST' : '',
    approvedBy: r.approved_by_login || '',
    // Cash: 'upload' (a finished PDF) or 'portfolio' (the older 12-column CSV reports).
    cashKind: r.cash_kind || 'portfolio',
    rows: legs
      .filter((l) => l.report_id === r.id)
      .sort((a, b) => a.position - b.position)
      .map((l) => mapLeg(l, exitsByLeg.get(l.id), r.signed_at))
      // Legs of a withdrawn report are no longer positions: they drop out of every Positions view.
      .map((l) => (r.voided_at ? { ...l, status: 'Withdrawn' } : l)),
    attachments: attachments
      .filter((a) => a.report_id === r.id)
      .sort((a, b) => a.slot - b.slot)
      .map((a) => ({
        id: a.id,
        slot: a.slot,
        name: a.file_name,
        type: a.mime_type,
        size: a.size_bytes,
        path: a.storage_path,
      })),
    cashRows: cashRows
      .filter((c) => c.report_id === r.id)
      .sort((a, b) => a.position - b.position)
      .map(mapCashRow),
    recipients: deliveries.filter((d) => d.report_id === r.id).map((d) => d.client_id),
  });

  // The server returns at most 1000 rows per request and says nothing when it cuts a list short,
  // so a table is read page by page until a short page arrives. fetchPage(from, to) returns the
  // rows at those positions (inclusive) of a list in a fixed order.
  async function readAllPages(fetchPage, limit = Infinity, pageSize = 1000) {
    const rows = [];
    while (rows.length < limit) {
      const want = Math.min(pageSize, limit - rows.length),
        page = (await fetchPage(rows.length, rows.length + want - 1)) || [];
      rows.push(...page);
      if (page.length < want) break;
    }
    return rows;
  }
  // The two logs grow without end, so sign-in loads only the newest LOG_PAGE rows of each; "Load
  // older" on the Audit trail and Email delivery pages raises the depth and reloads.
  const LOG_PAGE = 500;
  const logDepth = { audit: 1, mails: 1 };
  const loadOlder = (log) => {
    logDepth[log]++;
  };

  // ───────────── workspace load (RLS decides what each role actually gets back) ─────────────
  async function loadWorkspace(profile) {
    const role = profile.role,
      staff = ['admin', 'ra', 'sales'].includes(role),
      q = (table, build) => {
        const query = sb.from(table).select('*');
        return build ? build(query) : query;
      },
      // Every row of a table, in a fixed order that ends in a unique column: [column, ascending].
      all = (table, order, limit) =>
        readAllPages(async (from, to) => {
          let query = sb.from(table).select('*');
          for (const [column, ascending = true] of order) query = query.order(column, { ascending });
          const { data, error } = await query.range(from, to);
          if (error) throw new Error(error.message);
          return data;
        }, limit),
      // One row more than the page shows, to know whether there are older rows to offer.
      log = (table, column, depth) => all(table, [[column, false], ['id', false]], depth * LOG_PAGE + 1),
      ok = async (promise) => {
        const { data, error } = await promise;
        if (error) throw new Error(error.message);
        return data || [];
      },
      // The client's own Gmail link (RLS returns only their row). Fails soft: the portal still opens
      // and the Broker auto-email page shows Gmail as not connected.
      ownGmailLink = async () => {
        try {
          const { data, error } = await q('client_gmail_links').limit(1);
          return error ? null : data?.[0] || null;
        } catch {
          return null;
        }
      };
    const [
      onboarding,
      clientPending,
      productPrices,
      brokerDesks,
      mailMeta,
      cash,
      multi,
      plans,
      alerts,
      apps,
      mails,
      directory,
      subs,
      payments,
      audit,
      reports,
      legs,
      exits,
      attachments,
      cashRows,
      deliveries,
      researchClients,
      cashClients,
      brokerEmails,
      compliance,
      riskProfiles,
      clientDocuments,
      gmailLink,
      approvalRequired,
      kycDocuments,
    ] = await Promise.all([
      role === 'client' ? rpc('my_onboarding').catch(() => null) : null,
      ['admin', 'sales'].includes(role) ? rpc('client_pending').catch(() => []) : [],
      ['admin', 'sales'].includes(role)
        ? ok(q('product_prices', (x) => x.order('sort_order'))).catch(() => [])
        : [],
      ['admin', 'sales'].includes(role)
        ? ok(q('broker_desks', (x) => x.order('sort_order'))).catch(() => [])
        : [],
      // Sender and segment for Client Communication; without it the filters show less, nothing breaks.
      ['admin', 'sales'].includes(role) ? rpc('mail_meta').catch(() => []) : [],
      // "All recommendations" is built from delivered reports below; the old sample tables
      // (cash_recommendations, multi_recommendations) are no longer read.
      [],
      [],
      ok(q('plans', (x) => x.order('sort_order'))),
      role === 'client'
        ? all('client_notifications', [['created_at', false], ['id']])
        : [],
      ['admin', 'sales'].includes(role)
        ? all('client_applications', [['submitted_at', false], ['id']])
        : [],
      ['admin', 'sales', 'client'].includes(role)
        ? log('email_log', 'sent_at', logDepth.mails)
        : [],
      ['admin', 'sales'].includes(role) ? all('profiles', [['login_id']]) : [],
      ['admin', 'sales', 'client'].includes(role) ? all('subscriptions', [['id']]) : [],
      ['admin', 'client'].includes(role) ? all('payments', [['invoice_no'], ['id']]) : [],
      role === 'admin'
        ? log('audit_log', 'at', logDepth.audit)
        : [],
      all('research_reports', [['created_at', false], ['id']]),
      all('research_legs', [['id']]),
      all('research_leg_exits', [['at'], ['id']]),
      all('research_attachments', [['id']]),
      all('cash_report_rows', [['id']]),
      all('research_deliveries', [['report_id'], ['client_id']]),
      ['ra', 'admin'].includes(role) ? rpc('list_research_clients') : [],
      ['ra', 'admin'].includes(role) ? rpc('list_cash_clients') : [],
      staff
        ? rpc('list_broker_email_clients')
        : ok(q('broker_email_consents')),
      staff ? rpc('list_client_compliance') : [],
      ok(q('risk_profiles', (x) => x.order('submitted_at', { ascending: false }).limit(200))),
      role === 'ra'
        ? []
        : all('client_documents', [['created_at', false], ['id']]),
      role === 'client' ? ownGmailLink() : null,
      // false until the approval migration is applied and an Admin switches approval on
      ['ra', 'admin'].includes(role) ? rpc('report_approval_required').catch(() => false) : false,
      // KYC documents: a client's own, or every client's for Admin (empty until the migration is applied)
      ['admin', 'client'].includes(role)
        ? all('kyc_documents', [['uploaded_at', false], ['id']]).catch(() => [])
        : [],
    ]);

    // Whether each log has older rows than the ones loaded (the extra row is then dropped).
    const mailsMore = mails.length > logDepth.mails * LOG_PAGE,
      auditMore = audit.length > logDepth.audit * LOG_PAGE;
    if (mailsMore) mails.length = logDepth.mails * LOG_PAGE;
    if (auditMore) audit.length = logDepth.audit * LOG_PAGE;

    const exitsByLeg = new Map();
    exits.forEach((e) => exitsByLeg.set(e.leg_id, [...(exitsByLeg.get(e.leg_id) || []), e]));
    const reportRefs = new Map(reports.map((r) => [r.id, r.report_ref]));
    const idToLogin = new Map(directory.map((p) => [p.id, p.login_id]));
    const planName = new Map(plans.map((p) => [p.code, p.name]));
    const subByClient = new Map(subs.map((s) => [s.client_id, s]));

    const mappedReports = reports.map((r) =>
      mapReport(r, legs, deliveries, exitsByLeg, attachments, cashRows),
    );
    // Every recommendation from a signed report that has been sent (RLS limits a client to the
    // reports delivered to them).
    const sentReports = mappedReports.filter((r) => r.sentAt);
    const publishedOf = (r) => stamp(r.signedAt || r.createdAt);
    return {
      cash: sentReports
        .filter((r) => r.segment === 'Cash')
        .flatMap((r) =>
          r.cashRows.map((c) => ({
            id: r.ref,
            reportId: r.id,
            product: r.cashProduct || c.productName,
            stock: c.stock,
            action: c.action,
            price: rupee(c.price, 2),
            qty: c.quantity,
            published: publishedOf(r),
            delivered: stamp(r.sentAt),
            status: r.voided ? 'Withdrawn' : c.action === 'HOLD' ? 'Hold' : 'Active',
          })),
        ),
      multi: sentReports
        .filter((r) => r.segment === 'Multi')
        .flatMap((r) =>
          r.rows.map((l) => ({
            id: r.ref,
            reportId: r.id,
            product: l.product,
            symbol: l.symbol,
            expiry: dateOnly(l.expiry),
            strike: l.strike === '' ? '—' : Number(l.strike).toLocaleString('en-IN'),
            option: l.option || '—',
            side: l.side,
            lots: l.lots,
            lotSize: l.lotSize,
            qty: l.quantity,
            price: rupee(l.price, 2),
            published: publishedOf(r),
            delivered: stamp(r.sentAt),
            // What has been exited so far: '2 of 4 lots at ₹123.45', or '' while fully open.
            exited: l.closedLots
              ? l.closedLots + ' of ' + l.lots + (l.lots === 1 ? ' lot' : ' lots') + ' at ' + rupee(l.closingPrice, 2)
              : '',
            lastExit: l.lastExit,
            status: r.voided
              ? 'Withdrawn'
              : l.status === 'Closed'
                ? 'Closed'
                : l.closedLots
                  ? 'Partly closed'
                  : 'Active',
          })),
        ),
      plans,
      alerts: alerts.map(mapAlert),
      applications: apps.map(mapApplication),
      mails: mails.map((m) => mapMail(m, reportRefs)),
      mailsMore,
      auditMore,
      mailMeta,
      productPrices,
      brokerDesks,
      onboarding: Array.isArray(onboarding) ? onboarding[0] : onboarding,
      clientPending,
      directory,
      subscriptions: subs,
      payments,
      audit,
      reports: mappedReports,
      // true when an Admin other than the author must approve a report before it is sent
      approvalRequired: approvalRequired === true,
      kycDocuments,
      researchClients,
      cashClients,
      // Broker auto-email details per client (a client gets only their own row)
      brokerEmails,
      // The signed-in client's Gmail connection (null for staff, or when not connected yet)
      gmailLink,
      // Compliance (Compliance page): per-client overview for staff, risk answers, documents to sign
      compliance,
      riskProfiles,
      clientDocuments,
      // [name, id, risk, kyc, plan, email, mobile] rows for the client relationship table
      clientRows: directory
        .filter((p) => p.role === 'client')
        .map((p) => [
          p.full_name,
          p.login_id,
          p.risk_profile || '—',
          p.kyc_status || '—',
          planName.get(subByClient.get(p.id)?.plan_code) || '—',
          p.email,
          p.mobile || '—',
        ]),
      idToLogin,
    };
  }

  // ───────────── writes (all enforced again server-side) ─────────────
  // The database queues outgoing mail in email_log; the mailer Edge Function sends it. A failed flush
  // never fails the action itself: the rows stay queued and the next flush picks them up.
  const flushMail = async () => {
    try {
      return (await sb.functions.invoke('mailer', { body: { action: 'flush' } })).data;
    } catch {
      return null;
    }
  };
  const withMail = (fn) => async (...args) => {
    const result = await fn(...args);
    await flushMail();
    return result;
  };
  const submitApplication = withMail((payload) => rpc('submit_client_application', { payload }));
  const decideApplication = withMail((appRef, approve) =>
    rpc('decide_client_application', { p_app_ref: appRef, p_approve: approve }),
  );
  const markNotificationsRead = () => rpc('mark_notifications_read');
  // Subscriptions (Admin). Each tells the client by email, so the mail queue is flushed after.
  const renewSubscription = withMail((loginId, r) =>
    rpc('renew_subscription', {
      p_login_id: loginId,
      p_billing: r.billing,
      p_amount: r.amount,
      p_paid_on: r.paidOn || null,
      p_mode: r.mode || null,
      p_reference: r.reference || null,
      p_gst_rate: r.gstRate,
    }),
  );
  const cancelSubscription = withMail((loginId, reason) =>
    rpc('cancel_subscription', { p_login_id: loginId, p_reason: reason }),
  );
  // Withdraw a report (clients who received it are emailed), and link a corrected report to it.
  const voidReport = withMail((reportId, reason) =>
    rpc('void_research_report', { p_report_id: reportId, p_reason: reason }),
  );
  // The version and the PDF's last-changed time say which file the Admin read: approval is
  // refused if it was replaced or changed meanwhile.
  const approveReport = withMail((reportId, pdfVersion, pdfStamp) =>
    rpc('approve_research_report', {
      p_report_id: reportId,
      p_pdf_version: pdfVersion,
      p_preview_at: pdfStamp,
    }),
  );
  // When the report's stored PDF was last changed (null: none stored).
  const reportPdfStamp = (reportId) => rpc('report_pdf_stamp', { p_report_id: reportId });
  // No research to a client without a signed agreement (Admin switch), and who it stops.
  const termsGateStatus = () => rpc('terms_gate_status');
  const setTermsRequired = (on) => rpc('set_terms_required', { p_on: on });
  // Admin records what CARE PaRRVA shows for a filing whose outcome was unknown.
  const resolveParrvaOutcome = (reportId, received, note) =>
    rpc('resolve_parrva_outcome', { p_report_id: reportId, p_received: received, p_note: note });
  // Switching it off releases replaced PDFs that were waiting, and their clients are emailed.
  const setApprovalRequired = withMail((on) => rpc('set_report_approval_required', { p_on: on }));
  const setReportSupersedes = (reportId, oldReportId) =>
    rpc('set_report_supersedes', { p_report_id: reportId, p_old_report_id: oldReportId || null });
  const setSubscriptionEnd = (loginId, endsOn, reason) =>
    rpc('set_subscription_end', { p_login_id: loginId, p_ends_on: endsOn, p_reason: reason });
  const createDraft = (title, sections, legs) =>
    rpc('create_research_draft', { p_title: title, p_sections: sections, p_legs: legs });
  const sendReport = withMail((reportId, clientIds, types) =>
    rpc('send_research_report', { p_report_id: reportId, p_client_ids: clientIds, p_types: types }),
  );
  const createCashUploadDraft = (product, frequency, fileName, sha256) =>
    rpc('create_cash_upload_draft', {
      p_product: product,
      p_frequency: frequency,
      p_file_name: fileName,
      p_pdf_sha256: sha256,
    });
  const sendCashReport = withMail((reportId, clientIds) =>
    rpc('send_cash_report', { p_report_id: reportId, p_client_ids: clientIds }),
  );

  // ───────────── broker auto-email (consent rows in v2.broker_email_consents) ─────────────
  // loginId is ignored for a client (always their own record); Admin/Sales name the client.
  const saveBrokerEmail = (loginId, details, consent = false) =>
    rpc('save_broker_email', {
      p_login_id: loginId || null,
      p_broker: details.broker,
      p_broker_client_id: details.brokerClientId,
      p_to_email: details.toEmail,
      p_cc_emails: details.ccEmails,
      p_consent: consent,
    });
  // Records the request, then the client-link function emails the client their one link.
  async function sendBrokerConsent(loginId) {
    await rpc('send_broker_consent_request', { p_login_id: loginId });
    const { error } = await sb.functions.invoke('client-link', { body: { action: 'send', loginId } });
    if (error) {
      let message = error.message;
      try {
        message = (await error.context.json()).error || message;
      } catch {
        /* keep the generic message */
      }
      throw new Error(message);
    }
  }
  async function saveBrokerDesks(rows, removed) {
    if (removed.length) must(await sb.from('broker_desks').delete().in('name', removed));
    if (rows.length) must(await sb.from('broker_desks').upsert(rows));
  }
  async function saveProductPrices(prices) {
    for (const [product, price] of Object.entries(prices))
      must(
        await sb
          .from('product_prices')
          .update({ price_annual: price === '' ? null : Number(price), updated_at: new Date().toISOString() })
          .eq('product', product),
      );
  }
  const revokeBrokerEmail = (loginId) => rpc('revoke_broker_email', { p_login_id: loginId || null });
  // The client's own Gmail (client-gmail Edge Function): 'start' returns { url } for Google's approval
  // page; 'disconnect' revokes the access and withdraws the consent.
  async function clientGmail(action) {
    const { data, error } = await sb.functions.invoke('client-gmail', { body: { action } });
    if (error) {
      if (error.name === 'FunctionsFetchError')
        throw new Error('The Gmail connection service is not reachable. Please try again shortly.');
      let message = error.message;
      try {
        message = (await error.context.json()).error || message;
      } catch {
        /* keep the generic message */
      }
      throw new Error(message);
    }
    if (data?.error) throw new Error(data.error);
    return data;
  }
  // ───────────── client compliance (risk profile, documents to sign, KYC) ─────────────
  const riskQuestionnaire = () => rpc('risk_questionnaire');
  const submitRiskProfile = (answers) => rpc('submit_risk_profile', { p_answers: answers });
  const setClientKyc = (loginId, status) =>
    rpc('set_client_kyc', { p_login_id: loginId, p_status: status });
  // A KYC document: stored under a fresh id in the client's own folder (never overwritten), then
  // registered. clientUid is whose record it joins; loginId is given only when Admin uploads.
  const KYC_FILE_TYPES = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' };
  async function addKycDocument(clientUid, loginId, file, kind, note) {
    const extension = (file.name.split('.').pop() || '').toLowerCase();
    if (!KYC_FILE_TYPES[extension]) throw new Error('The file must be a PDF, JPG or PNG.');
    if (file.size > 10 * 1024 * 1024) throw new Error('The file must be 10 MB or smaller.');
    const id = crypto.randomUUID();
    must(
      await sb.storage
        .from(BUCKET)
        .upload(`kyc/${clientUid}/${id}.${extension}`, file, { contentType: KYC_FILE_TYPES[extension], upsert: false }),
    );
    return rpc('add_kyc_document', {
      p_id: id,
      p_login_id: loginId,
      p_kind: kind,
      p_file_name: file.name,
      p_extension: extension,
      p_note: note || null,
    });
  }
  const reviewKycDocument = (id, status, note) =>
    rpc('review_kyc_document', { p_id: id, p_status: status, p_note: note || null });
  const cancelClientDocument = (id) => rpc('cancel_client_document', { p_id: id });
  // Stored under a fresh id (never overwritten), then registered; the client is notified by email.
  const sendClientDocument = withMail(async (client, file, details) => {
    const id = crypto.randomUUID();
    must(
      await sb.storage
        .from(BUCKET)
        .upload(`clients/${client.id}/${id}.pdf`, file, {
          contentType: 'application/pdf',
          upsert: false,
        }),
    );
    return rpc('create_client_document', {
      p_id: id,
      p_login_id: client.login_id,
      p_title: details.title,
      p_kind: details.kind,
      p_file_name: file.name,
      p_sign_pages: details.signPages,
    });
  });
  async function clientEsign(action, body) {
    const { data, error } = await sb.functions.invoke('client-esign', {
      body: { action, ...body },
    });
    if (error) {
      if (error.name === 'FunctionsFetchError')
        throw new Error('The eSign service is not reachable. Ask an administrator to deploy it.');
      let message = error.message;
      try {
        message = (await error.context.json()).error || message;
      } catch {
        /* keep the generic message */
      }
      throw new Error(message);
    }
    return data;
  }
  const clientEsignStart = (documentId, mobile, returnUrl) =>
    clientEsign('start', { documentId, mobile, returnUrl });
  const clientEsignVerify = (documentId) => clientEsign('verify', { documentId });

  const sendTestEmail = withMail((to) => rpc('send_test_email', { p_to: to }));
  // Staff and client logins (accounts Edge Function, Admin only).
  async function accounts(action, body = {}) {
    const { data, error } = await sb.functions.invoke('accounts', { body: { action, ...body } });
    if (error) {
      if (error.name === 'FunctionsFetchError')
        throw new Error('The account service is not reachable. Ask an administrator to deploy it.');
      let message = error.message;
      try {
        message = (await error.context.json()).error || message;
      } catch {
        /* keep the generic message */
      }
      throw new Error(message);
    }
    return data;
  }

  async function mailerStatus() {
    const { data, error } = await sb.functions.invoke('mailer', { body: { action: 'status' } });
    if (error) throw new Error('The mailer service is not reachable.');
    return data;
  }
  const closeLeg = (legId, lots, price) =>
    rpc('close_research_leg', { p_leg_id: legId, p_lots: lots, p_price: price });

  // ───────────── report files (Storage bucket v2-research, policies in the v2 migration) ─────────────
  const upload = async (path, body, contentType) =>
    must(await sb.storage.from(BUCKET).upload(path, body, { contentType, upsert: true }));
  async function uploadAttachment(reportId, slot, file) {
    await upload(`${reportId}/attachments/${slot}`, file, file.type);
    return rpc('register_research_attachment', {
      p_report_id: reportId,
      p_slot: slot,
      p_file_name: file.name || 'pasted-image.png',
      p_mime_type: file.type,
      p_size: file.size,
    });
  }
  const uploadPreviewPdf = (reportId, blob) =>
    upload(`${reportId}/preview.pdf`, blob, 'application/pdf');
  // Stored files are opened inside the portal, so the browser is told what a file is from its
  // first bytes, never from the type it was uploaded with: a PDF, a PNG or a JPEG is shown, and
  // anything else (an SVG or a web page dressed up as a document) is only ever a download.
  async function safeBlob(blob) {
    const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer()),
      starts = (...bytes) => bytes.every((b, i) => head[i] === b),
      type = starts(0x25, 0x50, 0x44, 0x46)
        ? 'application/pdf'
        : starts(0x89, 0x50, 0x4e, 0x47)
          ? 'image/png'
          : starts(0xff, 0xd8, 0xff)
            ? 'image/jpeg'
            : 'application/octet-stream';
    return new Blob([blob], { type });
  }
  const downloadFile = async (path) =>
    safeBlob(must(await sb.storage.from(BUCKET).download(path)));

  // ───────────── weekly contract master (Uploads page → Multi Segment Quick input) ─────────────
  // Newest first; the first entry is the master Quick input uses. At most 50 per call.
  const listSymbolMasters = async (limit = 10) =>
    must(
      await sb
        .from('symbol_masters')
        .select('id, file_name, storage_path, size_bytes, symbols, contracts, format, uploaded_at')
        .order('uploaded_at', { ascending: false })
        .limit(Math.min(Math.max(Math.trunc(limit) || 1, 1), 50)),
    );
  // Stored under a fresh id (never overwritten), then registered with the counts the browser parsed.
  async function uploadSymbolMaster(file, parsed, contentType) {
    const path = `masters/${crypto.randomUUID()}.${parsed.extension}`;
    must(await sb.storage.from(BUCKET).upload(path, file, { contentType, upsert: false }));
    return rpc('register_symbol_master', {
      p_path: path,
      p_file_name: file.name,
      p_symbols: parsed.symbols,
      p_contracts: parsed.contracts,
      p_format: parsed.format,
    });
  }

  // ───────────── client onboarding ─────────────
  async function uploadOnboardingPdf(blob) {
    const path = `applications/${crypto.randomUUID()}.pdf`;
    must(await sb.storage.from(BUCKET).upload(path, blob, { contentType: 'application/pdf', upsert: false }));
    return path;
  }
  const acceptOnboardingDetails = () => rpc('accept_onboarding_details');

  // ───────────── a sent report: delivery status and replacement ─────────────
  const reportDeliveryStatus = (reportId) =>
    rpc('report_delivery_status', { p_report_id: reportId });
  // Archive the current PDF, put the new one in place, then tell the clients. If a step fails the
  // report stays open for replacing, so pressing Replace again carries on.
  const replaceReportPdf = withMail(async (reportId, file, reason) => {
    const begun = await rpc('begin_report_replacement', { p_report_id: reportId }),
      archive = begun.archive || `${reportId}/archive/v${begun.version}.pdf`,
      // Closes the report again if the PDF was not changed. If it was, the database refuses and
      // the report stays open, so pressing Replace again finishes it.
      closeAgain = () => rpc('cancel_report_replacement', { p_report_id: reportId }).catch(() => {}),
      { error } = await sb.storage.from(BUCKET).copy(begun.source, archive);
    if (error && !/exists/i.test(error.message)) {
      await closeAgain();
      throw new Error(error.message);
    }
    try {
      await upload(`${reportId}/preview.pdf`, file, 'application/pdf');
      return await rpc('finish_report_replacement', { p_report_id: reportId, p_reason: reason });
    } catch (failure) {
      await closeAgain();
      throw failure;
    }
  });

  // Closes a replacement that was started and not finished (refused once the PDF was changed).
  const cancelReportReplacement = (reportId) =>
    rpc('cancel_report_replacement', { p_report_id: reportId });

  // ───────────── Cash working files (Uploads page) ─────────────
  const listCashFiles = async () =>
    must(
      await sb
        .from('cash_files')
        .select('id, file_name, storage_path, size_bytes, uploaded_at')
        .order('uploaded_at', { ascending: false })
        .limit(50),
    );
  async function uploadCashFile(file, extension, contentType) {
    const path = `cash-files/${crypto.randomUUID()}.${extension}`;
    must(await sb.storage.from(BUCKET).upload(path, file, { contentType, upsert: false }));
    must(
      await sb
        .from('cash_files')
        .insert({ file_name: file.name, storage_path: path, size_bytes: file.size }),
    );
  }
  async function deleteCashFile(row) {
    must(await sb.storage.from(BUCKET).remove([row.storage_path]));
    // The database lets only the uploader or an Admin delete: nothing deleted means it refused.
    const gone = must(await sb.from('cash_files').delete().eq('id', row.id).select('id'));
    if (!gone.length)
      throw new Error('Only the person who uploaded this file, or an Admin, can delete it.');
  }

  // ───────────── Aadhaar eSign (the esign Edge Function holds the gateway API key) ─────────────
  async function esign(action, body) {
    const { data, error } = await sb.functions.invoke('esign', {
      body: { action, ...body },
    });
    if (error) {
      if (error.name === 'FunctionsFetchError')
        throw new Error('The eSign service is not reachable. Ask an administrator to deploy it.');
      let message = error.message;
      try {
        message = (await error.context.json()).error || message;
      } catch {
        /* keep the generic message */
      }
      throw new Error(message);
    }
    return data;
  }
  const esignStart = (reportId, mobile, returnUrl) =>
    esign('start', { reportId, mobile, returnUrl });
  const esignVerify = (reportId) => esign('verify', { reportId });

  // ───────────── CARE PaRRVA (the parrva Edge Function holds the PaRRVA login) ─────────────
  async function parrvaSubmit(reportId) {
    const { data, error } = await sb.functions.invoke('parrva', {
      body: { action: 'submit', reportId },
    });
    if (error) {
      if (error.name === 'FunctionsFetchError')
        throw new Error(
          'The CARE PaRRVA service is not reachable. Ask an administrator to deploy it.',
        );
      let message = error.message;
      try {
        message = (await error.context.json()).error || message;
      } catch {
        /* keep the generic message */
      }
      throw new Error(message);
    }
    return data;
  }

  window.Api = {
    sb,
    login,
    logout,
    loginCodeStatus,
    loginCode,
    loginWithEmailCode,
    currentProfile,
    loadWorkspace,
    submitApplication,
    decideApplication,
    markNotificationsRead,
    renewSubscription,
    cancelSubscription,
    setSubscriptionEnd,
    voidReport,
    setReportSupersedes,
    approveReport,
    termsGateStatus,
    setTermsRequired,
    resolveParrvaOutcome,
    setApprovalRequired,
    createDraft,
    sendReport,
    createCashUploadDraft,
    sendCashReport,
    closeLeg,
    saveBrokerEmail,
    uploadOnboardingPdf,
    acceptOnboardingDetails,
    sendBrokerConsent,
    saveBrokerDesks,
    saveProductPrices,
    reportDeliveryStatus,
    replaceReportPdf,
    cancelReportReplacement,
    reportPdfStamp,
    revokeBrokerEmail,
    clientGmail,
    mailerStatus,
    sendTestEmail,
    flushMail,
    accounts,
    sessionFromLink,
    setPassword,
    riskQuestionnaire,
    submitRiskProfile,
    setClientKyc,
    addKycDocument,
    reviewKycDocument,
    sendClientDocument,
    cancelClientDocument,
    clientEsignStart,
    clientEsignVerify,
    uploadAttachment,
    uploadPreviewPdf,
    downloadFile,
    listSymbolMasters,
    uploadSymbolMaster,
    listCashFiles,
    uploadCashFile,
    deleteCashFile,
    esignStart,
    esignVerify,
    parrvaSubmit,
    loadOlder,
    readAllPages,
    fmt: { stamp, rupee, dateOnly },
  };
})();
