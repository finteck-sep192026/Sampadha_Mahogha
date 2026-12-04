// Cash Segment: reports for the six Cash products (CASH_PRODUCTS) made outside the portal and
// uploaded as a finished PDF, organised
// by Monthly, Quarterly and Half-Yearly frequency. Reports already made from the old 12-column CSV
// still open, sign and send (cash_kind 'portfolio'). Signing and delivery live in Supabase (schema
// v2) and share the Aadhaar eSign, PDF storage and "Reports received" flow with Multi reports.
let cashSelectedId = null,
  cashPdfUrl = '',
  cashInternalRender = false;
// Activity is kept for this browser session only (shown on the RA Overview).
const cashRaActivity = [];
// Code (stored in research_reports.cash_product) → name. The database accepts exactly these codes
// (create_cash_upload_draft, migration 20261203000000_v2_cash_six_products.sql): change both together.
const CASH_PRODUCTS = {
  TT: 'Telugu Titans',
  MGC: 'Mega Cap',
  LC: 'Large Cap',
  MC: 'Mid Cap',
  SC: 'Small Cap',
  MIC: 'Micro Cap',
};
const cashProductName = (code) => CASH_PRODUCTS[code] || code || '';
const CASH_FREQUENCIES = ['Monthly', 'Quarterly', 'Half-Yearly'];
const CASH_RETURN_PARAM = 'esign_cash';
const cashEscape = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const cashNow = () =>
  new Date().toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'medium',
  }) + ' IST';
const cashCsvColumns = [
  ['productName', 'ProductName'],
  ['portfolioName', 'PortfolioName'],
  ['portfolioType', 'PortfolioType'],
  ['stopPortfolio', 'StopPortfolio'],
  ['isin', 'ISIN'],
  ['weightage', 'Weightage'],
  ['exchangeName', 'ExchangeName'],
  ['ifMutualFund', 'IfMutualFund'],
  ['stock', 'Stock'],
  ['action', 'Action'],
  ['price', 'Initiation Price'],
  ['quantity', 'Quantity'],
];

// Multi-page landscape PDF with every imported row (from the prototype).
async function cashCreatePdfBlob(report) {
  const canvas = document.createElement('canvas');
  canvas.width = 1754;
  canvas.height = 1240;
  const ctx = canvas.getContext('2d'),
    left = 70,
    right = 1684,
    bottom = 1125,
    pages = [];
  let y = 0,
    pageNumber = 0;
  const widths = [120, 120, 120, 110, 150, 100, 120, 120, 140, 90, 170, 100];
  const columns = cashCsvColumns.map((column, index) => [...column, widths[index]]);
  const fallback = {
    productName: report.product,
    portfolioName: report.product + ' Portfolio',
    portfolioType: 'Equity',
    stopPortfolio: 'NO',
    isin: '-',
    weightage: '-',
    exchangeName: 'NSE',
    ifMutualFund: 'NO',
  };
  const value = (row, key) => {
    const raw = row[key] ?? fallback[key] ?? '-';
    if (key === 'price' && raw !== '-')
      return '₹' + Number(raw).toLocaleString('en-IN', { maximumFractionDigits: 2 });
    return String(raw);
  };
  const wrap = (text, width, font) => {
    ctx.font = font;
    const words = [];
    for (const word of String(text ?? '-')
      .replaceAll('—', '-')
      .split(/\s+/)) {
      if (ctx.measureText(word).width <= width) {
        words.push(word);
        continue;
      }
      let chunk = '';
      for (const character of word) {
        const next = chunk + character;
        if (ctx.measureText(next).width > width && chunk) {
          words.push(chunk);
          chunk = character;
        } else chunk = next;
      }
      if (chunk) words.push(chunk);
    }
    const lines = [];
    let current = '';
    for (const word of words) {
      const next = current ? current + ' ' + word : word;
      if (ctx.measureText(next).width > width && current) {
        lines.push(current);
        current = word;
      } else current = next;
    }
    if (current) lines.push(current);
    return lines.length ? lines : ['-'];
  };
  const begin = () => {
    pageNumber++;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 1754, 1240);
    ctx.fillStyle = '#071a35';
    ctx.fillRect(0, 0, 1754, 115);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 30px Arial';
    ctx.fillText('SAMPADHA CASH SEGMENT', left, 70);
    y = 155;
  };
  const finish = () => {
    ctx.fillStyle = '#6b7c91';
    ctx.font = '16px Arial';
    ctx.fillText('Cash Segment research report | Page ' + pageNumber, left, 1190);
    pages.push(
      Uint8Array.from(atob(canvas.toDataURL('image/jpeg', 0.94).split(',')[1]), (character) =>
        character.charCodeAt(0),
      ),
    );
  };
  const write = (text, font = 'bold 28px Arial', color = '#132a46', gap = 36) => {
    ctx.fillStyle = color;
    ctx.font = font;
    for (const line of wrap(text, right - left, font)) {
      ctx.fillText(line, left, y);
      y += gap;
    }
  };
  const tableHeader = () => {
    const height = 58;
    let x = left;
    ctx.fillStyle = '#0d3970';
    ctx.fillRect(
      left,
      y,
      columns.reduce((total, column) => total + column[2], 0),
      height,
    );
    for (const [, label, width] of columns) {
      ctx.strokeStyle = '#d5e2ef';
      ctx.strokeRect(x, y, width, height);
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 13px Arial';
      wrap(label, width - 12, 'bold 13px Arial')
        .slice(0, 3)
        .forEach((line, index) => ctx.fillText(line, x + 6, y + 18 + index * 15));
      x += width;
    }
    y += height;
  };
  const newContinuationPage = () => {
    finish();
    begin();
    write(report.title, 'bold 24px Arial', '#132a46', 30);
    write('CASH RECOMMENDATIONS - continued', 'bold 18px Arial', '#9a6716', 28);
    tableHeader();
  };
  begin();
  write(report.title, 'bold 34px Arial', '#132a46', 42);
  write(report.ref + ' | ' + report.created, '18px Arial', '#60748b', 34);
  const info = [
      ['Product', report.product],
      ['Report type', report.frequency || 'New report'],
      ['CSV file', report.fileName],
      ['Recommendations', String(report.rows.length)],
    ],
    infoWidth = 385,
    infoTop = y;
  info.forEach((item, index) => {
    const x = left + index * (infoWidth + 18);
    ctx.fillStyle = '#f4f8fc';
    ctx.fillRect(x, infoTop, infoWidth, 74);
    ctx.strokeStyle = '#c8d7e7';
    ctx.strokeRect(x, infoTop, infoWidth, 74);
    ctx.fillStyle = '#60748b';
    ctx.font = '14px Arial';
    ctx.fillText(item[0].toUpperCase(), x + 14, infoTop + 24);
    ctx.fillStyle = '#0d3970';
    ctx.font = 'bold 19px Arial';
    ctx.fillText(wrap(item[1], infoWidth - 28, 'bold 19px Arial')[0], x + 14, infoTop + 53);
  });
  y = infoTop + 110;
  write('CASH RECOMMENDATIONS', 'bold 22px Arial', '#9a6716', 30);
  tableHeader();
  report.rows.forEach((row, rowIndex) => {
    const cellLines = columns.map(([key, , width]) =>
        wrap(value(row, key), width - 12, '13px Arial'),
      ),
      height = Math.max(46, ...cellLines.map((lines) => lines.length * 16 + 14));
    if (y + height > bottom) newContinuationPage();
    let x = left;
    cellLines.forEach((lines, columnIndex) => {
      const width = columns[columnIndex][2];
      ctx.fillStyle = rowIndex % 2 ? '#f6f9fc' : '#fff';
      ctx.fillRect(x, y, width, height);
      ctx.strokeStyle = '#c8d7e7';
      ctx.strokeRect(x, y, width, height);
      ctx.fillStyle = '#14243b';
      ctx.font = '13px Arial';
      lines.forEach((line, lineIndex) => ctx.fillText(line, x + 6, y + 19 + lineIndex * 16));
      x += width;
    });
    y += height;
  });
  const tableWidth = columns.reduce((total, column) => total + column[2], 0);
  if (y + 120 > bottom) {
    finish();
    begin();
    write('REPORT NOTES', 'bold 22px Arial', '#0d3970', 32);
  } else y += 28;
  ctx.fillStyle = '#f6f9fc';
  ctx.fillRect(left, y, tableWidth, 90);
  ctx.strokeStyle = '#d7a33b';
  ctx.strokeRect(left, y, tableWidth, 90);
  ctx.fillStyle = '#0d3970';
  ctx.font = 'bold 18px Arial';
  ctx.fillText('Research communication', left + 18, y + 30);
  ctx.fillStyle = '#445b74';
  ctx.font = '16px Arial';
  ctx.fillText(
    'This report communicates research recommendations. It does not place trades or guarantee returns.',
    left + 18,
    y + 60,
  );
  finish();
  const encoder = new TextEncoder(),
    chunks = [],
    offsets = [0];
  let size = 0;
  const push = (data) => {
    const bytes = typeof data === 'string' ? encoder.encode(data) : data;
    chunks.push(bytes);
    size += bytes.length;
  };
  const object = (id, content) => {
    offsets[id] = size;
    push(id + ' 0 obj\n' + content + '\nendobj\n');
  };
  push('%PDF-1.4\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(
    2,
    '<< /Type /Pages /Count ' +
      pages.length +
      ' /Kids [' +
      pages.map((_, index) => 3 + index * 3 + ' 0 R').join(' ') +
      '] >>',
  );
  pages.forEach((image, index) => {
    const id = 3 + index * 3;
    object(
      id,
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 841.89 595.28] /Resources << /XObject << /Img ' +
        (id + 1) +
        ' 0 R >> >> /Contents ' +
        (id + 2) +
        ' 0 R >>',
    );
    offsets[id + 1] = size;
    push(
      id +
        1 +
        ' 0 obj\n<< /Type /XObject /Subtype /Image /Width 1754 /Height 1240 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' +
        image.length +
        ' >>\nstream\n',
    );
    push(image);
    push('\nendstream\nendobj\n');
    const commands = 'q 841.89 0 0 595.28 0 0 cm /Img Do Q';
    object(id + 2, '<< /Length ' + commands.length + ' >>\nstream\n' + commands + '\nendstream');
  });
  const xref = size;
  push('xref\n0 ' + offsets.length + '\n0000000000 65535 f \n');
  offsets.slice(1).forEach((offset) => push(String(offset).padStart(10, '0') + ' 00000 n \n'));
  push('trailer\n<< /Size ' + offsets.length + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF');
  return new Blob(chunks, { type: 'application/pdf' });
}

// ───────────── data (from the workspace loaded by role-app.js) ─────────────
const cashReports = () =>
  (state.ws?.reports || [])
    .filter((r) => r.segment === 'Cash' && researchOwner(r))
    .map((r) => ({
      ...r,
      product: r.cashProduct,
      rows: r.cashRows,
    }));
const cashFindReport = (id) => cashReports().find((r) => r.id === id) || null;
const cashClients = () => state.ws?.cashClients || [];
// The PDF itself is stored ('upload', 'pack'); 'portfolio' reports build theirs from their rows.
const cashHasStoredPdf = (report) => report.cashKind !== 'portfolio' || report.pdfVersion > 1;
const CASH_PDF_LIMIT = 10 * 1024 * 1024; // what the esign function accepts
// Checks an uploaded report and returns its fingerprint. Aadhaar eSign signs PDFs only.
async function cashCheckPdf(file) {
  if (/\.docx?$/i.test(file.name))
    throw new Error('Aadhaar eSign signs PDFs only. In Word use File → Save As → PDF, then upload the PDF.');
  if (!file.name.toLowerCase().endsWith('.pdf')) throw new Error(file.name + ' is not a PDF.');
  if (file.size > CASH_PDF_LIMIT)
    throw new Error(file.name + ' is larger than 10 MB, the most Aadhaar eSign accepts.');
  const bytes = await file.arrayBuffer();
  if (new TextDecoder().decode(bytes.slice(0, 5)) !== '%PDF-')
    throw new Error(file.name + ' is not a readable PDF.');
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const cashStatusLabel = (report) =>
  report.recipients.length
    ? 'Sent to ' + report.recipients.length + (report.recipients.length === 1 ? ' client' : ' clients')
    : report.esignStatus === 'Signed'
      ? 'Signed · not sent'
      : report.esignStatus === 'Requested'
        ? 'Signing in progress'
        : 'Not signed';

// ───────────── library: Strategy × Monthly / Quarterly / Half-Yearly ─────────────
function cashReportCell(frequency, product) {
  const reports = cashReports()
    .filter(
      (report) =>
        !report.voided &&
        report.cashKind !== 'pack' &&
        report.frequency === frequency &&
        report.product === product,
    )
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, 2);
  if (!reports.length) return '<p class="muted">No reports yet.</p>';
  return (
    '<div class="cash-report-list">' +
    reports
      .map(
        (report) =>
          '<article><div><strong>' +
          cashEscape(report.title) +
          '</strong><small>' +
          cashEscape(report.ref) +
          ' · ' +
          cashEscape(report.created) +
          '</small><small>' +
          cashEscape(cashStatusLabel(report)) +
          '</small></div><div class="cash-report-actions"><button type="button" class="btn secondary" data-cash-view="' +
          report.id +
          '">View PDF</button>' +
          (typeof reportWithdrawButton === 'function' ? reportWithdrawButton(report) : '') +
          '</div></article>',
      )
      .join('') +
    '</div>'
  );
}
function cashReportGroups() {
  return (
    '<section class="card cash-report-table-card"><div class="table-wrap"><table class="table cash-report-matrix"><thead><tr><th>Strategy</th><th>Monthly</th><th>Quarterly</th><th>Half-Yearly</th></tr></thead><tbody>' +
    Object.entries(CASH_PRODUCTS)
      .map(
        ([product, name]) =>
          '<tr><th scope="row"><strong>' +
          product +
          '</strong><small>' +
          name +
          '</small></th>' +
          CASH_FREQUENCIES.map(
            (frequency) => '<td>' + cashReportCell(frequency, product) + '</td>',
          ).join('') +
          '</tr>',
      )
      .join('') +
    '</tbody></table></div></section>'
  );
}
function cashCreateForm() {
  return (
    '<article class="card panel cash-create-card"><div class="panel-head"><div><p class="overline">New Cash report</p><h3>Upload Cash Segment report</h3><p>Select the market-cap product and reporting period, then upload the finished report as a PDF.</p></div></div><form id="cashCreateForm"><div class="form-grid three"><label class="field">Product<select name="product" required><option value="">Select product</option>' +
    Object.entries(CASH_PRODUCTS)
      .map(([code, name]) => '<option value="' + code + '">' + name + '</option>')
      .join('') +
    '</select></label><label class="field">Report frequency<select name="frequency" required><option value="">Select report frequency</option><option>Monthly</option><option>Quarterly</option><option>Half-Yearly</option></select></label><label class="field">Report PDF<input name="pdf" type="file" accept=".pdf,application/pdf" required disabled><small id="cashPdfHint">Select the product and frequency first.</small></label></div><div class="cash-form-actions"><button class="btn primary" disabled>Upload report</button></div><p id="cashCreateMessage" class="research-message research-error" role="alert"></p></form></article>'
  );
}

// ───────────── preview, Aadhaar eSign, client selection ─────────────
function cashPdfPanel(report) {
  return (
    '<article class="card panel cash-pdf-shell"><div class="panel-head"><div><p class="overline">' +
    cashEscape(report.ref) +
    ' · ' +
    cashEscape(cashStatusLabel(report)) +
    '</p><h3>Report PDF</h3><p>' +
    cashEscape(report.title) +
    ' · ' +
    cashEscape(cashProductName(report.product)) +
    ' · ' +
    (report.cashKind === 'upload'
      ? 'uploaded report (' + cashEscape(report.fileName) + ')'
      : report.rows.length + (report.rows.length === 1 ? ' recommendation' : ' recommendations')) +
    '</p></div><div class="cash-report-actions"><button type="button" class="btn secondary" data-cash-download="' +
    report.id +
    '">Download PDF</button>' +
    '</div></div><p id="cashPdfStatus" class="research-message" role="status">Generating PDF preview...</p><iframe id="cashPdfViewer" data-report="' +
    report.id +
    '" title="' +
    cashEscape(report.title) +
    ' PDF preview"></iframe></article>'
  );
}
// Uploaded report, unsigned: only the eSign form; clients are chosen once it is signed.
// Older reports, unsigned: choose CARE PaRRVA and clients first, then one button signs and, once the
// signature is confirmed, sends (one-click Sign & Send, as for Multi).
// Signed: the send form for what is left.
function cashSignPanel(report) {
  const clients =
    '<section id="cashClientSection" class="cash-client-section">' +
    cashClientSelection(report) +
    '</section>';
  if (report.esignStatus === 'Signed')
    return (
      '<article class="card panel cash-otp-card"><h3>Aadhaar eSign</h3><p class="research-notice">Signed with Aadhaar eSign by <strong>' +
      cashEscape(report.signerName) +
      '</strong> on ' +
      cashEscape(report.signed) +
      '. Clients receive this signed PDF.</p></article>' +
      clients
    );
  const signOnly = report.cashKind === 'upload',
    requested = report.esignStatus === 'Requested';
  return (
    (signOnly ? '' : clients) +
    '<article class="card panel cash-otp-card"><h3>Aadhaar eSign</h3><p class="research-notice">Sign the PDF above with your Aadhaar. You will be taken to the secure NSDL eSign page; the OTP goes to the mobile number linked to your Aadhaar. ' +
    (signOnly
      ? 'After signing you come back here and choose the clients.' +
        (requested ? ' If the eSign page did not bring you back, click Check signing status.' : '')
      : 'As soon as the signature is confirmed, the report is sent to what you chose above. If the eSign page ends on the signed PDF instead of bringing you back, return to this report and click Check signing status: sending continues from there.') +
    '</p><form id="cashSignForm" data-report="' +
    report.id +
    '"><label class="research-check"><input type="checkbox" name="consent">I have reviewed this Cash Segment report and will sign it with my Aadhaar eSign.</label><label class="field">Your mobile number<input name="mobile" type="tel" inputmode="numeric" autocomplete="tel" maxlength="14" required placeholder="10-digit mobile" value="' +
    cashEscape(researchRememberedMobile()) +
    '"></label><div class="cash-otp-actions"><button class="btn primary" id="cashSignButton">' +
    (sendPlanHasWork(cashSendChoices(null, report)) ? 'Sign with Aadhaar & send' : 'Sign with Aadhaar eSign') +
    '</button>' +
    (requested
      ? '<button type="button" class="btn secondary" data-cash-esign-check="' +
        report.id +
        '">Check signing status</button>'
      : '') +
    '</div><p id="cashSignStatus" class="research-message" role="status">' +
    (requested ? 'A signing request is open. Finish it on the eSign page, or start again.' : '') +
    '</p></form></article>'
  );
}
// What the send form asks for: { toParrva, ids } (client login IDs). Without a form (while the
// page is being built) it reports the defaults the form starts with.
function cashSendChoices(form, report) {
  if (!form)
    return {
      toParrva:
        !cashHasStoredPdf(report) &&
        report.parrvaStatus !== 'Submitted' &&
        !cashParrvaProblem(report).text,
      ids: [],
    };
  return {
    toParrva: !!form.elements.parrva?.checked && !form.elements.parrva.disabled,
    ids: [...form.querySelectorAll('[name=client]:checked:not(:disabled)')].map((input) => input.value),
  };
}
function cashSignLabel() {
  const button = document.querySelector('#cashSignButton'),
    form = document.querySelector('#cashSendForm');
  if (button && form)
    button.textContent = sendPlanHasWork(cashSendChoices(form))
      ? 'Sign with Aadhaar & send'
      : 'Sign with Aadhaar eSign';
}
// The summary shown before a Cash report goes out: resolves true when the analyst confirms.
// signing: the send follows the Aadhaar eSign that is about to start.
function cashSendSummary(report, plan, signing) {
  const clients = cashClients().filter((c) => plan.ids.includes(c.login_id)),
    warnings = [];
  if (signing)
    warnings.push(
      'You sign first. As soon as the signature is confirmed, this goes out without asking again.',
    );
  if (plan.toParrva)
    warnings.push(
      'It is filed with CARE PaRRVA first and cannot be withdrawn there. Clients receive it only once PaRRVA accepts it.',
    );
  const parts = [
    plan.toParrva ? 'CARE PaRRVA' : '',
    clients.length ? clients.length + (clients.length === 1 ? ' client' : ' clients') : '',
  ].filter(Boolean);
  return sendSummary({
    title: (signing ? 'Sign and send ' : 'Send ') + report.ref + '?',
    rows: [
      ['Report', cashEscape(report.title)],
      ['Product', cashEscape(cashProductName(report.product))],
      ['Signature', signing ? 'You are about to sign' : 'Signed with Aadhaar eSign'],
      [
        'CARE PaRRVA',
        plan.toParrva
          ? 'Will be filed now'
          : report.parrvaStatus === 'Submitted'
            ? 'Accepted'
            : 'Not filed, and not part of this send',
      ],
    ],
    clients: clients.map((c) => ({
      name: c.full_name,
      id: c.login_id,
      warn: sendSummaryGaps(c.id, 'Cash'),
    })),
    warnings,
    confirm: (signing ? 'Sign and send to ' : 'Send to ') + parts.join(' and '),
  });
}
// Sends a signed Cash report as planned: CARE PaRRVA first, clients only once PaRRVA has accepted
// it. On failure the error message also says what had already gone out.
async function cashDispatch(report, plan) {
  const say = (text) => {
      const status = document.querySelector('#cashSendStatus');
      if (status) status.textContent = text;
    },
    done = [];
  try {
    if (plan.toParrva) {
      say('Sending to CARE PaRRVA...');
      const parrva = await Api.parrvaSubmit(report.id);
      done.push(
        'CARE PaRRVA accepted ' +
          parrva.portfolios +
          ' portfolio(s) with ' +
          parrva.holdings +
          ' holdings.',
      );
      cashTrackRa('Cash Segment', 'Sent to CARE PaRRVA', report.title);
    }
    if (plan.ids.length) {
      say('Delivering to clients...');
      const result = await Api.sendCashReport(report.id, plan.ids);
      done.push('Delivered to ' + result.delivered + (result.delivered === 1 ? ' client.' : ' clients.'));
      cashTrackRa(
        'Cash Segment',
        'Sent report',
        report.title + ' to ' + result.delivered + (result.delivered === 1 ? ' client' : ' clients'),
      );
    }
  } catch (error) {
    await refreshWorkspace().catch(() => {});
    cashShowReport(report.id);
    throw new Error((done.length ? done.join(' ') + ' ' : '') + error.message);
  }
  await refreshWorkspace();
  cashShowReport(report.id);
  toast(done.join(' '), 'seal');
}
// CARE PaRRVA, Portfolio API: rows sharing a PortfolioName are one portfolio. PaRRVA refuses a
// portfolio unless its weightages add up to 1 and it holds 2 to 100 distinct securities.
function cashParrvaProblem(report) {
  const portfolios = new Map();
  for (const row of report.rows) {
    const p = portfolios.get(row.portfolioName) || { total: 0, isins: new Set() };
    p.total += row.weightage;
    p.isins.add(row.isin);
    portfolios.set(row.portfolioName, p);
  }
  for (const [name, p] of portfolios) {
    if (Math.abs(p.total - 1) > 0.0005)
      return {
        portfolios,
        text: `The weightages of portfolio "${name}" add up to ${p.total.toFixed(4)}; CARE PaRRVA needs exactly 1.`,
      };
    if (p.isins.size < 2 || p.isins.size > 100)
      return {
        portfolios,
        text: `Portfolio "${name}" has ${p.isins.size} distinct securities; CARE PaRRVA needs 2 to 100.`,
      };
  }
  return { portfolios, text: '' };
}
function cashParrvaChoice(report) {
  if (cashHasStoredPdf(report)) return '';
  if (report.parrvaStatus === 'Submitted')
    return (
      '<p class="research-parrva research-parrva-done"><strong>CARE PaRRVA:</strong> submitted on ' +
      cashEscape(report.parrvaSubmitted) +
      '.</p>'
    );
  // The last filing may have reached NSE: no resend until an Admin records what CARE PaRRVA shows.
  if (report.parrvaUnknown)
    return (
      '<div class="research-parrva"><p class="research-message research-error"><strong>CARE PaRRVA: outcome unknown.</strong> ' +
      cashEscape(report.parrvaMessage) +
      '</p>' +
      (typeof parrvaResolveControls === 'function' ? parrvaResolveControls(report) : '') +
      '</div>'
    );
  const { portfolios, text: problem } = cashParrvaProblem(report);
  return (
    '<div class="research-parrva"><label class="research-check"><input type="checkbox" name="parrva"' +
    (problem ? ' disabled' : ' checked') +
    '>Send to CARE PaRRVA (Portfolio API, ' +
    portfolios.size +
    (portfolios.size === 1 ? ' portfolio, ' : ' portfolios, ') +
    report.rows.length +
    ' holdings)</label>' +
    (problem
      ? '<p class="research-message research-error">' +
        cashEscape(problem) +
        ' Create the report again from a corrected CSV to send it there.</p>'
      : '') +
    (report.parrvaStatus === 'Failed'
      ? '<p class="research-message research-error">Last attempt failed: ' +
        cashEscape(report.parrvaMessage) +
        '</p>'
      : '') +
    '</div>'
  );
}
function cashClientSelection(report) {
  const received = new Set(report.recipients),
    clients = cashClients();
  return (
    '<article class="card panel"><h3>' +
    (cashHasStoredPdf(report)
      ? report.esignStatus === 'Signed'
        ? 'Send to clients'
        : 'Who should receive this pack?'
      : report.esignStatus === 'Signed'
        ? 'Send to CARE PaRRVA & clients'
        : 'Where should this report go?') +
    '</h3><p>' +
    (report.recipients.length
      ? 'Delivered to ' +
        report.recipients.length +
        (report.recipients.length === 1 ? ' client on ' : ' clients on ') +
        cashEscape(report.sent) +
        '. You can also send it to more clients.'
      : cashHasStoredPdf(report)
        ? report.esignStatus === 'Signed'
          ? 'Signed. Choose the clients whose plan includes Cash.'
          : 'Choose the clients whose plan includes Cash. It is sent automatically as soon as your Aadhaar signature is confirmed.'
        : (report.esignStatus === 'Signed'
            ? 'Report signed. Choose CARE PaRRVA, clients whose plan includes Cash, or both.'
            : 'Choose CARE PaRRVA, clients whose plan includes Cash, or both. It is sent automatically as soon as your Aadhaar signature is confirmed.') +
          ' When both are chosen, CARE PaRRVA is sent first and clients receive the report only if it is accepted.') +
    '</p>' +
    (typeof reportSupersedesField === 'function' ? reportSupersedesField(report) : '') +
    '<form id="cashSendForm" data-report="' +
    report.id +
    '">' +
    cashParrvaChoice(report) +
    '<div class="cash-client-grid">' +
    clients
      .map(
        (client) =>
          '<label><input type="checkbox" name="client" value="' +
          cashEscape(client.login_id) +
          '"' +
          (received.has(client.id) ? ' checked disabled' : '') +
          '><span><b>' +
          cashEscape(client.login_id) +
          '</b><small>' +
          cashEscape(client.full_name) +
          (received.has(client.id) ? ' · received' : '') +
          (typeof complianceNote === 'function'
            ? cashEscape(complianceNote(client.id, 'Cash'))
            : '') +
          '</small></span></label>',
      )
      .join('') +
    (clients.length ? '' : '<p class="muted">No clients with a Cash plan.</p>') +
    '</div><p id="cashSendStatus" class="research-message" role="status"></p>' +
    (report.esignStatus === 'Signed' ? '<button class="btn primary">Send</button>' : '') +
    '</form></article>'
  );
}
function cashStrategyPage() {
  if (!['ra', 'admin'].includes(state.role))
    return '<article class="card panel">Research workspace access required.</article>';
  const report = cashSelectedId ? cashFindReport(cashSelectedId) : null;
  if (report)
    return (
      '<div class="cash-form-actions"><button type="button" class="btn secondary" data-cash-back>Back to Cash reports</button></div><section id="cashPreviewRegion" class="cash-preview-region">' +
      cashPdfPanel(report) +
      cashSignPanel(report) +
      reportDeliveryCard(report) +
      '</section>'
    );
  return (
    cashCreateForm() +
    '<section class="cash-library-heading"><div><h3>Report library</h3></div><p>The latest two reports for each strategy and period.</p></section>' +
    cashReportGroups()
  );
}

// ───────────── PDF: locally generated preview, or the stored eSigned copy ─────────────
const cashPdfBlob = (report) =>
  report.esignStatus === 'Signed'
    ? Api.downloadFile(report.signedPdfPath)
    : cashHasStoredPdf(report) || report.approved
      ? Api.downloadFile(report.id + '/preview.pdf')
      : cashCreatePdfBlob(report);
function cashReleasePdf() {
  if (cashPdfUrl) {
    URL.revokeObjectURL(cashPdfUrl);
    cashPdfUrl = '';
  }
}
async function cashRefreshPdf(report) {
  const viewer = document.querySelector('#cashPdfViewer'),
    status = document.querySelector('#cashPdfStatus');
  if (!viewer || viewer.dataset.report !== report.id) return;
  if (status) status.textContent = 'Generating PDF preview...';
  const blob = await cashPdfBlob(report);
  const current = document.querySelector('#cashPdfViewer');
  if (!current || current.dataset.report !== report.id) return;
  cashReleasePdf();
  cashPdfUrl = URL.createObjectURL(blob);
  current.src = cashPdfUrl + '#toolbar=1&navpanes=0';
  if (document.querySelector('#cashPdfStatus'))
    document.querySelector('#cashPdfStatus').textContent =
      report.esignStatus === 'Signed'
        ? 'Aadhaar eSigned PDF.'
        : 'Unsigned preview. This is the PDF you will sign.';
}
async function cashDownload(report) {
  const blob = await cashPdfBlob(report),
    url = URL.createObjectURL(blob),
    link = document.createElement('a');
  link.href = url;
  link.download = reportFileName(report);
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ───────────── RA activity (this browser session) ─────────────
function cashTrackRa(area, action, detail) {
  if (state.role !== 'ra') return;
  const latest = cashRaActivity[0];
  if (latest && latest.area === area && latest.action === action && latest.detail === detail)
    return;
  cashRaActivity.unshift({ time: cashNow(), area, action, detail });
  cashRaActivity.splice(12);
}
function renderRaActivity() {
  if (!cashRaActivity.length)
    return '<p class="muted">Activity appears here as you open report areas and work on reports.</p>';
  return (
    '<div class="table-wrap"><table class="table ra-activity-table"><thead><tr><th>Time</th><th>RA Area</th><th>Activity</th><th>Details</th></tr></thead><tbody>' +
    cashRaActivity
      .slice(0, 8)
      .map(
        (item) =>
          '<tr><td class="stamp">' +
          cashEscape(item.time) +
          '</td><td><b>' +
          cashEscape(item.area) +
          '</b></td><td><span class="status green">' +
          cashEscape(item.action) +
          '</span></td><td>' +
          cashEscape(item.detail) +
          '</td></tr>',
      )
      .join('') +
    '</tbody></table></div>'
  );
}

// ───────────── signing (shared esign Edge Function) ─────────────
async function cashConfirmSign(reportId) {
  const status = document.querySelector('#cashSignStatus');
  if (status) status.textContent = 'Confirming the signature...';
  const result = await Api.esignVerify(reportId);
  await refreshWorkspace();
  if (result.status !== 'Signed') {
    cashShowReport(reportId);
    if (document.querySelector('#cashSignStatus'))
      document.querySelector('#cashSignStatus').textContent =
        result.message ||
        'The signature is not confirmed yet. Finish signing, then use Check signing status.';
    return;
  }
  cashShowReport(reportId);
  const report = cashFindReport(reportId);
  if (report) cashTrackRa('Cash Segment', 'Signed with Aadhaar eSign', report.title);
  toast('Cash report signed with Aadhaar eSign.', 'seal');
  // One-click Sign & Send: send what was chosen before signing, now that the signature is confirmed.
  const plan = sendPlanTake(reportId);
  if (!plan || !report) return;
  const sendStatus = document.querySelector('#cashSendStatus');
  if (sendStatus) sendStatus.textContent = 'Signed. Sending now...';
  await cashDispatch(report, plan).catch((error) => {
    const after = document.querySelector('#cashSendStatus');
    if (after)
      after.textContent = error.message + ' Check the choices above and press Send to try again.';
  });
}
async function cashStartSign(report, form) {
  const status = document.querySelector('#cashSignStatus'),
    buttons = form.querySelectorAll('button');
  if (!form.elements.consent.checked) {
    status.textContent = 'Tick the confirmation to continue.';
    return;
  }
  // Sign & send goes out the moment the signature is confirmed, so it is confirmed before signing.
  const choices = document.querySelector('#cashSendForm'),
    sendPlan = choices ? cashSendChoices(choices) : null;
  if (sendPlanHasWork(sendPlan) && !(await cashSendSummary(report, sendPlan, true))) return;
  buttons.forEach((b) => (b.disabled = true));
  try {
    sendPlanSave(report.id, sendPlan);
    status.textContent = 'Preparing the PDF for signing...';
    // An uploaded PDF is already the file to sign; so is the stored PDF of an approved report.
    if (!cashHasStoredPdf(report) && !report.approved)
      await Api.uploadPreviewPdf(report.id, await cashCreatePdfBlob(report));
    status.textContent = 'Opening the eSign page...';
    const returnUrl = new URL(
      location.pathname,
      location.protocol === 'https:' ? location.origin : window.SAMPADHA_CONFIG.liveSiteUrl,
    );
    returnUrl.searchParams.set(CASH_RETURN_PARAM, report.id);
    const start = await Api.esignStart(report.id, form.elements.mobile.value, returnUrl.href);
    researchRememberMobile(form.elements.mobile.value.trim());
    cashTrackRa('Cash Segment', 'Started Aadhaar eSign', report.title);
    location.href = start.url;
  } catch (error) {
    if (document.querySelector('#cashSignStatus'))
      document.querySelector('#cashSignStatus').textContent = error.message;
    buttons.forEach((b) => (b.disabled = false));
  }
}
// Back from the eSign page: reopen the Cash report and confirm the signature with the server.
async function cashResumeSign() {
  const params = new URLSearchParams(location.search),
    reportId = params.get(CASH_RETURN_PARAM);
  if (!reportId) return;
  params.delete(CASH_RETURN_PARAM);
  history.replaceState(null, '', location.pathname + (params.size ? '?' + params : ''));
  const report = cashFindReport(reportId);
  if (!report) return;
  cashShowReport(reportId);
  if (report.esignStatus !== 'Signed')
    await cashConfirmSign(reportId).catch((error) => {
      if (document.querySelector('#cashSignStatus'))
        document.querySelector('#cashSignStatus').textContent = error.message;
    });
}

// ───────────── navigation ─────────────
function cashShowCurrent() {
  cashInternalRender = true;
  show('cashSegment');
  cashInternalRender = false;
}
function cashShowReport(reportId) {
  cashSelectedId = reportId;
  cashShowCurrent();
  window.scrollTo(0, 0);
}
pages.cashSegment = cashStrategyPage;
titles.cashSegment = 'Cash Segment';
const cashOriginalShow = show;
show = function (page) {
  if (state.role === 'ra' && !cashInternalRender)
    cashTrackRa(titles[page] || page, 'Viewed tab', 'Opened ' + (titles[page] || page));
  if (page !== 'cashSegment') cashReleasePdf();
  if (page === 'cashSegment' && !cashInternalRender) cashSelectedId = null;
  cashOriginalShow(page);
  if (!cashInternalRender) window.scrollTo(0, 0);
  if (page === 'cashSegment' && cashSelectedId) {
    const report = cashFindReport(cashSelectedId);
    if (report)
      cashRefreshPdf(report).catch((error) => {
        const status = document.querySelector('#cashPdfStatus');
        if (status) status.textContent = 'PDF preview could not be generated: ' + error.message;
      });
  }
};
const cashOriginalEnterPortal = enterPortal;
enterPortal = async function (profile) {
  await cashOriginalEnterPortal(profile);
  await cashResumeSign();
};
const cashOriginalLogout = document.querySelector('#logout').onclick;
document.querySelector('#logout').onclick = () => {
  cashReleasePdf();
  cashSelectedId = null;
  cashRaActivity.splice(0);
  cashOriginalLogout();
};

// ───────────── events ─────────────
document.querySelector('#content').addEventListener('click', (event) => {
  if (event.target.closest('[data-cash-back]')) {
    cashSelectedId = null;
    cashShowCurrent();
    window.scrollTo(0, 0);
    return;
  }
  const view = event.target.closest('[data-cash-view]');
  if (view) {
    const report = cashFindReport(view.dataset.cashView);
    cashShowReport(view.dataset.cashView);
    if (report) cashTrackRa('Cash Segment', 'Viewed PDF', report.title);
    return;
  }
  const download = event.target.closest('[data-cash-download]');
  if (download) {
    const report = cashFindReport(download.dataset.cashDownload);
    if (report) {
      cashTrackRa('Cash Segment', 'Downloaded PDF', report.title);
      cashDownload(report).catch((error) => toast('PDF could not be created: ' + error.message));
    }
    return;
  }
  const check = event.target.closest('[data-cash-esign-check]');
  if (check) {
    check.disabled = true;
    cashConfirmSign(check.dataset.cashEsignCheck)
      .catch((error) => {
        if (document.querySelector('#cashSignStatus'))
          document.querySelector('#cashSignStatus').textContent = error.message;
      })
      .finally(() => (check.disabled = false));
  }
});
document.querySelector('#content').addEventListener('submit', async (event) => {
  if (event.target.id === 'cashCreateForm') {
    event.preventDefault();
    const form = event.target,
      message = document.querySelector('#cashCreateMessage'),
      button = form.querySelector('button:not([type=button])'),
      file = form.elements.pdf.files[0],
      product = form.elements.product.value,
      frequency = form.elements.frequency.value;
    message.textContent = '';
    try {
      if (!product) throw new Error('Select the product.');
      if (!frequency) throw new Error('Select Monthly, Quarterly or Half-Yearly.');
      if (!file) throw new Error('Choose the report PDF.');
      const sha = await cashCheckPdf(file);
      button.disabled = true;
      message.textContent = 'Uploading report...';
      const created = await Api.createCashUploadDraft(product, frequency, file.name, sha);
      await Api.uploadPreviewPdf(created.id, file);
      await refreshWorkspace();
      cashTrackRa(
        'Cash Segment',
        'Uploaded report',
        cashProductName(product) + ' ' + frequency + ' report: ' + file.name,
      );
      cashShowReport(created.id);
    } catch (error) {
      message.textContent = error.message;
      button.disabled = false;
    }
    return;
  }
  if (event.target.id === 'cashSignForm') {
    event.preventDefault();
    const report = cashFindReport(event.target.dataset.report);
    if (report) await cashStartSign(report, event.target);
    return;
  }
  if (event.target.id === 'cashSendForm') {
    event.preventDefault();
    const form = event.target,
      report = cashFindReport(form.dataset.report),
      status = document.querySelector('#cashSendStatus'),
      button = form.querySelector('button:not([type=button])'),
      plan = cashSendChoices(form);
    // Before signing there is no Send button: the sign button sends.
    if (!report || !button) return;
    if (!sendPlanHasWork(plan)) {
      status.textContent = 'Choose CARE PaRRVA, at least one client, or both.';
      return;
    }
    if (!(await cashSendSummary(report, plan, false))) return;
    button.disabled = true;
    await cashDispatch(report, plan).catch((error) => {
      const after = document.querySelector('#cashSendStatus');
      if (after) after.textContent = error.message;
    });
  }
});
// The sign button says what it will do: sign only, or sign and send.
document.querySelector('#content').addEventListener('change', (event) => {
  if (event.target.closest('#cashSendForm')) cashSignLabel();
  // The PDF can only be chosen, and uploaded, once the product and frequency are set.
  const form = event.target.closest('#cashCreateForm');
  if (!form) return;
  const ready = Boolean(form.elements.product.value && form.elements.frequency.value),
    input = form.elements.pdf;
  input.disabled = !ready;
  if (!ready) input.value = '';
  document.querySelector('#cashPdfHint').textContent = ready
    ? 'PDF, up to 10 MB. Save Word reports as PDF first.'
    : 'Select the product and frequency first.';
  form.querySelector('button:not([type=button])').disabled = !ready || !input.files.length;
});
