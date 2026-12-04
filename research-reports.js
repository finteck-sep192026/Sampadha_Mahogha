// Research reports: create (legs, attachments, analysis), preview PDF, Aadhaar eSign (NSDL),
// deliver to subscribed clients, and manage positions. Data lives in Supabase (schema v2) via Api.
const researchReports = [];
async function createResearchPdfBlob(report) {
  await researchLoadAttachmentData(report);
  const attachmentMedia = await Promise.all(
    (report.attachments || []).map(
      (file) =>
        new Promise((resolve) => {
          if (!file.type.startsWith('image/')) return resolve({ file, image: null });
          const preview = new Image();
          preview.onload = () => resolve({ file, image: preview });
          preview.onerror = () => resolve({ file, image: null });
          preview.src = file.data;
        }),
    ),
  );
  const images = [];
  // A4 landscape at 150 dpi, one canvas per page, turned into JPEG pages below. Layout: a navy
  // band with the logo, the title block and a strip of report facts, then each strategy (one
  // AdviceName) with its legs, the attachments and the research analysis, and on the last page a
  // framed box where the Aadhaar eSign stamp lands (the esign function places it 560 pt from the
  // left and 40 pt from the bottom of the last page). Every page has a footer with "Page n of N".
  const logo = await new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = 'assets/sampadha-logo.png';
  });
  try {
    await Promise.all(
      ['500 38px Newsreader', '500 24px Newsreader', '400 17px "Mona Sans"', '600 17px "Mona Sans"'].map(
        (font) => document.fonts.load(font),
      ),
    );
  } catch {
    // Georgia / Arial stand in if the brand fonts cannot load.
  }
  const SERIF = 'Newsreader, Georgia, serif',
    SANS = '"Mona Sans", Arial, sans-serif',
    W = 1754,
    H = 1240,
    left = 72,
    right = W - 72,
    width = right - left,
    bottom = 1150,
    ink = '#13233a',
    muted = '#5b6b80',
    navy = '#0b1f3a',
    gold = '#b8862b',
    hairline = '#d9e1ea',
    tint = '#f4f7fb';
  const pages = [];
  let ctx,
    y = 0;
  const font = (size, weight = 400, family = SANS) => `${weight} ${size}px ${family}`;
  const text = (value, x, top, style, color = ink, align = 'left') => {
    ctx.font = style;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(String(value), x, top);
    ctx.textAlign = 'left';
  };
  const rule = (x, top, length, color = hairline, thickness = 1) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, top, length, thickness);
  };
  const wrap = (value, max, style) => {
    ctx.font = style;
    const words = [];
    for (const word of String(value ?? '-').replaceAll('—', '-').split(/\s+/)) {
      if (ctx.measureText(word).width <= max) {
        words.push(word);
        continue;
      }
      let chunk = '';
      for (const char of word) {
        const next = chunk + char;
        if (ctx.measureText(next).width > max && chunk) {
          words.push(chunk);
          chunk = char;
        } else chunk = next;
      }
      if (chunk) words.push(chunk);
    }
    const lines = [];
    let current = '';
    for (const word of words) {
      const next = current ? current + ' ' + word : word;
      if (ctx.measureText(next).width > max && current) {
        lines.push(current);
        current = word;
      } else current = next;
    }
    if (current) lines.push(current);
    return lines.length ? lines : ['-'];
  };
  const begin = (continued) => {
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    ctx = canvas.getContext('2d');
    pages.push(canvas);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = navy;
    ctx.fillRect(0, 0, W, 96);
    rule(0, 96, W, gold, 4);
    let brandX = left;
    if (logo) {
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.roundRect(left, 20, 56, 56, 12);
      ctx.fill();
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(left + 3, 23, 50, 50, 10);
      ctx.clip();
      ctx.drawImage(logo, left + 3, 23, 50, 50);
      ctx.restore();
      brandX = left + 74;
    }
    text('Sampadha Research', brandX, 58, font(31, 500, SERIF), '#fff');
    text('Multi Segment research report', right, 44, font(16, 500), '#b9c6d8', 'right');
    text(report.ref, right, 70, font(19, 600), '#fff', 'right');
    y = 146;
    if (continued) {
      text(report.title + ' (continued)', left, y, font(20, 500, SERIF), muted);
      y += 36;
    }
  };
  const ensure = (height) => {
    if (y + height <= bottom) return false;
    begin(true);
    return true;
  };
  // A heading never ends a page: it moves on with room for what follows it.
  const heading = (label) => {
    ensure(150);
    y += 14;
    text(label, left, y, font(26, 500, SERIF), navy);
    rule(left, y + 14, 56, gold, 3);
    y += 40;
  };
  const money = (value) =>
    value === '' || value == null || !Number.isFinite(Number(value))
      ? '—'
      : '₹' +
        Number(value).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const day = (value) => {
    const date = new Date(String(value) + 'T00:00:00Z');
    return Number.isNaN(date.getTime())
      ? String(value || '—')
      : date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
  };

  // ── title block and facts ──
  begin(false);
  ctx.letterSpacing = '2px';
  text('MULTI SEGMENT RECOMMENDATIONS', left, y, font(15, 600), gold);
  ctx.letterSpacing = '0px';
  y += 46;
  for (const line of wrap(report.title, width, font(40, 500, SERIF))) {
    text(line, left, y, font(40, 500, SERIF));
    y += 48;
  }
  const groups = new Map();
  for (const row of report.rows) {
    const key = row.adviceName || row.strategyName || 'Recommendation';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const legs = report.rows.length;
  text(
    `${report.ref}   ·   Created ${report.created}   ·   ${legs} ${legs === 1 ? 'leg' : 'legs'} in ${groups.size} ${groups.size === 1 ? 'strategy' : 'strategies'}`,
    left,
    y,
    font(18),
    muted,
  );
  y += 34;

  // ── recommendations: one block per strategy (AdviceName) ──
  const columns = [
    ['Leg', 70, (r) => String(r.legId || '—')],
    ['Buy/Sell', 100, (r) => r.buyOrSell || r.side || '—'],
    ['Instrument', 120, (r) => r.instrument || '—'],
    ['Contract', 160, (r) => r.contractName || r.symbol || '—'],
    ['Expiry', 160, (r) => day(r.contractExpiryDate || r.expiry)],
    ['Strike', 120, (r) => (r.optionStrikePrice === '' || r.optionStrikePrice == null ? '—' : Number(r.optionStrikePrice).toLocaleString('en-IN')), 'right'],
    ['CE/PE', 80, (r) => r.ceOrPe || '—'],
    ['Entry', 190, (r) => (r.entryPriceEnd !== '' && r.entryPriceEnd != null && Number(r.entryPriceEnd) !== Number(r.entryPriceStart) ? money(r.entryPriceStart) + ' – ' + money(r.entryPriceEnd) : money(r.entryPriceStart)), 'right'],
    ['Target', 110, (r) => money(r.targetPrice), 'right'],
    ['Stop loss', 110, (r) => money(r.stopLoss), 'right'],
    ['Lots', 80, (r) => String(r.lot ?? r.lots ?? '—'), 'right'],
    ['Lot size', 100, (r) => String(r.lotSize ?? '—'), 'right'],
    ['Qty', 100, (r) => String(r.quantity ?? '—'), 'right'],
    ['Exit', 110, (r) => money(r.exitPrice), 'right'],
  ];
  const cell = (x, columnWidth, align) => (align === 'right' ? x + columnWidth - 14 : x + 14);
  const legHeader = () => {
    ctx.fillStyle = tint;
    ctx.fillRect(left, y, width, 40);
    rule(left, y + 40, width);
    let x = left;
    for (const [label, columnWidth, , align] of columns) {
      text(label, cell(x, columnWidth, align), y + 26, font(15, 600), muted, align === 'right' ? 'right' : 'left');
      x += columnWidth;
    }
    y += 40;
  };
  const strategyHeader = (name, rows, continued) => {
    const first = rows[0];
    ensure(50 + 40 + 46);
    ctx.fillStyle = navy;
    ctx.beginPath();
    ctx.roundRect(left, y, width, 50, [12, 12, 0, 0]);
    ctx.fill();
    text(name + (continued ? ' (continued)' : ''), left + 20, y + 33, font(20, 600), '#fff');
    text(
      [first.strategyName, first.productName, first.exchangeName, 'Intraday ' + (first.ifIntraday || '—'), first.priceType]
        .filter(Boolean)
        .join('  ·  '),
      right - 20,
      y + 33,
      font(16, 500),
      '#c9d4e3',
      'right',
    );
    y += 50;
    legHeader();
  };
  heading('Recommendations');
  for (const [name, rows] of groups) {
    strategyHeader(name, rows, false);
    rows.forEach((row, index) => {
      if (y + 46 > bottom) {
        begin(true);
        strategyHeader(name, rows, true);
      }
      if (index % 2) {
        ctx.fillStyle = '#fafbfd';
        ctx.fillRect(left, y, width, 46);
      }
      let x = left;
      for (const [label, columnWidth, value, align] of columns) {
        const shown = wrap(value(row), columnWidth - 20, font(17))[0];
        const side = label === 'Buy/Sell' ? shown : '';
        text(
          shown,
          cell(x, columnWidth, align),
          y + 30,
          font(17, side ? 600 : label === 'Qty' ? 600 : 400),
          side === 'BUY' ? '#137a55' : side === 'SELL' ? '#9a6a12' : ink,
          align === 'right' ? 'right' : 'left',
        );
        x += columnWidth;
      }
      rule(left, y + 46, width);
      y += 46;
    });
    y += 20;
  }

  // ── attachments ──
  if (attachmentMedia.length) {
    const gap = 24,
      cardHeight = 300;
    heading('Attachments');
    ensure(cardHeight + 20);
    const count = attachmentMedia.length,
      cellWidth = Math.min(520, (width - gap * (count - 1)) / count),
      top = y;
    attachmentMedia.forEach(({ file, image }, index) => {
      const x = left + index * (cellWidth + gap),
        slot = Number.isInteger(file.slot) ? file.slot + 1 : index + 1;
      ctx.strokeStyle = hairline;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(x, top, cellWidth, cardHeight, 12);
      ctx.stroke();
      const frameTop = top + 14,
        frameHeight = cardHeight - 76;
      ctx.fillStyle = tint;
      ctx.fillRect(x + 14, frameTop, cellWidth - 28, frameHeight);
      if (image) {
        const scale = Math.min(1, (cellWidth - 44) / image.naturalWidth, (frameHeight - 16) / image.naturalHeight),
          w = Math.max(1, Math.round(image.naturalWidth * scale)),
          h = Math.max(1, Math.round(image.naturalHeight * scale));
        ctx.drawImage(image, x + (cellWidth - w) / 2, frameTop + (frameHeight - h) / 2, w, h);
      } else {
        text('PDF attached', x + cellWidth / 2, frameTop + frameHeight / 2 + 8, font(22, 600), muted, 'center');
      }
      text('Attachment ' + slot, x + 16, top + cardHeight - 34, font(16, 600));
      text(wrap(file.name, cellWidth - 32, font(15))[0], x + 16, top + cardHeight - 12, font(15), muted);
    });
    y = top + cardHeight + 10;
  }

  // ── research analysis ──
  heading('Research analysis');
  const labelWidth = 240;
  RESEARCH_SECTIONS.forEach((name) => {
    const lines = wrap(report.sections[name], width - labelWidth - 20, font(17));
    let index = 0;
    while (index < lines.length) {
      if (y + 60 > bottom) begin(true);
      const room = Math.max(1, Math.floor((bottom - y - 24) / 26)),
        chunk = lines.slice(index, index + room);
      text(index ? name + ' (cont.)' : name, left, y + 26, font(20, 500, SERIF), navy);
      chunk.forEach((line, i) => text(line, left + labelWidth, y + 26 + i * 26, font(17)));
      y += 26 + chunk.length * 26 + 2;
      index += chunk.length;
      rule(left, y, width);
      y += 10;
    }
  });

  // ── closing note and the signature box on the last page ──
  // The firm's registration and the standard warnings come from config.js (SAMPADHA_CONFIG.firm).
  const firm = window.SAMPADHA_CONFIG.firm || {};
  const note = [
    `This report is research communication from Sampadha Research${firm.registration ? ' (' + firm.registration + ')' : ''} for its subscribed clients. It is not an order, an offer or a guarantee of returns; prices are indicative. Read it with your risk profile.`,
    firm.riskWarning,
    firm.sebiNote,
  ]
    .filter(Boolean)
    .join(' ');
  const noteLines = wrap(note, 980, font(15));
  // The note sits beside the signature box at the foot of the last page. When the content
  // leaves no room there, the signature gets a page of its own with the note at the top.
  if (y > 1026) {
    begin(true);
    heading('Disclosure and signature');
    wrap(note, width, font(17)).forEach((line, i) => text(line, left, y + i * 26, font(17)));
  } else noteLines.forEach((line, i) => text(line, left, 1066 + i * 22, font(15), muted));
  ctx.strokeStyle = hairline;
  ctx.lineWidth = 1.5;
  ctx.setLineDash([8, 6]);
  ctx.beginPath();
  ctx.roundRect(1130, 1036, right - 1130, 136, 12);
  ctx.stroke();
  ctx.setLineDash([]);
  text('Research Analyst signature (Aadhaar eSign)', 1150, 1062, font(15, 600), muted);

  // ── footer on every page, then each page becomes a JPEG ──
  pages.forEach((canvas, index) => {
    ctx = canvas.getContext('2d');
    rule(left, 1186, width);
    text(
      'Sampadha Research  ·  SEBI Research Analyst INH000031107  ·  Research communication for subscribed clients',
      left,
      1214,
      font(15),
      muted,
    );
    text(`${report.ref}  ·  Page ${index + 1} of ${pages.length}`, right, 1214, font(15, 500), muted, 'right');
    images.push(
      Uint8Array.from(atob(canvas.toDataURL('image/jpeg', 0.92).split(',')[1]), (c) => c.charCodeAt(0)),
    );
  });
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
      images.length +
      ' /Kids [' +
      images.map((_, i) => 3 + i * 3 + ' 0 R').join(' ') +
      '] >>',
  );
  images.forEach((bytes, i) => {
    const id = 3 + i * 3;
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
        bytes.length +
        ' >>\nstream\n',
    );
    push(bytes);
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
// The name a downloaded report PDF gets: report number, product, frequency and month, e.g.
// "CASH-27238 Large Cap Monthly Dec 2026 signed.pdf" or "RPT-27231 Multi Nov 2026 signed.pdf".
// The name is not part of the signature, so it can be anything readable.
function reportFileName(report) {
  const month = report.createdAt
    ? new Date(report.createdAt).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        month: 'short',
        year: 'numeric',
      })
    : '';
  const product =
    report.segment === 'Cash'
      ? [
          typeof cashProductName === 'function'
            ? cashProductName(report.cashProduct || report.product)
            : report.cashProduct || report.product,
          report.frequency,
        ]
      : ['Multi'];
  return (
    [report.ref, ...product, month, report.esignStatus === 'Signed' ? 'signed' : 'preview']
      .filter(Boolean)
      .join(' ')
      .replace(/[\\/:*?"<>|]+/g, '-')
      .replace(/\s+/g, ' ')
      .trim() + '.pdf'
  );
}
async function downloadResearchPdf(report) {
  const blob = await researchPdfBlob(report),
    url = URL.createObjectURL(blob),
    link = document.createElement('a');
  link.href = url;
  link.download = reportFileName(report);
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const reportEscape = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const reportTime = () => new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) + ' IST';
const reportAllowed = () => ['ra', 'admin'].includes(state.role);
// Multi products (tiers), lowest to highest. Older reports may still show Nano … Giga.
const MULTI_TYPES = ['Bronze', 'Silver', 'Palladium', 'Platinum', 'Gold', 'Rhodium'];
const RESEARCH_SECTIONS = ['Technical', 'Derivatives', 'Quantitative', 'Risks'];
// CARE PaRRVA instrument codes per exchange; options carry CE/PE and a strike, futures do not.
const RESEARCH_INSTRUMENTS = {
  NSE: ['FUTSTK', 'FUTIDX', 'OPTSTK', 'OPTIDX'],
  BSE: ['STF', 'IDF', 'STO', 'IDO'],
};
const RESEARCH_OPTION_INSTRUMENTS = ['OPTSTK', 'OPTIDX', 'STO', 'IDO'];
const RESEARCH_IMPORT_COLUMNS = [
  ['productName', 'ProductName'],
  ['adviceName', 'AdviceName'],
  ['exchangeName', 'ExchangeName'],
  ['strategyName', 'StrategyName'],
  ['ifIntraday', 'IfIntraday'],
  ['priceType', 'PriceType'],
  ['buyOrSell', 'BuyOrSell'],
  ['instrument', 'Instrument'],
  ['ceOrPe', 'CEorPE'],
  ['contractName', 'ContractName'],
  ['contractExpiryDate', 'ContractExpiryDate'],
  ['entryPriceStart', 'EntryPriceStart'],
  ['entryPriceEnd', 'EntryPriceEnd'],
  ['lot', 'Lot'],
  ['targetPrice', 'TargetPrice'],
  ['stopLoss', 'StopLoss'],
  ['exitPrice', 'ExitPrice'],
  ['optionStrikePrice', 'OptionStrikePrice'],
  ['legId', 'LegId'],
];
// What people read in the tables: the same words as the report PDF, not the API field names.
const RESEARCH_PLAIN_LABELS = {
  ProductName: 'Product name',
  AdviceName: 'Advice name',
  ExchangeName: 'Exchange',
  StrategyName: 'Strategy',
  IfIntraday: 'Intraday',
  PriceType: 'Price type',
  BuyOrSell: 'Buy/Sell',
  CEorPE: 'CE/PE',
  ContractName: 'Contract',
  ContractExpiryDate: 'Expiry date',
  EntryPriceStart: 'Entry start',
  EntryPriceEnd: 'Entry end',
  TargetPrice: 'Target',
  StopLoss: 'Stop loss',
  ExitPrice: 'Exit price',
  OptionStrikePrice: 'Strike',
  LegId: 'Leg ID',
};
const researchLabel = (label) => RESEARCH_PLAIN_LABELS[label] || label;
const RESEARCH_COLUMNS = [
  ...RESEARCH_IMPORT_COLUMNS,
  ['published', 'Published date'],
  ['delivered', 'Delivered date'],
  ['signed', 'Sign stamp'],
  ['status', 'Status'],
  ['closedAt', 'Closed date'],
];
let researchClients = [],
  researchOrderFilter = 'Open',
  researchPositionFilters = { clients: [], products: [], symbols: [], parrva: [], signature: [], sent: [] },
  researchDraftAttachments = [null, null, null],
  researchAttachmentTab = 0,
  researchPdfPreviewUrl = '',
  researchCsvRows = [],
  researchCsvFileName = '';
const researchAttachmentUrls = new Map(); // storage path -> object URL
// Called by role-app.js whenever the workspace is (re)loaded from the database.
function researchApplyWorkspace(ws) {
  researchReports.splice(0, researchReports.length, ...(ws ? ws.reports : []));
  researchClients = ws ? ws.researchClients : [];
  if (!ws) {
    researchAttachmentUrls.forEach((url) => URL.revokeObjectURL(url));
    researchAttachmentUrls.clear();
  }
}
if (typeof state !== 'undefined' && state.ws) researchApplyWorkspace(state.ws);
const researchStyle = document.createElement('link');
researchStyle.rel = 'stylesheet';
researchStyle.href = 'research-workflow.css';
document.head.appendChild(researchStyle);
const researchAttachmentStyle = document.createElement('link');
researchAttachmentStyle.rel = 'stylesheet';
researchAttachmentStyle.href = 'research-attachments.css';
document.head.appendChild(researchAttachmentStyle);
const researchPositionStyle = document.createElement('link');
researchPositionStyle.rel = 'stylesheet';
researchPositionStyle.href = 'research-positions.css';
document.head.appendChild(researchPositionStyle);
const researchPdfStyle = document.createElement('link');
researchPdfStyle.rel = 'stylesheet';
researchPdfStyle.href = 'research-pdf.css';
document.head.appendChild(researchPdfStyle);

function researchValue(row, key) {
  if (
    [
      'entryPriceStart',
      'entryPriceEnd',
      'targetPrice',
      'stopLoss',
      'exitPrice',
      'optionStrikePrice',
      'price',
      't1',
      't2',
      't3',
    ].includes(key)
  ) {
    if (row[key] === '' || row[key] === null || row[key] === undefined) return '—';
    return (
      '₹' +
      Number(row[key]).toLocaleString('en-IN', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })
    );
  }
  if (key === 'published') return String(row.published || '').replace('T', ' ') + ' IST';
  if (key === 'status' && (row.statusHistory || []).length)
    return (
      row.status +
      ' | ' +
      row.statusHistory
        .map((event, index) => index + 1 + '. ' + event.status + ' @ ' + event.at)
        .join(' | ')
    );
  return row[key] === 0 ? 0 : row[key] || '—';
}
function researchDefaultPublished() {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date())
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, part.value]),
  );
  return parts.year + '-' + parts.month + '-' + parts.day + 'T' + parts.hour + ':' + parts.minute;
}
function researchCsvLine(line) {
  const cells = [];
  let current = '',
    quoted = false;
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    if (char === '"') {
      if (quoted && line[index + 1] === '"') {
        current += '"';
        index++;
      } else quoted = !quoted;
    } else if (char === ',' && !quoted) {
      cells.push(current.trim());
      current = '';
    } else current += char;
  }
  cells.push(current.trim());
  return cells;
}
function researchCsvRowsFromText(text) {
  const lines = String(text)
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => line.trim());
  if (lines.length < 2)
    throw new Error('CSV must include the 19-column header row and at least one recommendation.');
  if (lines.length > 51) throw new Error('CSV can contain a maximum of 50 recommendation rows.');
  const normalize = (value) =>
      String(value)
        .toLowerCase()
        .replace(/[^a-z0-9]/g, ''),
    headers = researchCsvLine(lines[0]).map(normalize),
    indexes = {};
  for (const [key, label] of RESEARCH_IMPORT_COLUMNS)
    indexes[key] = headers.indexOf(normalize(label));
  const missing = RESEARCH_IMPORT_COLUMNS.filter(([key]) => indexes[key] < 0).map(
    ([, label]) => label,
  );
  if (missing.length) throw new Error('Missing CSV columns: ' + missing.join(', ') + '.');
  const rows = lines.slice(1).map((line, rowIndex) => {
    const values = researchCsvLine(line),
      get = (key) => String(values[indexes[key]] ?? '').trim(),
      fail = (message) => {
        throw new Error('Leg ' + (rowIndex + 1) + ': ' + message);
      },
      productName = get('productName'),
      adviceName = get('adviceName'),
      exchangeName = get('exchangeName').toUpperCase(),
      strategyName = get('strategyName'),
      intradayText = get('ifIntraday').toUpperCase(),
      ifIntraday = ['YES', 'Y', 'TRUE'].includes(intradayText)
        ? 'YES'
        : ['NO', 'N', 'FALSE'].includes(intradayText)
          ? 'NO'
          : '',
      priceType = get('priceType').toUpperCase(),
      buyOrSell = get('buyOrSell').toUpperCase(),
      instrument = get('instrument').toUpperCase(),
      ceText = get('ceOrPe').toUpperCase(),
      contractName = get('contractName').toUpperCase(),
      contractExpiryDate = get('contractExpiryDate'),
      // Prices may be blank (''): all of them when Intraday is NO, the stop-loss when it is YES.
      optional = (key) => (get(key) === '' ? '' : Number(get(key))),
      entryPriceStart = optional('entryPriceStart'),
      entryPriceEnd = optional('entryPriceEnd'),
      lot = Number(get('lot')),
      // Target and stop-loss are never required; 0 means none, like a blank.
      none = (key) => (Number(get(key)) === 0 ? '' : optional(key)),
      targetPrice = none('targetPrice'),
      stopLoss = none('stopLoss'),
      exitText = get('exitPrice'),
      exitPrice = exitText ? Number(exitText) : '',
      strikeText = get('optionStrikePrice'),
      legId = get('legId'),
      isOption = RESEARCH_OPTION_INSTRUMENTS.includes(instrument);
    // CARE PaRRVA Strategy API rules (RA API document 0.0.3, section 6).
    if (
      [productName, adviceName, strategyName, priceType, buyOrSell, contractName, legId].some(
        (value) => !value,
      )
    )
      fail(
        'ProductName, AdviceName, StrategyName, PriceType, BuyOrSell, ContractName and LegId are required.',
      );
    if (!['NSE', 'BSE'].includes(exchangeName)) fail('ExchangeName must be NSE or BSE.');
    if (!ifIntraday) fail('IfIntraday must be YES or NO.');
    if (!['PR', 'CMP', 'FP'].includes(priceType)) fail('PriceType must be PR, CMP or FP.');
    if (!['BUY', 'SELL'].includes(buyOrSell)) fail('BuyOrSell must be BUY or SELL.');
    if (!RESEARCH_INSTRUMENTS[exchangeName]?.includes(instrument))
      fail(
        'Instrument must be ' +
          (RESEARCH_INSTRUMENTS[exchangeName] || RESEARCH_INSTRUMENTS.NSE).join(', ') +
          ' for ' +
          (exchangeName || 'NSE') +
          '.',
      );
    let ceOrPe = null,
      optionStrikePrice = null;
    if (isOption) {
      if (!['CE', 'PE'].includes(ceText)) fail('CEorPE must be CE or PE for options.');
      ceOrPe = ceText;
      optionStrikePrice = Number(strikeText);
      if (!strikeText || !Number.isFinite(optionStrikePrice) || optionStrikePrice <= 0)
        fail('OptionStrikePrice must be a positive number for options.');
    } else if (!['', 'NULL'].includes(ceText) || !['', 'NULL'].includes(strikeText.toUpperCase()))
      fail('Leave CEorPE and OptionStrikePrice empty for futures.');
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(contractExpiryDate) ||
      !Number.isFinite(Date.parse(contractExpiryDate))
    )
      fail('ContractExpiryDate must be a date in YYYY-MM-DD format.');
    if (contractExpiryDate < researchDefaultPublished().slice(0, 10))
      fail('ContractExpiryDate is in the past.');
    if (!Number.isSafeInteger(lot) || lot < 1) fail('Lot must be a positive whole number.');
    const given = (value) => value !== '',
      positive = (value) => !given(value) || (Number.isFinite(value) && value > 0);
    if (!positive(entryPriceStart) || !positive(entryPriceEnd) || given(entryPriceStart) !== given(entryPriceEnd))
      fail('EntryPriceStart and EntryPriceEnd must both be positive numbers, or both blank.');
    if (!positive(targetPrice) || !positive(stopLoss))
      fail('TargetPrice and StopLoss must be blank or positive numbers.');
    // Intraday legs need an entry price; target and stop-loss stay optional (user's rule).
    if (ifIntraday === 'YES' && !given(entryPriceStart)) fail('an intraday leg needs an entry price.');
    if (given(entryPriceStart)) {
      if (buyOrSell === 'BUY' && entryPriceStart > entryPriceEnd)
        fail('for BUY, EntryPriceStart is the lower price (start must not exceed end).');
      if (buyOrSell === 'SELL' && entryPriceStart < entryPriceEnd)
        fail('for SELL, EntryPriceStart is the higher price (start must not be below end).');
      // A swapped target or stop-loss would be signed and filed as typed: a BUY profits above its
      // entry range, a SELL below it. Only the prices that were given are checked.
      const entryLow = Math.min(entryPriceStart, entryPriceEnd),
        entryHigh = Math.max(entryPriceStart, entryPriceEnd),
        entry = entryLow === entryHigh ? entryLow : entryLow + '-' + entryHigh;
      if (buyOrSell === 'BUY' && given(targetPrice) && !(targetPrice > entryHigh))
        fail('for BUY the target must be above the entry price (entry ' + entry + ', target ' + targetPrice + ').');
      if (buyOrSell === 'BUY' && given(stopLoss) && !(stopLoss < entryLow))
        fail('for BUY the stop-loss must be below the entry price (entry ' + entry + ', stop-loss ' + stopLoss + ').');
      if (buyOrSell === 'SELL' && given(targetPrice) && !(targetPrice < entryLow))
        fail('for SELL the target must be below the entry price (entry ' + entry + ', target ' + targetPrice + ').');
      if (buyOrSell === 'SELL' && given(stopLoss) && !(stopLoss > entryHigh))
        fail('for SELL the stop-loss must be above the entry price (entry ' + entry + ', stop-loss ' + stopLoss + ').');
    }
    if (exitPrice !== '' && (!Number.isFinite(exitPrice) || exitPrice <= 0))
      fail('ExitPrice must be blank or a positive number.');
    if (!/^\d{1,9}$/.test(legId) || Number(legId) < 1)
      fail('LegId must be a positive whole number.');
    const published = researchDefaultPublished();
    return {
      productName,
      adviceName,
      exchangeName,
      strategyName,
      ifIntraday,
      priceType,
      buyOrSell,
      instrument,
      ceOrPe,
      contractName,
      contractExpiryDate,
      entryPriceStart,
      entryPriceEnd,
      lot,
      targetPrice,
      stopLoss,
      exitPrice,
      optionStrikePrice,
      legId,
      product: productName,
      symbol: contractName,
      expiry: contractExpiryDate,
      strike: optionStrikePrice,
      option: ceOrPe,
      side: buyOrSell,
      lots: lot,
      lotSize: 1,
      quantity: lot,
      price: entryPriceStart,
      t1: targetPrice,
      t2: '',
      t3: '',
      published,
    };
  });
  // Rows sharing an AdviceName are one PaRRVA strategy: same strategy fields, unique LegIds.
  const strategies = new Map();
  rows.forEach((row, index) => {
    const first = strategies.get(row.adviceName);
    if (!first) return strategies.set(row.adviceName, { row, legs: new Set([row.legId]) });
    const line = 'Leg ' + (index + 1) + ': ';
    if (
      ['productName', 'exchangeName', 'strategyName', 'ifIntraday'].some(
        (key) => first.row[key] !== row[key],
      )
    )
      throw new Error(
        line +
          'rows with AdviceName ' +
          row.adviceName +
          ' must have the same ProductName, ExchangeName, StrategyName and IfIntraday.',
      );
    if (first.legs.has(row.legId))
      throw new Error(
        line +
          'LegId ' +
          row.legId +
          ' is used more than once in AdviceName ' +
          row.adviceName +
          '.',
      );
    first.legs.add(row.legId);
  });
  return rows;
}
// The 19 PaRRVA columns plus the lot size taken from the weekly master and the quantity, so the
// analyst can check them before signing.
const RESEARCH_LEG_COLUMNS = RESEARCH_IMPORT_COLUMNS.flatMap((column) =>
  column[0] === 'lot' ? [column, ['lotSize', 'Lot size'], ['quantity', 'Quantity']] : [column],
);
function researchCsvTable(rows) {
  return (
    '<div class="table-wrap"><table class="table research-csv-table"><thead><tr><th>Row</th>' +
    RESEARCH_LEG_COLUMNS.map(([, label]) => '<th>' + researchLabel(label) + '</th>').join('') +
    '</tr></thead><tbody>' +
    rows
      .map(
        (row, index) =>
          '<tr><td>' +
          (index + 1) +
          '</td>' +
          RESEARCH_LEG_COLUMNS.map(
            ([key]) => '<td>' + reportEscape(researchValue(row, key)) + '</td>',
          ).join('') +
          '</tr>',
      )
      .join('') +
    '</tbody></table></div>'
  );
}
function researchRenderCsvPreview() {
  const target = $('#researchCsvPreview'),
    message = $('#researchCsvMessage'),
    button = $('#researchCreateButton');
  if (!target) return;
  if (button) button.disabled = !researchCsvRows.length;
  if (message)
    message.textContent = researchCsvRows.length
      ? researchCsvRows.length + ' recommendation row(s) imported from ' + researchCsvFileName + '.'
      : '';
  target.innerHTML = researchCsvRows.length
    ? '<div class="research-csv-summary"><div><strong>' +
      reportEscape(researchCsvFileName) +
      '</strong><small>' +
      researchCsvRows.length +
      ' advice leg(s) ready for PDF</small></div><button type="button" class="btn secondary" id="researchClearCsv">Clear legs</button></div>' +
      researchCsvTable(researchCsvRows)
    : '<div class="research-csv-empty"><strong>No advice legs yet</strong><span>Type one leg per line in the basket above, then press Generate legs.</span></div>';
}
function researchOrdinal(day) {
  const remainder = day % 100;
  if (remainder >= 11 && remainder <= 13) return day + 'th';
  return day + ({ 1: 'st', 2: 'nd', 3: 'rd' }[day % 10] || 'th');
}
function researchCodeDate(value) {
  const parts = String(value || '')
    .split('-')
    .map(Number);
  if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part)))
    return String(value || '');
  const [year, month, day] = parts,
    months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return researchOrdinal(day) + ' ' + (months[month - 1] || '') + ' ' + year;
}
function researchUnifiedCode(row) {
  return [row.symbol, researchCodeDate(row.expiry), row.strike, row.option, row.side].join(' - ');
}
function researchOwner(r) {
  return reportAllowed() && (state.role === 'admin' || r.authorId === state.user.uid);
}
function researchCanView(r) {
  return researchOwner(r) || (state.role === 'client' && r.recipients.includes(state.user.uid));
}
const researchClientRows = () =>
  researchClients.map((c) => ({
    uid: c.id,
    id: c.login_id,
    person: c.full_name,
    email: c.email,
    tier: c.multi_tier,
  }));
function researchEligible(types) {
  return researchClientRows().filter((c) => types.includes(c.tier));
}
function researchRecipients(text, checked) {
  const tokens = String(text || '')
      .split(/[\s,;]+/)
      .filter(Boolean),
    ids = new Set(checked),
    invalid = [];
  for (const token of tokens) {
    const client = researchClientRows().find(
      (x) =>
        x.id.toLowerCase() === token.toLowerCase() || x.email.toLowerCase() === token.toLowerCase(),
    );
    if (client) ids.add(client.id);
    else invalid.push(token);
  }
  return { ids: [...ids], invalid };
}
function researchTable(rows) {
  return (
    '<div class="table-wrap"><table class="table research-order-table"><thead><tr>' +
    RESEARCH_COLUMNS.map(([, label]) => '<th>' + researchLabel(label) + '</th>').join('') +
    '</tr></thead><tbody>' +
    rows
      .map(
        (row) =>
          '<tr>' +
          RESEARCH_COLUMNS.map(
            ([key]) => '<td>' + reportEscape(researchValue(row, key)) + '</td>',
          ).join('') +
          '</tr>',
      )
      .join('') +
    '</tbody></table></div>'
  );
}
function researchAttachmentCards(files, removable = false) {
  return files
    .map(
      (file, index) =>
        '<article class="research-attachment-card"><span class="research-attachment-slot">Upload ' +
        (Number.isInteger(file.slot) ? file.slot + 1 : index + 1) +
        '</span>' +
        (file.type.startsWith('image/')
          ? '<img src="' + file.data + '" alt="' + reportEscape(file.name) + ' preview">'
          : '<span class="research-file-icon" aria-hidden="true">PDF</span>') +
        '<div><strong>' +
        reportEscape(file.name) +
        '</strong><small>' +
        reportEscape(file.type) +
        ' · ' +
        Math.max(1, Math.round(file.size / 1024)) +
        ' KB</small></div>' +
        (removable
          ? '<button type="button" class="btn secondary" data-remove-attachment="' +
            file.id +
            '">Remove</button>'
          : '<a class="btn secondary" href="' +
            file.data +
            '" download="' +
            reportEscape(file.name) +
            '">Open</a>') +
        '</article>',
    )
    .join('');
}
function researchRenderAttachments() {
  const list = $('#researchAttachmentList'),
    message = $('#researchAttachmentMessage');
  if (!list) return;
  const file = researchDraftAttachments[researchAttachmentTab],
    ready = researchDraftAttachments.filter(Boolean).length;
  document.querySelectorAll('[data-attachment-tab]').forEach((button, index) => {
    const selected = index === researchAttachmentTab;
    button.classList.toggle('is-active', selected);
    button.setAttribute('aria-selected', selected);
    button.querySelector('.research-upload-state').textContent = researchDraftAttachments[index]
      ? 'Ready'
      : 'Empty';
  });
  list.innerHTML = file
    ? researchAttachmentCards([file], true)
    : '';
  if (message) message.textContent = ready ? ready + ' of 3 attachments ready.' : '';
}
function researchReadFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve({
        id: 'FILE-' + crypto.randomUUID(),
        name: file.name || 'pasted-image.png',
        type: file.type || 'application/octet-stream',
        size: file.size,
        data: reader.result,
        file,
      });
    reader.onerror = () => reject(new Error('Could not read ' + file.name + '.'));
    reader.readAsDataURL(file);
  });
}
async function researchAddAttachments(files) {
  const message = $('#researchAttachmentMessage'),
    file = [...files].find(Boolean);
  if (!file) return;
  try {
    if (file.size > 5 * 1024 * 1024) throw new Error(file.name + ' is larger than 5 MB.');
    if (!['image/png', 'image/jpeg', 'application/pdf'].includes(file.type))
      throw new Error(file.name + ' must be a PNG or JPEG image, or a PDF.');
    const uploaded = await researchReadFile(file);
    uploaded.slot = researchAttachmentTab;
    researchDraftAttachments[researchAttachmentTab] = uploaded;
    researchRenderAttachments();
  } catch (error) {
    if (message) message.textContent = error.message;
  }
}
async function researchLoadAttachmentData(report) {
  await Promise.all(
    (report.attachments || [])
      .filter((file) => !file.data && file.path)
      .map(async (file) => {
        if (!researchAttachmentUrls.has(file.path))
          researchAttachmentUrls.set(
            file.path,
            URL.createObjectURL(await Api.downloadFile(file.path)),
          );
        file.data = researchAttachmentUrls.get(file.path);
      }),
  );
}
function researchSectionsTable(r) {
  return (
    '<div class="table-wrap"><table class="table research-analysis-table"><thead><tr><th>Research section</th><th>Details</th></tr></thead><tbody>' +
    RESEARCH_SECTIONS.map(
      (name) =>
        '<tr><th scope="row">' + name + '</th><td>' + reportEscape(r.sections[name]) + '</td></tr>',
    ).join('') +
    '</tbody></table></div>'
  );
}
function researchHistory() {
  // Clients and Report search list every report; the Multi Segment page its Multi reports. The
  // search bar (report-search.js) narrows the list by segment, month, product and frequency.
  const everything = state.role === 'client' || state.page === 'reportSearch';
  const base = researchReports.filter(
    (r) => researchCanView(r) && (everything || r.segment !== 'Cash'),
  );
  const list =
    typeof reportSearchApply === 'function' ? reportSearchApply(base, reportSearchFilters()) : base;
  return (
    '<article class="card panel research-section"><h3>' +
    (state.role === 'client'
      ? 'Reports received'
      : state.page === 'reportSearch'
        ? 'All reports'
        : 'Created reports') +
    '</h3>' +
    (typeof reportSearchBar === 'function' ? reportSearchBar(base, everything) : '') +
    '<div class="table-wrap"><table class="table"><thead><tr><th>Report</th><th>Created</th><th>Delivery</th><th>Actions</th></tr></thead><tbody>' +
    list
      .map(
        (r) =>
          '<tr><td>' +
          reportEscape(r.title) +
          '<small>' +
          (r.segment === 'Cash'
            ? 'Cash ' +
              reportEscape(
                typeof cashProductName === 'function' ? cashProductName(r.cashProduct) : r.cashProduct,
              ) +
              ' · ' +
              (r.cashKind === 'upload' ? 'uploaded PDF' : r.cashRows.length + ' stocks')
            : r.rows.length + (r.rows.length === 1 ? ' recommendation' : ' recommendations')) +
          ' · ' +
          reportEscape(r.ref) +
          '</small>' +
          (typeof reportWithdrawNote === 'function' ? reportWithdrawNote(r) : '') +
          '</td><td>' +
          reportEscape(r.created) +
          '</td><td>' +
          (r.recipients.length
            ? (state.role === 'client' ? '' : r.recipients.length + (r.recipients.length === 1 ? ' client · ' : ' clients · ')) +
              reportEscape(r.sent) +
              (r.esignStatus === 'Signed' ? '' : ' · not signed yet')
            : r.esignStatus === 'Signed'
              ? 'eSigned · not sent'
              : 'Not signed') +
          (state.role !== 'client' && r.segment !== 'Cash'
            ? '<small>CARE PaRRVA: ' +
              reportEscape(
                r.parrvaStatus === 'Submitted' ? 'submitted ' + r.parrvaSubmitted : r.parrvaStatus,
              ) +
              '</small>'
            : '') +
          '</td><td><button type="button" class="btn secondary" data-research-pdf-view="' +
          r.id +
          '">' +
          (state.role !== 'client' && r.recipients.length ? 'Clients, view and replace' : 'View PDF') +
          '</button> <button type="button" class="btn secondary" data-research-pdf="' +
          r.id +
          '">Download PDF</button>' +
          (typeof reportWithdrawButton === 'function' ? reportWithdrawButton(r) : '') +
          '</td></tr>',
      )
      .join('') +
    (!list.length
      ? '<tr><td colspan="4">' + (base.length ? 'No reports match this search.' : 'No reports yet.') + '</td></tr>'
      : '') +
    '</tbody></table></div></article>'
  );
}
function researchEntry() {
  const fields = [
    ['product', 'Product', 'text', 'Bronze / Silver / Palladium / Platinum / Gold / Rhodium'],
    ['symbol', 'Symbol', 'text', 'NIFTY / SENSEX'],
    ['expiry', 'Expiry date', 'date', 'YYYY-MM-DD'],
    ['strike', 'Strike price', 'number', 'e.g. 25000'],
    ['option', 'Option type', 'text', 'CE / PE'],
    ['side', 'Buy/Sell', 'text', 'BUY / SELL'],
    ['lots', 'No. of lots', 'number', 'e.g. 2'],
    ['lotSize', 'Lot size', 'number', 'Enter lot size'],
    ['quantity', 'Quantity', 'text', 'Auto: lots × lot size'],
    ['price', 'Initiation price', 'number', 'e.g. 150.50'],
    ['t1', 'T1', 'number', 'First target price'],
    ['t2', 'T2', 'number', 'Second target price'],
    ['t3', 'T3', 'number', 'Third target price'],
    ['published', 'Published date', 'datetime-local', 'Defaults to today (IST)'],
  ];
  return (
    '<section class="research-entry"><div class="research-entry-head"><h4>Leg <span class="research-row-number"></span></h4><button type="button" class="btn secondary" data-remove-research-row>Remove</button></div><div class="research-entry-grid">' +
    fields
      .map(
        ([key, label, type, placeholder]) =>
          '<label class="field">' +
          label +
          (['t1', 't2', 't3'].includes(key) ? ' <small>(optional)</small>' : '') +
          '<input name="' +
          key +
          '" type="' +
          type +
          '" placeholder="' +
          placeholder +
          '" ' +
          (key === 'quantity' ? 'readonly' : ['t1', 't2', 't3'].includes(key) ? '' : 'required') +
          (key === 'published' ? ' value="' + researchDefaultPublished() + '"' : '') +
          (type === 'number'
            ? ' min="' +
              (['lots', 'lotSize'].includes(key) ? '1' : '0.01') +
              '" step="' +
              (['lots', 'lotSize'].includes(key) ? '1' : '0.01') +
              '"'
            : '') +
          (['product', 'symbol', 'option', 'side'].includes(key) ? ' maxlength="30"' : '') +
          '></label>',
      )
      .join('') +
    '</div></section>'
  );
}
function researchNumberRows() {
  const rows = [...document.querySelectorAll('#researchEntries .research-entry')];
  rows.forEach((row, i) => {
    row.querySelector('.research-row-number').textContent = i + 1;
    row.querySelector('[data-remove-research-row]').disabled = rows.length === 1;
  });
}
function researchPage() {
  return (
    '<article class="card panel"><div class="research-workflow-header"><h3>Create Multi research report</h3><span class="badge">Multi</span></div><div class="research-steps"><span>1. Legs & research</span><span>2. Preview & choose recipients</span><span>3. Sign with Aadhaar & send</span><span>4. Manage positions</span></div><form id="researchCreate"><div class="form-grid"><label class="field">Report title<input name="title" required maxlength="150" placeholder="Enter report title"></label><label class="field">Product<input value="Multi" readonly></label></div><h3>Multi recommendations</h3><p class="research-notice">Enter the first leg, then use Add leg to duplicate it and modify only the required fields. T1, T2 and T3 are optional. Published date defaults to today in IST; delivery date, sign stamp, status and closed date appear after report generation.</p><div id="researchEntries">' +
    researchEntry() +
    '</div><button type="button" class="btn secondary" id="researchAddRow">+ Add leg</button><section class="research-attachments"><div class="research-attachments-heading"><div><h4>Attachments</h4><p>Three upload tabs are available. Uploaded images are shown inside the downloaded report PDF.</p></div><strong>3 slots</strong></div><div class="research-upload-tabs" role="tablist" aria-label="Attachment uploads">' +
    [1, 2, 3]
      .map(
        (number, index) =>
          '<button type="button" role="tab" data-attachment-tab="' +
          index +
          '" aria-selected="' +
          (index === 0) +
          '" class="' +
          (index === 0 ? 'is-active' : '') +
          '"><span>Upload ' +
          number +
          '</span><small class="research-upload-state">Empty</small></button>',
      )
      .join('') +
    '</div><div class="research-upload-panel" role="tabpanel"><div id="researchDropzone" class="research-dropzone" tabindex="0"><input id="researchFileInput" type="file" accept="image/png,image/jpeg,.png,.jpg,.jpeg,.pdf,application/pdf" hidden><button type="button" class="btn secondary" id="researchChooseFiles">Choose file</button><p>Drag and drop an image or PDF here, or paste an image with Ctrl+V.</p><small>One file per tab, maximum 5 MB.</small></div><p id="researchAttachmentMessage" class="research-message" role="status"></p><div id="researchAttachmentList" class="research-attachment-list"></div></div></section><div class="form-grid research-section">' +
    RESEARCH_SECTIONS.map(
      (name) =>
        '<label class="field">' +
        name +
        '<textarea class="research-textarea" name="' +
        name +
        '" required rows="5" maxlength="5000" placeholder="Enter ' +
        name.toLowerCase() +
        ' research..."></textarea></label>',
    ).join('') +
    '</div><p id="researchCreateMessage" class="research-message research-error" role="alert"></p><button class="btn primary">Create & preview</button></form></article><section id="researchPreview"></section><section id="researchHistory">' +
    researchHistory() +
    '</section>'
  );
}
function researchAttachmentsMarkup() {
  return (
    '<section class="research-attachments"><div class="research-attachments-heading"><div><h4>Attachments</h4><p>Everything after the advice basket stays the same. Add up to three images or PDFs; uploaded images appear in the generated report PDF.</p></div><strong>3 slots</strong></div><div class="research-upload-tabs" role="tablist" aria-label="Attachment uploads">' +
    [1, 2, 3]
      .map(
        (number, index) =>
          '<button type="button" role="tab" data-attachment-tab="' +
          index +
          '" aria-selected="' +
          (index === 0) +
          '" class="' +
          (index === 0 ? 'is-active' : '') +
          '"><span>Upload ' +
          number +
          '</span><small class="research-upload-state">Empty</small></button>',
      )
      .join('') +
    '</div><div class="research-upload-panel" role="tabpanel"><div id="researchDropzone" class="research-dropzone" tabindex="0"><input id="researchFileInput" type="file" accept="image/png,image/jpeg,.png,.jpg,.jpeg,.pdf,application/pdf" hidden><button type="button" class="btn secondary" id="researchChooseFiles">Choose file</button><p>Drag and drop an image or PDF here, or paste an image with Ctrl+V.</p><small>One file per tab, maximum 5 MB.</small></div><p id="researchAttachmentMessage" class="research-message" role="status"></p><div id="researchAttachmentList" class="research-attachment-list"></div></div></section>'
  );
}
researchPage = function () {
  return (
    '<article class="card panel"><div class="research-workflow-header"><div><p class="overline">Research workspace</p><h3>Create Multi Segment report</h3></div><span class="badge">Multi</span></div><div class="research-steps"><span>1. Advice basket & research</span><span>2. Preview & choose recipients</span><span>3. Sign with Aadhaar & send</span><span>4. Manage positions</span></div><form id="researchCreate"><div class="form-grid"><label class="field">Report title<input name="title" required maxlength="150" placeholder="Enter report title"></label><label class="field">Product<input value="Multi" readonly></label></div><section class="research-csv-import">' +
    (typeof multiQuickInputMarkup === 'function' ? multiQuickInputMarkup() : '') +
    '<p id="researchCsvMessage" class="research-message" role="status"></p>' +
    '<div id="researchCsvPreview"></div></section>' +
    researchAttachmentsMarkup() +
    '<div class="form-grid research-section">' +
    RESEARCH_SECTIONS.map(
      (name) =>
        '<label class="field">' +
        name +
        '<textarea class="research-textarea" name="' +
        name +
        '" required rows="5" maxlength="5000" placeholder="Enter ' +
        name.toLowerCase() +
        ' research..."></textarea></label>',
    ).join('') +
    '</div><p id="researchCreateMessage" class="research-message research-error" role="alert"></p><button id="researchCreateButton" class="btn primary" disabled>Create & preview PDF</button></form></article><section id="researchPreview"></section><section id="researchHistory">' +
    researchHistory() +
    '</section>'
  );
};
function researchReadRows(form) {
  if (!researchCsvRows.length)
    throw new Error('Type the advice basket and press Generate legs before creating the report.');
  return researchCsvRows.map((row) => ({
    id: 'POS-' + crypto.randomUUID(),
    ...row,
    delivered: '',
    signed: '',
    status: 'Generated',
    statusHistory: [],
    closedLots: 0,
    closedQty: 0,
    remainingLots: row.lots,
    remainingQty: row.quantity,
    closingPrice: 0,
    lastExit: '',
    closedAt: '',
    exits: [],
  }));
}
const researchSignKey = () => 'sampadha.v2.esignMobile.' + state.user.uid;
function researchRememberedMobile() {
  try {
    return localStorage.getItem(researchSignKey()) || '';
  } catch {
    return '';
  }
}
function researchRememberMobile(value) {
  try {
    localStorage.setItem(researchSignKey(), value);
  } catch {
    /* storage unavailable: the field just won't be prefilled next time */
  }
}
// The Multi report's three actions. They do not depend on each other and can be done in any order;
// each row shows its own status with its buttons beside it.
function researchSignPanel(r) {
  return (
    '<article class="card panel research-section research-actions">' +
    researchParrvaRow(r) +
    researchSignRow(r) +
    researchClientsRow(r) +
    '<section id="researchClientSection" class="research-client-panel" hidden></section></article>' +
    reportDeliveryCard(r)
  );
}
const researchLegCount = (r) => {
  const strategies = new Set(r.rows.map((row) => row.adviceName)).size;
  return (
    strategies + (strategies === 1 ? ' strategy, ' : ' strategies, ') +
    r.rows.length + (r.rows.length === 1 ? ' leg' : ' legs')
  );
};
const researchRow = (title, status, actions, below = '') =>
  '<div class="research-row"><div class="research-row-head"><h4>' +
  title +
  '</h4>' +
  status +
  '</div><div class="research-row-actions">' +
  actions +
  '</div>' +
  below +
  '</div>';
function researchParrvaRow(r) {
  if (r.parrvaStatus === 'Submitted')
    return researchRow(
      'CARE PaRRVA',
      '<span class="status green">Accepted</span><small>' + researchLegCount(r) + ' on ' + reportEscape(r.parrvaSubmitted) + '</small>',
      '',
    );
  // The last filing may have reached NSE. No Send button until an Admin records what CARE PaRRVA
  // shows (parrva-resolve in admin-guards.js); the server refuses a resend as well.
  if (r.parrvaUnknown)
    return researchRow(
      'CARE PaRRVA',
      '<span class="status gold">Outcome unknown</span><small>' + researchLegCount(r) + '</small>',
      '',
      '<p class="research-message research-error">' +
        reportEscape(r.parrvaMessage) +
        '</p>' +
        (typeof parrvaResolveControls === 'function' ? parrvaResolveControls(r) : ''),
    );
  const failed = r.parrvaStatus === 'Failed';
  // 'Submitting' lasts only while another click or tab is sending it; the server refuses a second
  // one, so there is no button until it finishes (or is given up after five minutes).
  if (r.parrvaStatus === 'Submitting')
    return researchRow(
      'CARE PaRRVA',
      '<span class="status gold">Sending</span><small>' + researchLegCount(r) + '</small>',
      '',
      '<p class="research-message">Being sent to CARE PaRRVA now. Open the report again in a minute to see the result.</p>',
    );
  return researchRow(
    'CARE PaRRVA',
    (failed ? '<span class="status red">Failed</span>' : '<span class="status gray">Not sent</span>') +
      '<small>' + researchLegCount(r) + '</small>',
    '<button type="button" class="btn primary" data-parrva-send="' +
      reportEscape(r.id) +
      '">' +
      (failed ? 'Try again' : 'Send to CARE PaRRVA') +
      '</button>',
    '<p id="researchParrvaMessage" class="research-message' +
      (failed ? ' research-error' : '') +
      '" role="status">' +
      (failed ? reportEscape(r.parrvaMessage) : '') +
      '</p>',
  );
}
function researchSignRow(r) {
  if (r.esignStatus === 'Signed')
    return researchRow(
      'Aadhaar eSign',
      '<span class="status green">Signed</span><small>' + reportEscape(r.signerName) + ' · ' + reportEscape(r.signed) + '</small>',
      '',
    );
  const requested = r.esignStatus === 'Requested';
  return (
    '<form id="researchSignForm" data-report="' +
    reportEscape(r.id) +
    '">' +
    researchRow(
      'Aadhaar eSign',
      (requested ? '<span class="status gold">In progress</span>' : '<span class="status gray">Not signed</span>') +
        '<label class="research-check"><input type="checkbox" name="consent">I have reviewed this report</label>',
      '<label class="field research-mobile"><input name="mobile" type="tel" inputmode="numeric" autocomplete="tel" maxlength="14" required placeholder="10-digit mobile" aria-label="Your mobile number" value="' +
        reportEscape(researchRememberedMobile()) +
        '"></label><button class="btn primary" id="researchSignButton">Sign with Aadhaar</button>' +
        (requested
          ? '<button type="button" class="btn secondary" data-esign-check="' + reportEscape(r.id) + '">Check status</button>'
          : ''),
      '<p id="researchSignStatus" class="research-message" role="status">' +
        (requested ? 'A signing request is open. Finish it on the eSign page, or start again.' : '') +
        '</p>',
    ) +
    '</form>'
  );
}
function researchClientsRow(r) {
  const count = r.recipients.length;
  return researchRow(
    'Send to clients',
    count
      ? '<span class="status green">Sent</span><small>' + count + (count === 1 ? ' client' : ' clients') + ' · ' + reportEscape(r.sent) + '</small>'
      : '<span class="status gray">Not sent</span>',
    '<button type="button" class="btn primary" data-research-clients-toggle aria-expanded="false">Choose clients</button>',
  );
}
async function researchConfirmSign(reportId) {
  const status = $('#researchSignStatus');
  if (status) status.textContent = 'Confirming the signature...';
  const result = await Api.esignVerify(reportId);
  await refreshWorkspace();
  if (result.status !== 'Signed') {
    if ($('#researchSignStatus'))
      $('#researchSignStatus').textContent =
        result.message ||
        'The signature is not confirmed yet. Finish signing, then use Check signing status.';
    return;
  }
  researchShow([reportId]);
  $('#researchHistory').innerHTML = researchHistory();
  toast('Report signed with Aadhaar eSign.', 'seal');
  // One-click Sign & Send: send what was chosen before signing, now that the signature is confirmed.
  const plan = sendPlanTake(reportId),
    r = researchReports.find((x) => x.id === reportId);
  if (!plan || !r) return;
  if ($('#researchSendMessage')) $('#researchSendMessage').textContent = 'Signed. Sending now...';
  await researchDispatch(r, plan).catch((error) => {
    researchOpenClients(researchReports.find((x) => x.id === reportId) || r);
    $('#researchSendMessage').textContent =
      error.message + ' Check the choices below and press Send to try again.';
  });
}
// One-click Sign & Send: what the analyst chose to send is kept (in this browser, for a day)
// while they sign on the eSign page, and is sent once the signature is confirmed. Read once, so
// a reload never sends twice. Shared with cash-segment.js.
const SEND_PLAN_KEY = 'sampadha-send-plan:';
const SEND_PLAN_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const sendPlanHasWork = (plan) => Boolean(plan && (plan.toParrva || plan.ids.length));
function sendPlanSave(reportId, plan) {
  try {
    if (sendPlanHasWork(plan))
      localStorage.setItem(SEND_PLAN_KEY + reportId, JSON.stringify({ ...plan, at: Date.now() }));
    else localStorage.removeItem(SEND_PLAN_KEY + reportId);
  } catch {
    /* storage unavailable: the analyst sends with the Send button after signing */
  }
}
function sendPlanTake(reportId) {
  try {
    const plan = JSON.parse(localStorage.getItem(SEND_PLAN_KEY + reportId) || 'null');
    localStorage.removeItem(SEND_PLAN_KEY + reportId);
    return sendPlanHasWork(plan) && Date.now() - plan.at < SEND_PLAN_MAX_AGE_MS ? plan : null;
  } catch {
    return null;
  }
}
// Signing happens on the gateway's hosted page; it sends the signer back to this address.
const ESIGN_RETURN_PARAM = 'esign_report';
async function researchStartSign(r, form) {
  const status = $('#researchSignStatus'),
    buttons = form.querySelectorAll('button');
  if (!form.elements.consent.checked) {
    status.textContent = 'Tick the confirmation to continue.';
    return;
  }
  buttons.forEach((b) => (b.disabled = true));
  try {
    status.textContent = 'Preparing the PDF for signing...';
    // Once sent or approved, the stored PDF is frozen: the signature must cover exactly what
    // clients hold, and what the approver read.
    if (!r.recipients.length && !r.approved)
      await Api.uploadPreviewPdf(r.id, await createResearchPdfBlob(r));
    status.textContent = 'Opening the eSign page...';
    const returnUrl = new URL(
      location.pathname,
      location.protocol === 'https:' ? location.origin : window.SAMPADHA_CONFIG.liveSiteUrl,
    );
    returnUrl.searchParams.set(ESIGN_RETURN_PARAM, r.id);
    const start = await Api.esignStart(r.id, form.elements.mobile.value, returnUrl.href);
    researchRememberMobile(form.elements.mobile.value.trim());
    location.href = start.url;
  } catch (error) {
    if ($('#researchSignStatus')) $('#researchSignStatus').textContent = error.message;
    buttons.forEach((b) => (b.disabled = false));
  }
}
// Back from the eSign page: reopen the report and confirm the signature with the server.
async function researchResumeSign() {
  const params = new URLSearchParams(location.search),
    reportId = params.get(ESIGN_RETURN_PARAM);
  if (!reportId) return;
  params.delete(ESIGN_RETURN_PARAM);
  history.replaceState(null, '', location.pathname + (params.size ? '?' + params : ''));
  const r = researchReports.find(
    (x) => x.id === reportId && researchOwner(x) && x.segment !== 'Cash',
  );
  if (!r) return;
  show('multiReports');
  researchShow([r.id]);
  $('#researchPreview').scrollIntoView({ block: 'start' });
  if (r.esignStatus !== 'Signed')
    await researchConfirmSign(r.id).catch((error) => {
      if ($('#researchSignStatus')) $('#researchSignStatus').textContent = error.message;
    });
}
function researchReleasePdfPreview() {
  if (researchPdfPreviewUrl) {
    URL.revokeObjectURL(researchPdfPreviewUrl);
    researchPdfPreviewUrl = '';
  }
}
function researchPdfPanel(r) {
  return (
    '<article class="card panel research-section research-pdf-shell"><div class="research-workflow-header"><div><p class="overline">' +
    reportEscape(r.ref || 'Report preview') +
    '</p><h3>Report PDF</h3><p>' +
    reportEscape(r.title) +
    '</p></div><div class="cash-report-actions"><button type="button" class="btn secondary" data-research-pdf="' +
    r.id +
    '">Download PDF</button>' +
    '</div></div><p id="researchPdfStatus" class="research-message" role="status">Generating PDF preview...</p><iframe id="researchPdfViewer" data-report="' +
    r.id +
    '" title="' +
    reportEscape(r.title) +
    ' PDF preview"></iframe></article>'
  );
}
// Signed reports show the PDF returned by the eSign service; unsigned drafts show the local preview.
const researchPdfBlob = (r) =>
  r.esignStatus === 'Signed'
    ? Api.downloadFile(r.signedPdfPath)
    : r.recipients.length || r.approved
      ? Api.downloadFile(r.id + '/preview.pdf')
      : createResearchPdfBlob(r);
async function researchRefreshPdfFrame(r) {
  const viewer = $('#researchPdfViewer'),
    status = $('#researchPdfStatus');
  if (!viewer || viewer.dataset.report !== r.id) return;
  if (status) status.textContent = 'Generating PDF preview...';
  const blob = await researchPdfBlob(r);
  if (!$('#researchPdfViewer') || $('#researchPdfViewer').dataset.report !== r.id) return;
  researchReleasePdfPreview();
  researchPdfPreviewUrl = URL.createObjectURL(blob);
  $('#researchPdfViewer').src = researchPdfPreviewUrl + '#toolbar=1&navpanes=0';
  if ($('#researchPdfStatus'))
    $('#researchPdfStatus').textContent =
      r.esignStatus === 'Signed'
        ? 'Aadhaar eSigned PDF.'
        : r.recipients.length
          ? 'Not signed yet. This is the PDF clients received.'
          : 'Unsigned preview. This is the PDF you will sign.';
}
function researchShow(ids) {
  const r = researchReports.find((r) => ids.includes(r.id) && researchCanView(r));
  if (!r) return;
  researchReleasePdfPreview();
  $('#researchPreview').innerHTML =
    researchPdfPanel(r) + (researchOwner(r) && !r.voided ? researchSignPanel(r) : '');
  researchRefreshPdfFrame(r).catch((error) => {
    if ($('#researchPdfStatus'))
      $('#researchPdfStatus').textContent = 'PDF preview could not be generated: ' + error.message;
  });
  if (researchOwner(r) && !r.voided) researchOpenClients(r);
}
function researchClientSection(r) {
  return (
    '<p class="research-notice">' +
    (r.esignStatus === 'Signed'
      ? 'Clients receive the signed PDF.'
      : 'Not signed yet: clients receive the unsigned PDF, and the signed copy replaces it once you sign.') +
    '</p>' +
    (typeof reportSupersedesField === 'function' ? reportSupersedesField(r) : '') +
    '<form id="researchSend" data-report="' +
    r.id +
    '"><p class="research-notice">Clients: select product types to show their subscribed clients.</p><div class="research-filter-bar"><button type="button" class="btn secondary" id="researchSelectAll">Select visible clients</button><button type="button" class="btn secondary" id="researchClearAll">Clear checkboxes</button>' +
    MULTI_TYPES.map(
      (name) =>
        '<label class="research-check research-type-check"><input type="checkbox" name="category" value="' +
        name +
        '">' +
        name +
        '</label>',
    ).join('') +
    '</div><p class="research-notice">Clients marked ⇄ broker auto-email have consented and connected Gmail: these legs also go to their broker as an order email from their own Gmail.</p>' +
    (typeof brokerGmailWarning === 'function' ? brokerGmailWarning() : '') +
    '<p id="researchClientCount" role="status">Choose a product type to show clients.</p><div id="researchClientList" class="research-client-grid"></div><label class="field">Or type matching client IDs / email addresses<textarea class="research-textarea" name="recipients" rows="2" placeholder="Enter IDs or emails for the selected product types"></textarea></label><p id="researchSendMessage" class="research-message" role="status"></p>' +
    '<button class="btn primary">Send to clients</button></form>'
  );
}
function researchFilterClients() {
  const form = $('#researchSend');
  if (!form) return;
  const types = [...form.querySelectorAll('[name=category]:checked')].map((x) => x.value),
    selected = new Set([...form.querySelectorAll('[name=client]:checked')].map((x) => x.value)),
    visible = researchEligible(types);
  $('#researchClientList').innerHTML = visible
    .map(
      (c) =>
        '<label class="research-check research-client"><input type="checkbox" name="client" value="' +
        c.id +
        '" ' +
        (selected.has(c.id) ? 'checked' : '') +
        '><span>' +
        reportEscape(c.person) +
        '<small>' +
        c.id +
        ' · ' +
        reportEscape(c.email) +
        '</small><small>Subscribed: ' +
        reportEscape(c.tier) +
        (typeof brokerAutoEmailActive === 'function' && brokerAutoEmailActive(c.uid)
          ? ' · ⇄ broker auto-email'
          : '') +
        (typeof complianceNote === 'function' ? reportEscape(complianceNote(c.uid, 'Multi')) : '') +
        '</small></span></label>',
    )
    .join('');
  $('#researchClientCount').textContent = types.length
    ? visible.length + ' matching clients · ' + types.join(', ')
    : 'Choose a product type to show clients.';
}
function researchOpenClients(r) {
  $('#researchClientSection').innerHTML = researchClientSection(r);
  const form = $('#researchSend');
  if (!form) return;
  form.addEventListener('change', (e) => {
    if (e.target.name === 'category') researchFilterClients();
  });
  $('#researchSelectAll').onclick = () => {
    form.querySelectorAll('[name=client]').forEach((x) => (x.checked = true));
  };
  $('#researchClearAll').onclick = () => {
    form.querySelectorAll('[name=client]').forEach((x) => (x.checked = false));
    form.elements.recipients.value = '';
    $('#researchSendMessage').textContent = '';
  };
  researchFilterClients();
}
async function researchSendReport(r, selected, types) {
  // Clients of an unsigned report receive this stored PDF. It freezes once the report is sent,
  // or approved (what was approved is what goes out).
  if (r.esignStatus !== 'Signed' && !r.recipients.length && !r.approved)
    await Api.uploadPreviewPdf(r.id, await createResearchPdfBlob(r));
  const result = await Api.sendReport(r.id, selected, types);
  await refreshWorkspace();
  return result.delivered;
}
// The summary shown before a Multi report is sent: resolves true when the analyst confirms.
function researchSendSummary(r, plan) {
  const clients = researchClientRows().filter((c) => plan.ids.includes(c.id)),
    already = new Set(r.recipients || []),
    products = [...new Set(r.rows.map((row) => row.product).filter(Boolean))],
    offTier = clients.filter((c) => products.length && !products.includes(c.tier)),
    // The broker order holds only legs of the client's own tier, so an off-tier client gets none.
    broker = clients.filter(
      (c) =>
        typeof brokerAutoEmailActive === 'function' &&
        brokerAutoEmailActive(c.uid) &&
        !offTier.includes(c),
    ),
    signed = r.esignStatus === 'Signed',
    warnings = [];
  if (!signed)
    warnings.push(
      'Not signed yet: clients receive the unsigned PDF now, and the signed copy replaces it once you sign.',
    );
  if (r.parrvaStatus !== 'Submitted')
    warnings.push('Not yet accepted by CARE PaRRVA: the legs stay out of Positions until it is.');
  if (broker.length)
    warnings.push(
      broker.length +
        (broker.length === 1 ? ' client has' : ' clients have') +
        ' broker auto-email: an order email goes to their broker from their own Gmail as soon as you send.',
    );
  if (offTier.length)
    warnings.push(
      'This report is for ' +
        products.join(', ') +
        ', but ' +
        offTier.map((c) => c.id + ' (' + c.tier + ')').join(', ') +
        (offTier.length === 1 ? ' is' : ' are') +
        ' on another tier: they receive the report, but no order goes to their broker.',
    );
  return sendSummary({
    title: 'Send ' + r.ref + ' to clients?',
    rows: [
      ['Report', reportEscape(r.title)],
      ['Contents', reportEscape(researchLegCount(r)) + (products.length ? ' · ' + reportEscape(products.join(', ')) : '')],
      ['Signature', signed ? 'Signed with Aadhaar eSign' : 'Not signed'],
      ['CARE PaRRVA', r.parrvaStatus === 'Submitted' ? 'Accepted' : r.parrvaUnknown ? 'Outcome unknown' : r.parrvaStatus === 'Failed' ? 'Failed' : 'Not sent'],
    ],
    clients: clients.map((c) => ({
      name: c.person,
      id: c.id,
      note:
        c.tier +
        (broker.includes(c) ? ' · broker order will be emailed' : '') +
        (already.has(c.uid) ? ' · already received, will be skipped' : ''),
      warn: sendSummaryGaps(c.uid, 'Multi'),
    })),
    warnings,
    confirm: 'Send to ' + clients.length + (clients.length === 1 ? ' client' : ' clients'),
  });
}
// What the send form asks for: { plan: { toParrva, ids, types } } or { error }.
function researchSendChoices(form) {
  const d = new FormData(form),
    toParrva = false, // CARE PaRRVA has its own row and button
    types = d.getAll('category'),
    eligible = new Set(researchEligible(types).map((c) => c.id)),
    selected = researchRecipients(d.get('recipients'), d.getAll('client'));
  if (selected.ids.length || selected.invalid.length) {
    if (!types.length) return { error: 'Choose a Multi product (Bronze, Silver, Palladium, Platinum, Gold or Rhodium) to show clients.' };
    if (selected.invalid.length)
      return { error: 'Unknown client IDs/emails: ' + selected.invalid.join(', ') };
    if (selected.ids.some((id) => !eligible.has(id)))
      return { error: 'Choose only clients subscribed to the selected product types.' };
  }
  return { plan: { toParrva, ids: selected.ids, types } };
}
// Sends a signed report as planned: CARE PaRRVA first, clients only once PaRRVA has accepted it.
// On failure the error message also says what had already gone out.
async function researchDispatch(r, plan) {
  const say = (text) => $('#researchSendMessage') && ($('#researchSendMessage').textContent = text),
    results = [];
  try {
    if (plan.toParrva) {
      say('Sending to CARE PaRRVA...');
      const parrva = await Api.parrvaSubmit(r.id);
      results.push(
        'CARE PaRRVA accepted ' +
          parrva.strategies +
          ' strategy record(s) with ' +
          parrva.legs +
          ' legs.',
      );
    }
    if (plan.ids.length) {
      say('Delivering to clients...');
      results.push(
        (await researchSendReport(r, plan.ids, plan.types)) + ' client deliveries recorded.',
      );
    } else await refreshWorkspace();
  } catch (error) {
    await refreshWorkspace().catch(() => {});
    $('#researchHistory').innerHTML = researchHistory();
    throw new Error((results.length ? results.join(' ') + ' ' : '') + error.message);
  }
  $('#researchClientSection').hidden = false;
  $('#researchClientSection').innerHTML =
    '<p class="research-notice">' +
    results.join(' ') +
    (plan.ids.length
      ? ' ' + r.rows.length + ' recommendation positions are available in Positions.'
      : '') +
    '</p>' +
    (plan.ids.length
      ? '<button class="btn primary" data-go="researchOrders">Open Positions</button> '
      : '') +
    '<button class="btn secondary" data-research-pdf-view="' +
    reportEscape(r.id) +
    '">View report</button>';
  $('#researchHistory').innerHTML = researchHistory();
  toast(results.join(' '), 'seal');
}
// A report's legs are positions once it went to CARE PaRRVA (accepted or not) or to clients.
function researchVisibleOrders() {
  return researchReports
    .filter(researchOwner)
    .flatMap((r) =>
      r.rows
        .filter((row) => row.delivered || ['Submitted', 'Failed'].includes(r.parrvaStatus))
        .map((row) => ({ reportId: r.id, authorId: r.authorId, row })),
    );
}
// Where the report stands, per position: [label, status tone] for CARE PaRRVA, signature, clients.
function researchOrderStates(order) {
  const r = researchReports.find((report) => report.id === order.reportId) || {},
    sent = (r.recipients || []).length;
  return {
    parrva: r.parrvaStatus === 'Submitted' ? ['Accepted', 'green'] : r.parrvaUnknown ? ['Outcome unknown', 'gold'] : r.parrvaStatus === 'Failed' ? ['Failed', 'red'] : ['Not sent', 'gray'],
    signature: r.esignStatus === 'Signed' ? ['Signed', 'green'] : ['Not signed', 'gray'],
    sent: sent ? ['Sent', 'green', sent + (sent === 1 ? ' client' : ' clients')] : ['Not sent', 'gray'],
  };
}
const researchStateCell = ([label, tone, note]) =>
  '<td><span class="status ' + tone + '">' + label + '</span>' + (note ? '<small>' + reportEscape(note) + '</small>' : '') + '</td>';
function researchOrderClientIds(order) {
  const logins = new Map(researchClients.map((c) => [c.id, c.login_id]));
  return (researchReports.find((report) => report.id === order.reportId)?.recipients || []).map(
    (id) => logins.get(id) || state.ws?.idToLogin.get(id) || id.slice(0, 8),
  );
}
function researchPositionMatches(order) {
  const clients = researchOrderClientIds(order),
    filters = researchPositionFilters;
  return (
    (!filters.clients.length || clients.some((id) => filters.clients.includes(id))) &&
    (!filters.products.length || filters.products.includes(order.row.product)) &&
    (!filters.symbols.length || filters.symbols.includes(order.row.symbol)) &&
    ['parrva', 'signature', 'sent'].every(
      (key) => !filters[key].length || filters[key].includes(researchOrderStates(order)[key][0]),
    )
  );
}
function researchFilterDropdown(key, label, options) {
  const selected = researchPositionFilters[key],
    summary = selected.length ? selected.length + ' selected' : 'All';
  return (
    '<details class="research-filter-dropdown" data-filter-details="' +
    key +
    '"><summary><span>' +
    label +
    '</span><strong>' +
    summary +
    '</strong></summary><div class="research-filter-options">' +
    options
      .map(
        (option) =>
          '<label><input type="checkbox" data-position-filter="' +
          key +
          '" value="' +
          reportEscape(option) +
          '" ' +
          (selected.includes(option) ? 'checked' : '') +
          '><span>' +
          reportEscape(option) +
          '</span></label>',
      )
      .join('') +
    (options.length ? '' : '<p>No options available</p>') +
    '</div></details>'
  );
}
async function researchCloseOrder(id, lots, price) {
  if (!reportAllowed()) throw new Error('Research workspace access required.');
  const order = researchVisibleOrders().find((o) => o.row.id === id);
  if (!order || order.row.status === 'Closed')
    throw new Error('This order is already closed or unavailable.');
  const closeLots = Number(lots),
    exitPrice = Number(price);
  if (!Number.isSafeInteger(closeLots) || closeLots < 1)
    throw new Error('No. of lots must be a positive whole number.');
  if (closeLots > order.row.remainingLots)
    throw new Error(
      'No. of lots cannot exceed the remaining ' + order.row.remainingLots + ' lot(s).',
    );
  if (!Number.isFinite(exitPrice) || exitPrice <= 0)
    throw new Error('Enter a valid closing price.');
  await Api.closeLeg(id, closeLots, exitPrice);
  await refreshWorkspace();
  return researchVisibleOrders().find((o) => o.row.id === id).row;
}
function researchOrdersPage() {
  if (!reportAllowed())
    return '<article class="card panel">Research workspace access required.</article>';
  const all = researchVisibleOrders(),
    views = ['Open', 'Partially Closed', 'Closed'];
  const unique = (values) =>
    [...new Set(values)].sort((a, b) => String(a).localeCompare(String(b)));
  const filterOptions = {
    clients: unique(all.flatMap(researchOrderClientIds)),
    products: unique(all.map((order) => order.row.product)),
    symbols: unique(all.map((order) => order.row.symbol)),
    parrva: ['Accepted', 'Failed', 'Not sent'],
    signature: ['Signed', 'Not signed'],
    sent: ['Sent', 'Not sent'],
  };
  const filteredAll = all.filter(researchPositionMatches),
    rows = filteredAll.filter((order) => order.row.status === researchOrderFilter);
  const money = (value) =>
    value
      ? '₹' +
        Number(value).toLocaleString('en-IN', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })
      : '—';
  const exits = filteredAll
    .flatMap((order) => (order.row.exits || []).map((exit) => ({ order, row: order.row, exit })))
    .sort((a, b) => b.exit.recordedAt - a.exit.recordedAt);
  const filters =
    '<section class="research-position-filters" aria-label="Position filters"><div><p class="overline">Filter positions</p><h4>Clients, products, symbols and status</h4><small>Select one or more values in each dropdown. Filters work together.</small></div>' +
    researchFilterDropdown('clients', 'Clients', filterOptions.clients) +
    researchFilterDropdown('products', 'Product', filterOptions.products) +
    researchFilterDropdown('symbols', 'Symbol', filterOptions.symbols) +
    researchFilterDropdown('parrva', 'CARE PaRRVA', filterOptions.parrva) +
    researchFilterDropdown('signature', 'Signature', filterOptions.signature) +
    researchFilterDropdown('sent', 'Clients sent', filterOptions.sent) +
    '<button type="button" class="btn secondary" id="researchClearPositionFilters">Clear filters</button></section>';
  const history =
    '<h4 class="research-section">Position exit history</h4><p class="research-notice">Every partial or full close is retained as a separate timestamped record. The same filters apply to this history.</p><div class="table-wrap"><table class="table research-exit-history"><thead><tr><th>Client IDs</th><th>Exit reference</th><th>Unified code</th><th>Symbol</th><th>Expiry date</th><th>Strike price</th><th>Option type</th><th>Buy/Sell</th><th>Exit #</th><th>Closing price</th><th>No. of lots</th><th>Exit quantity</th><th>Remaining lots</th><th>Remaining quantity</th><th>Status</th><th>Timestamp</th></tr></thead><tbody>' +
    exits
      .map(
        (item) =>
          '<tr><td>' +
          reportEscape(researchOrderClientIds(item.order).join(', ') || '—') +
          '</td><td>' +
          reportEscape(item.exit.id) +
          '</td><td><code>' +
          reportEscape(researchUnifiedCode(item.row)) +
          '</code></td><td>' +
          reportEscape(item.row.symbol) +
          '</td><td>' +
          reportEscape(researchCodeDate(item.row.expiry)) +
          '</td><td>' +
          reportEscape(item.row.strike) +
          '</td><td>' +
          reportEscape(item.row.option) +
          '</td><td>' +
          reportEscape(item.row.side) +
          '</td><td>' +
          item.exit.sequence +
          '</td><td>' +
          money(item.exit.price) +
          '</td><td>' +
          item.exit.lots +
          '</td><td>' +
          item.exit.quantity +
          '</td><td><strong>' +
          item.exit.remainingLotsAfter +
          '</strong></td><td><strong>' +
          item.exit.remainingAfter +
          '</strong></td><td>' +
          reportEscape(item.exit.statusAfter) +
          '</td><td>' +
          reportEscape(item.exit.at) +
          '</td></tr>',
      )
      .join('') +
    (!exits.length
      ? '<tr><td colspan="16" class="empty">No exits match the selected filters.</td></tr>'
      : '') +
    '</tbody></table></div>';
  const positionRows = rows
    .map((o) => {
      const remainingLots = Number(
        o.row.remainingLots ?? (o.row.remainingQty ?? o.row.quantity) / o.row.lotSize,
      );
      const action =
        o.row.status === 'Closed'
          ? '<span class="badge">Fully closed</span>'
          : '<form class="research-exit-form" data-close-order-form="' +
            o.row.id +
            '"><label>Closing price<input name="closingPrice" type="number" min="0.01" step="0.01" required placeholder="Price"></label><label>No. of lots<input name="closingLots" type="number" min="1" max="' +
            remainingLots +
            '" step="1" required placeholder="Max ' +
            remainingLots +
            '"></label><button class="btn secondary">Record exit</button><small class="research-exit-error" role="alert"></small></form>';
      const states = researchOrderStates(o);
      return (
        '<tr><td>' +
        reportEscape(researchOrderClientIds(o).join(', ') || '—') +
        '</td>' +
        researchStateCell(states.parrva) +
        researchStateCell(states.signature) +
        researchStateCell(states.sent) +
        RESEARCH_COLUMNS.map(
          ([key]) => '<td>' + reportEscape(researchValue(o.row, key)) + '</td>',
        ).join('') +
        '<td>' +
        money(o.row.closingPrice) +
        '</td><td>' +
        reportEscape(o.row.closedLots || 0) +
        '</td><td><strong>' +
        reportEscape(remainingLots) +
        '</strong></td><td>' +
        reportEscape(o.row.remainingQty ?? o.row.quantity) +
        '</td><td>' +
        reportEscape(o.row.lastExit || '—') +
        '</td><td>' +
        action +
        '</td></tr>'
      );
    })
    .join('');
  return (
    '<article class="card panel"><div class="research-workflow-header"><div><h3>Positions</h3><p class="research-notice">Every Multi recommendation appears here once it is sent to CARE PaRRVA, with where it stands (CARE PaRRVA, signature, clients) and full details. Exits are entered by number of lots; every partial and full close retains its own timestamp. These are recommendation positions, not broker trades.</p></div><button class="btn secondary" data-go="multiReports">Create report</button></div>' +
    filters +
    '<div class="research-orders-tabs">' +
    views
      .map(
        (view) =>
          '<button class="btn secondary" data-order-filter="' +
          view +
          '" aria-pressed="' +
          (researchOrderFilter === view) +
          '">' +
          view +
          ' (' +
          filteredAll.filter((o) => o.row.status === view).length +
          ')</button>',
      )
      .join('') +
    '</div><p class="research-filter-result"><strong>' +
    rows.length +
    '</strong> ' +
    researchOrderFilter.toLowerCase() +
    (rows.length === 1 ? ' position matches' : ' positions match') +
    ' the selected filters.</p><h4>Multi recommendations</h4><div class="table-wrap"><table class="table research-order-table"><thead><tr><th>Client IDs</th><th>CARE PaRRVA</th><th>Signature</th><th>Clients</th>' +
    RESEARCH_COLUMNS.map(([, label]) => '<th>' + researchLabel(label) + '</th>').join('') +
    '<th>Closing price</th><th>Closed lots</th><th>Remaining lots</th><th>Remaining quantity</th><th>Last exit</th><th>Action</th></tr></thead><tbody>' +
    positionRows +
    (!rows.length
      ? '<tr><td colspan="' +
        (RESEARCH_COLUMNS.length + 10) +
        '" class="empty">No ' +
        researchOrderFilter.toLowerCase() +
        ' positions match the selected filters.</td></tr>'
      : '') +
    '</tbody></table></div>' +
    history +
    '</article>'
  );
}
delete pages.reports;
pages.multiReports = researchPage;
pages.receivedReports = () =>
  '<section id="researchPreview"></section><section id="researchHistory">' +
  researchHistory() +
  '</section>';
pages.researchOrders = researchOrdersPage;
titles.researchOrders = 'Positions';
titles.receivedReports = 'Reports received';
delete titles.reports;
for (const role of ['ra', 'admin']) nav[role].push(['researchOrders', '▦', 'Positions']);
const originalResearchShowPage = show;
show = function (page) {
  researchReleasePdfPreview();
  originalResearchShowPage(page);
  researchNumberRows();
  researchRenderAttachments();
  researchRenderCsvPreview();
};
const originalResearchEnterPortal = enterPortal;
enterPortal = async function (profile) {
  await originalResearchEnterPortal(profile);
  await researchResumeSign();
};
const originalResearchLogout = $('#logout').onclick;
$('#logout').onclick = () => {
  researchReleasePdfPreview();
  researchDraftAttachments = [null, null, null];
  researchAttachmentTab = 0;
  researchCsvRows = [];
  researchCsvFileName = '';
  researchPositionFilters = { clients: [], products: [], symbols: [], parrva: [], signature: [], sent: [] };
  originalResearchLogout();
};
$('#content').addEventListener('input', (e) => {
  if (!e.target.closest('#researchEntries') || !['lots', 'lotSize'].includes(e.target.name)) return;
  const row = e.target.closest('.research-entry'),
    lots = Number(row.querySelector('[name=lots]').value),
    size = Number(row.querySelector('[name=lotSize]').value);
  row.querySelector('[name=quantity]').value =
    Number.isSafeInteger(lots) &&
    lots > 0 &&
    Number.isSafeInteger(size) &&
    size > 0 &&
    Number.isSafeInteger(lots * size)
      ? lots * size
      : '';
});
$('#content').addEventListener('submit', async (e) => {
  if (e.target.matches('[data-close-order-form]')) {
    e.preventDefault();
    const form = e.target,
      message = form.querySelector('.research-exit-error'),
      button = form.querySelector('button');
    button.disabled = true;
    try {
      const lots = form.elements.closingLots.value,
        row = await researchCloseOrder(
          form.dataset.closeOrderForm,
          lots,
          form.elements.closingPrice.value,
        );
      show('researchOrders');
      toast(
        row.remainingQty
          ? lots +
              ' lot(s) closed · ' +
              row.remainingLots +
              ' lot(s) / ' +
              row.remainingQty +
              ' quantity remaining. Exit history retained.'
          : 'All lots closed. Position moved to Closed and exit history retained.',
      );
    } catch (error) {
      message.textContent = error.message;
      button.disabled = false;
    }
    return;
  }
  if (e.target.id === 'researchCreate') {
    e.preventDefault();
    if (!reportAllowed()) return;
    const form = e.target,
      d = new FormData(form),
      message = $('#researchCreateMessage'),
      button = form.querySelector('button:not([type=button])');
    let created = null;
    try {
      const title = String(d.get('title') || '').trim(),
        sections = Object.fromEntries(
          RESEARCH_SECTIONS.map((name) => [name, String(d.get(name) || '').trim()]),
        );
      if (!title || Object.values(sections).some((x) => !x))
        throw new Error('Enter a title and all four research sections.');
      const legs = researchReadRows(form).map((r) => ({
        ...Object.fromEntries(
          RESEARCH_IMPORT_COLUMNS.map(([key]) => [key, r[key] == null ? '' : String(r[key])]),
        ),
        // Contracts per lot: from the weekly master for Quick input, 1 for CSV uploads.
        lotSize: String(r.lotSize || 1),
      }));
      button.disabled = true;
      message.classList.remove('research-error');
      message.textContent = 'Saving report...';
      created = await Api.createDraft(title, sections, legs);
      // The legs are saved: empty the basket so they cannot become a second report by mistake,
      // even if an attachment upload below fails.
      researchCsvRows = [];
      researchCsvFileName = '';
      const basket = form.querySelector('[data-quick="basket"]');
      if (basket) basket.value = '';
      researchRenderCsvPreview();
      $('#researchCsvMessage').textContent =
        created.report_ref + ' was saved. Type the next basket to start another report.';
      for (const file of researchDraftAttachments.filter(Boolean))
        await Api.uploadAttachment(created.id, file.slot, file.file);
      researchDraftAttachments = [null, null, null];
      researchAttachmentTab = 0;
      researchRenderAttachments();
      await refreshWorkspace();
      message.textContent =
        'Report ' + created.report_ref + ' created. Review the PDF below, then sign it with Aadhaar eSign.';
      researchShow([created.id]);
      $('#researchHistory').innerHTML = researchHistory();
      $('#researchPreview').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (error) {
      message.classList.add('research-error');
      message.textContent = created
        ? 'Report ' + created.report_ref + ' was saved, but an attachment failed: ' + error.message
        : error.message;
      if (created) {
        await refreshWorkspace().catch(() => {});
        $('#researchHistory').innerHTML = researchHistory();
      }
    } finally {
      button.disabled = !researchCsvRows.length;
    }
  }
  if (e.target.id === 'researchSignForm') {
    e.preventDefault();
    const r = researchReports.find((r) => r.id === e.target.dataset.report);
    if (r && researchOwner(r)) await researchStartSign(r, e.target);
  }
  if (e.target.id === 'researchSend') {
    e.preventDefault();
    const form = e.target,
      r = researchReports.find((r) => r.id === form.dataset.report),
      message = $('#researchSendMessage'),
      button = form.querySelector('button:not([type=button])');
    if (!r || !researchOwner(r)) return;
    const { plan, error } = researchSendChoices(form);
    if (error) {
      message.textContent = error;
      return;
    }
    if (!sendPlanHasWork(plan)) {
      message.textContent = 'Choose at least one client.';
      return;
    }
    if (!(await researchSendSummary(r, plan))) return;
    button.disabled = true;
    try {
      await researchDispatch(r, plan);
    } catch (failure) {
      message.textContent = failure.message;
      button.disabled = false;
    }
  }
});
// Send the report to CARE PaRRVA. This files the recommendation with CARE PaRRVA, so it asks first;
// the result (accepted or failed) lists the legs in Positions.
$('#content').addEventListener('click', (e) => {
  const toggle = e.target.closest('[data-research-clients-toggle]');
  if (!toggle) return;
  const panel = $('#researchClientSection');
  panel.hidden = !panel.hidden;
  toggle.setAttribute('aria-expanded', String(!panel.hidden));
  toggle.textContent = panel.hidden ? 'Choose clients' : 'Hide clients';
});
$('#content').addEventListener('click', async (e) => {
  const button = e.target.closest('[data-parrva-send]');
  if (!button) return;
  const r = researchReports.find((x) => x.id === button.dataset.parrvaSend);
  if (!r || !researchOwner(r)) return;
  if (!confirm('Send ' + r.ref + ' (' + researchLegCount(r) + ') to CARE PaRRVA? It is filed as a recommendation and cannot be withdrawn here.')) return;
  const message = $('#researchParrvaMessage');
  button.disabled = true;
  if (message) message.textContent = 'Sending to CARE PaRRVA...';
  let note = '';
  try {
    const result = await Api.parrvaSubmit(r.id);
    note = 'CARE PaRRVA accepted ' + result.strategies + ' strategy record(s) with ' + result.legs + ' legs.';
    toast(note, 'seal');
  } catch (error) {
    note = error.message;
  }
  await refreshWorkspace().catch(() => {});
  researchShow([r.id]);
  $('#researchHistory').innerHTML = researchHistory();
  if ($('#researchParrvaMessage')) $('#researchParrvaMessage').textContent = note;
});
$('#content').addEventListener('click', (e) => {
  const clearPositionFilters = e.target.closest('#researchClearPositionFilters');
  if (clearPositionFilters && reportAllowed()) {
    researchPositionFilters = { clients: [], products: [], symbols: [], parrva: [], signature: [], sent: [] };
    show('researchOrders');
    return;
  }
  const clearCsv = e.target.closest('#researchClearCsv');
  if (clearCsv && reportAllowed()) {
    researchCsvRows = [];
    researchCsvFileName = '';
    researchRenderCsvPreview();
    return;
  }
  const attachmentTab = e.target.closest('[data-attachment-tab]');
  if (attachmentTab && reportAllowed()) {
    researchAttachmentTab = Number(attachmentTab.dataset.attachmentTab);
    researchRenderAttachments();
    return;
  }
  const choose = e.target.closest('#researchChooseFiles');
  if (choose && reportAllowed()) {
    $('#researchFileInput')?.click();
    return;
  }
  const attachmentRemove = e.target.closest('[data-remove-attachment]');
  if (attachmentRemove && reportAllowed()) {
    const index = researchDraftAttachments.findIndex(
      (file) => file?.id === attachmentRemove.dataset.removeAttachment,
    );
    if (index >= 0) researchDraftAttachments[index] = null;
    researchRenderAttachments();
    return;
  }
  const add = e.target.closest('#researchAddRow');
  if (add && reportAllowed()) {
    const entries = $('#researchEntries'),
      source = entries.querySelector('.research-entry:last-child');
    entries.insertAdjacentHTML('beforeend', researchEntry());
    const target = entries.querySelector('.research-entry:last-child');
    if (source && target) {
      for (const input of source.querySelectorAll('[name]')) {
        const copy = target.querySelector('[name="' + input.name + '"]');
        if (copy) copy.value = input.value;
      }
    }
    researchNumberRows();
    target.querySelector('input:not([readonly])')?.focus();
    return;
  }
  const remove = e.target.closest('[data-remove-research-row]');
  if (remove && reportAllowed()) {
    if (document.querySelectorAll('#researchEntries .research-entry').length > 1)
      remove.closest('.research-entry').remove();
    researchNumberRows();
    return;
  }
  const view = e.target.closest('[data-research-pdf-view],[data-research-view]');
  if (view) {
    researchShow([view.dataset.researchPdfView || view.dataset.researchView]);
    return;
  }
  const filter = e.target.closest('[data-order-filter]');
  if (filter && reportAllowed()) {
    researchOrderFilter = filter.dataset.orderFilter;
    show('researchOrders');
    return;
  }
  const check = e.target.closest('[data-esign-check]');
  if (check && reportAllowed()) {
    check.disabled = true;
    researchConfirmSign(check.dataset.esignCheck)
      .catch((error) => {
        if ($('#researchSignStatus')) $('#researchSignStatus').textContent = error.message;
      })
      .finally(() => (check.disabled = false));
    return;
  }
  const download = e.target.closest('[data-research-pdf]');
  if (download) {
    const r = researchReports.find(
      (x) => x.id === download.dataset.researchPdf && researchCanView(x),
    );
    if (r)
      downloadResearchPdf(r).catch((error) => toast('PDF could not be created: ' + error.message));
  }
});
$('#content').addEventListener('change', (e) => {
  if (e.target.matches('[data-position-filter]') && reportAllowed()) {
    const key = e.target.dataset.positionFilter;
    researchPositionFilters[key] = [
      ...document.querySelectorAll('[data-position-filter="' + key + '"]:checked'),
    ].map((input) => input.value);
    show('researchOrders');
    const dropdown = document.querySelector('[data-filter-details="' + key + '"]');
    if (dropdown) dropdown.open = true;
    return;
  }
  if (e.target.id === 'researchFileInput' && reportAllowed()) {
    researchAddAttachments(e.target.files);
    e.target.value = '';
  }
});
$('#content').addEventListener('dragover', (e) => {
  const zone = e.target.closest('#researchDropzone');
  if (zone) {
    e.preventDefault();
    zone.classList.add('is-dragging');
  }
});
$('#content').addEventListener('dragleave', (e) => {
  const zone = e.target.closest('#researchDropzone');
  if (zone) zone.classList.remove('is-dragging');
});
$('#content').addEventListener('drop', (e) => {
  const zone = e.target.closest('#researchDropzone');
  if (!zone || !reportAllowed()) return;
  e.preventDefault();
  zone.classList.remove('is-dragging');
  researchAddAttachments(e.dataTransfer.files);
});
$('#content').addEventListener('paste', (e) => {
  if (!$('#researchCreate') || !reportAllowed()) return;
  const images = [...(e.clipboardData?.files || [])].filter((file) =>
    file.type.startsWith('image/'),
  );
  if (images.length) {
    e.preventDefault();
    researchAddAttachments(images);
  }
});
