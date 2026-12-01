// A printable invoice for each payment recorded on a renewal.
//
// The payment row already holds the invoice number, the period and the GST split (migration
// 20261127020000); this lays it out as a page that prints or saves as PDF from the browser.
// The firm's GST details come from config.js (firm.gstin, address, state, sac). Until the GSTIN is
// filled in, the page is a "Payment receipt", never a "Tax invoice": a tax invoice without the
// supplier's GSTIN is not valid, so the portal does not pretend to issue one.
//
// No client address is held, so the place of supply is the firm's own state (IGST Act s.12(2)(b)):
// the GST is shown as CGST and SGST in equal halves.
const invoiceRupee = (n) => Api.fmt.rupee(n, 2);

// 1,23,456.50 → "One lakh twenty-three thousand four hundred fifty-six rupees and fifty paise only"
function invoiceWords(amount) {
  const ones = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'],
    tens = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'],
    below100 = (n) => (n < 20 ? ones[n] : tens[Math.floor(n / 10)] + (n % 10 ? '-' + ones[n % 10] : '')),
    below1000 = (n) =>
      [n >= 100 ? ones[Math.floor(n / 100)] + ' hundred' : '', below100(n % 100)].filter(Boolean).join(' '),
    whole = (n) => {
      if (!n) return 'zero';
      const parts = [];
      for (const [size, name] of [[1e7, 'crore'], [1e5, 'lakh'], [1e3, 'thousand']]) {
        if (n >= size) parts.push(whole(Math.floor(n / size)) + ' ' + name);
        n %= size;
      }
      if (n) parts.push(below1000(n));
      return parts.join(' ');
    },
    paise = Math.round(Number(amount) * 100),
    text =
      whole(Math.floor(paise / 100)) + ' rupees' + (paise % 100 ? ' and ' + below100(paise % 100) + (paise % 100 === 1 ? ' paisa' : ' paise') : '') + ' only';
  return text[0].toUpperCase() + text.slice(1);
}

const invoiceFirm = () => window.SAMPADHA_CONFIG.firm || {};
const invoiceIsTax = () => Boolean(invoiceFirm().gstin);

function invoiceClient(p) {
  const found = (state.ws?.directory || []).find((x) => x.id === p.client_id);
  if (found) return { name: found.full_name, login: found.login_id, email: found.email, mobile: found.mobile, pan: found.pan };
  const u = state.user || {};
  return u.uid === p.client_id
    ? { name: u.person, login: u.id, email: u.email, mobile: u.mobile, pan: u.pan }
    : { name: '', login: state.ws?.idToLogin?.get(p.client_id) || '' };
}

// The whole page as one HTML document, with its own styles, so it prints the same from any screen.
function invoiceDocument(p) {
  const firm = invoiceFirm(),
    tax = invoiceIsTax(),
    client = invoiceClient(p),
    plan = (state.ws?.plans || []).find((x) => x.code === p.plan_code),
    gst = Number(p.gst || 0),
    half = Math.round(gst * 50) / 100,
    rate = Number(p.gst_rate || 0),
    clean = (v) => (v && v !== '—' ? esc(v) : ''),
    line = (label, value) => (value ? `<div><span>${label}</span><b>${value}</b></div>` : ''),
    period =
      p.period_from && p.period_to
        ? `${Api.fmt.dateOnly(p.period_from)} to ${Api.fmt.dateOnly(p.period_to)}`
        : esc(p.period_label || '');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(p.invoice_no)}</title><style>
@page{size:A4;margin:16mm}
*{box-sizing:border-box}
body{margin:0;padding:24px;font:13px/1.5 "Segoe UI",Arial,sans-serif;color:#14202e;background:#fff}
h1{margin:0;font-size:20px;letter-spacing:.02em}
h2{margin:0 0 4px;font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:#5b6775;font-weight:600}
p{margin:0}
.top{display:flex;justify-content:space-between;gap:24px;padding-bottom:16px;border-bottom:2px solid #14202e}
.top .kind{text-align:right}
.kind b{display:block;font-size:18px;text-transform:uppercase;letter-spacing:.06em}
.muted{color:#5b6775}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin:20px 0}
.facts div{display:flex;justify-content:space-between;gap:16px;padding:2px 0}
.facts span{color:#5b6775}
table{width:100%;border-collapse:collapse;margin-top:4px}
th,td{padding:9px 10px;border:1px solid #c9d1da;text-align:left;vertical-align:top}
th{background:#f1f4f7;font-size:12px}
.num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
tfoot td{border:0;padding:5px 10px}
tfoot tr.total td{border-top:2px solid #14202e;font-size:15px;font-weight:700}
.words{margin-top:14px}
.paid{margin-top:14px;padding:10px 12px;border:1px solid #c9d1da;border-radius:4px}
.foot{margin-top:28px;padding-top:12px;border-top:1px solid #c9d1da;font-size:11.5px;color:#5b6775}
.foot p+p{margin-top:4px}
@media print{body{padding:0}}
</style></head><body>
<div class="top"><div><h1>${esc(firm.legalName || firm.name || 'Sampadha')}</h1>${firm.address ? `<p>${esc(firm.address)}</p>` : ''}<p class="muted">${esc(firm.registration || '')}</p>${tax ? `<p>GSTIN <b>${esc(firm.gstin)}</b>${firm.state ? ' · ' + esc(firm.state) + (firm.stateCode ? ' (' + esc(firm.stateCode) + ')' : '') : ''}</p>` : ''}</div>
<div class="kind"><b>${tax ? 'Tax invoice' : 'Payment receipt'}</b><p>${esc(p.invoice_no)}</p><p class="muted">${Api.fmt.dateOnly(p.paid_on)}</p></div></div>
<div class="cols"><div><h2>Billed to</h2><p><b>${clean(client.name) || 'Client'}</b></p><div class="facts">${line('Client ID', clean(client.login))}${line('PAN', clean(client.pan))}${line('Email', clean(client.email))}${line('Mobile', clean(client.mobile))}</div></div>
<div><h2>Details</h2><div class="facts">${line(tax ? 'Invoice number' : 'Receipt number', esc(p.invoice_no))}${line('Date', Api.fmt.dateOnly(p.paid_on))}${tax && firm.state ? line('Place of supply', esc(firm.state) + (firm.stateCode ? ' (' + esc(firm.stateCode) + ')' : '')) : ''}${line('Billing', esc(p.billing || ''))}</div></div></div>
<table><thead><tr><th>Description</th>${tax ? '<th>SAC</th>' : ''}<th class="num">Amount</th></tr></thead>
<tbody><tr><td><b>${esc(firm.serviceDescription || 'Research analyst subscription')}${plan ? ': ' + esc(plan.name) : ''}</b><br><span class="muted">Period ${period}</span></td>${tax ? `<td>${esc(firm.sac || '')}</td>` : ''}<td class="num">${invoiceRupee(tax ? p.taxable : p.amount)}</td></tr></tbody>
<tfoot>${
    tax
      ? `<tr><td colspan="2" class="num">Taxable value</td><td class="num">${invoiceRupee(p.taxable)}</td></tr><tr><td colspan="2" class="num">CGST at ${rate / 2}%</td><td class="num">${invoiceRupee(half)}</td></tr><tr><td colspan="2" class="num">SGST at ${rate / 2}%</td><td class="num">${invoiceRupee(gst - half)}</td></tr>`
      : ''
  }<tr class="total"><td${tax ? ' colspan="2"' : ''} class="num">Total received</td><td class="num">${invoiceRupee(p.amount)}</td></tr></tfoot></table>
<p class="words"><span class="muted">Amount in words:</span> ${esc(invoiceWords(p.amount))}</p>
<p class="paid">Received ${invoiceRupee(p.amount)} on ${Api.fmt.dateOnly(p.paid_on)}${p.mode ? ' by ' + esc(p.mode) : ''}${p.reference ? ' (reference ' + esc(p.reference) + ')' : ''}.</p>
<div class="foot"><p>${esc(firm.riskWarning || '')}</p><p>${esc(firm.sebiNote || '')}</p><p>${firm.contactEmail ? 'Questions about this ' + (tax ? 'invoice' : 'receipt') + ': ' + esc(firm.contactEmail) + '. ' : ''}This is a computer-generated ${tax ? 'invoice' : 'receipt'} and needs no signature.</p></div>
</body></html>`;
}

function invoiceOpen(p) {
  const dialog = document.createElement('dialog');
  dialog.className = 'send-summary invoice-sheet';
  dialog.setAttribute('aria-label', (invoiceIsTax() ? 'Invoice ' : 'Receipt ') + p.invoice_no);
  dialog.innerHTML = `<iframe title="${esc(p.invoice_no)}"></iframe>${
    !invoiceIsTax() && state.role === 'admin'
      ? '<p class="invoice-note">This prints as a payment receipt, not a tax invoice, because the firm’s GSTIN is not set. Add gstin, address, state, stateCode and sac under firm in config.js and it becomes a tax invoice with CGST and SGST shown.</p>'
      : ''
  }<div class="actions"><button type="button" class="btn primary" data-invoice-print>Print or save as PDF</button><button type="button" class="btn secondary" data-invoice-close autofocus>Close</button></div>`;
  document.body.append(dialog);
  const frame = dialog.querySelector('iframe');
  frame.srcdoc = invoiceDocument(p);
  dialog.addEventListener('close', () => dialog.remove());
  dialog.querySelector('[data-invoice-close]').onclick = () => dialog.close();
  dialog.querySelector('[data-invoice-print]').onclick = () => {
    frame.contentWindow.focus();
    frame.contentWindow.print();
  };
  dialog.showModal();
}

// The button in the payments list: only a paid payment with a number has anything to print.
const invoiceButton = (p) =>
  p.status === 'Paid' && p.invoice_no && p.paid_on
    ? `<button type="button" class="btn secondary" data-invoice="${esc(p.id)}">${invoiceIsTax() ? 'Invoice' : 'Receipt'}</button>`
    : '';

document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-invoice]');
  if (!button) return;
  const p = (state.ws?.payments || []).find((x) => x.id === button.dataset.invoice);
  if (p) invoiceOpen(p);
});
