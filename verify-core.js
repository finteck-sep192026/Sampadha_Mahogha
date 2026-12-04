// Checks a signed report PDF in the browser, two independent ways (verify.html and the portal's
// Verify signature button):
//   1. Sampadha's record: the file's SHA-256 is looked up with v2.verify_signed_report()
//      (migration 20261204020000), which answers for an exact match of a PDF the portal signed.
//   2. The signature inside the file, which does not depend on Sampadha at all:
//      • the file is unchanged: the hash of the signed byte ranges equals the digest sealed in
//        the signature;
//      • the signature is valid: it verifies with the signer certificate's public key;
//      • the chain holds: each certificate is signed by the next, up to a root;
//      • the root is CCA India's: its fingerprint is one of CCA's published roots (cca.gov.in,
//        downloaded 4 Dec 2026), embedded below so a look-alike chain cannot pass.
//   Not checked here: whether a certificate was revoked (Adobe Reader can, online).
// RSA and ECDSA signatures are checked (Aadhaar eSign signs with ECDSA P-256; the CAs with RSA).
// Classic script: defines SampadhaVerify.
const SampadhaVerify = (() => {
  // CCA India roots in use (cca.gov.in/root_certificate.html), SHA-256 of the DER certificate.
  const CCA_ROOTS = {
    '9a3fd3176798e842ddcb12c262f11cfacca70a8b84c6ea6fda30842a95a94cd8': 'CCA India 2022',
    b724689b79b2ef9421ef8f5cc733eb093851b170ee715177005a09f226d8c91a: 'CCA India 2022 SPL',
  };
  const PRODUCTS = {
    TT: 'Telugu Titans',
    MGC: 'Mega Cap',
    LC: 'Large Cap',
    MC: 'Mid Cap',
    SC: 'Small Cap',
    MIC: 'Micro Cap',
  }; // same as CASH_PRODUCTS in cash-segment.js
  const OID = {
    cn: '2.5.4.3',
    org: '2.5.4.10',
    state: '2.5.4.8',
    postal: '2.5.4.17',
    title: '2.5.4.12',
    messageDigest: '1.2.840.113549.1.9.4',
    signingTime: '1.2.840.113549.1.9.5',
    rsa: '1.2.840.113549.1.1.1',
    ec: '1.2.840.10045.2.1',
  };
  const CURVES = {
    '1.2.840.10045.3.1.7': ['P-256', 32],
    '1.3.132.0.34': ['P-384', 48],
    '1.3.132.0.35': ['P-521', 66],
  };
  const HASHES = {
    '1.3.14.3.2.26': 'SHA-1',
    '2.16.840.1.101.3.4.2.1': 'SHA-256',
    '2.16.840.1.101.3.4.2.2': 'SHA-384',
    '2.16.840.1.101.3.4.2.3': 'SHA-512',
    '1.2.840.113549.1.1.5': 'SHA-1',
    '1.2.840.113549.1.1.11': 'SHA-256',
    '1.2.840.113549.1.1.12': 'SHA-384',
    '1.2.840.113549.1.1.13': 'SHA-512',
    '1.2.840.10045.4.1': 'SHA-1',
    '1.2.840.10045.4.3.2': 'SHA-256',
    '1.2.840.10045.4.3.3': 'SHA-384',
    '1.2.840.10045.4.3.4': 'SHA-512',
  };

  // ───────────── DER / BER ─────────────
  // { tag, at (element start), start (content), end (content end), next }
  function der(b, at) {
    if (at + 2 > b.length) throw new Error('truncated signature data');
    const tag = b[at];
    let len = b[at + 1],
      start = at + 2;
    if (len === 0x80) {
      let p = start;
      while (!(b[p] === 0 && b[p + 1] === 0)) {
        if (p >= b.length) throw new Error('BER element has no end');
        p = der(b, p).next;
      }
      return { tag, at, start, end: p, next: p + 2 };
    }
    if (len & 0x80) {
      const n = len & 0x7f;
      if (n < 1 || n > 4) throw new Error('unsupported DER length');
      len = 0;
      for (let i = 0; i < n; i++) len = len * 256 + b[at + 2 + i];
      start += n;
    }
    if (start + len > b.length) throw new Error('DER element runs past the data');
    return { tag, at, start, end: start + len, next: start + len };
  }
  function kids(b, node) {
    const out = [];
    for (let at = node.start; at < node.end;) {
      const child = der(b, at);
      out.push(child);
      at = child.next;
    }
    return out;
  }
  const raw = (b, node) => b.subarray(node.at, node.next);
  const content = (b, node) => b.subarray(node.start, node.end);
  function oid(b, node) {
    const bytes = content(b, node);
    const parts = [Math.floor(bytes[0] / 40), bytes[0] % 40];
    let value = 0;
    for (const byte of bytes.subarray(1)) {
      value = value * 128 + (byte & 0x7f);
      if (!(byte & 0x80)) {
        parts.push(value);
        value = 0;
      }
    }
    return parts.join('.');
  }
  function text(b, node) {
    const bytes = content(b, node);
    if (node.tag === 0x1e) {
      let s = '';
      for (let i = 0; i + 1 < bytes.length; i += 2)
        s += String.fromCharCode(bytes[i] * 256 + bytes[i + 1]);
      return s;
    }
    return new TextDecoder().decode(bytes);
  }
  function name(b, node) {
    const out = {};
    for (const set of kids(b, node))
      for (const pair of kids(b, set)) {
        const [type, value] = kids(b, pair);
        const key = oid(b, type);
        if (!(key in out)) out[key] = text(b, value);
      }
    return out;
  }
  function time(b, node) {
    const m = /^(\d{2}|\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(text(b, node));
    if (!m) return null;
    const year =
      m[1].length === 2 ? (Number(m[1]) < 50 ? 2000 : 1900) + Number(m[1]) : Number(m[1]);
    return `${year}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
  }
  const same = (x, y) => x.length === y.length && x.every((v, i) => v === y[i]);
  const hex = (bytes) => [...bytes].map((v) => v.toString(16).padStart(2, '0')).join('');

  function parseCert(b, node) {
    const [tbsNode, algNode, sigNode] = kids(b, node);
    const tbs = kids(b, tbsNode);
    const i = tbs[0].tag === 0xa0 ? 1 : 0;
    const [serial, , issuer, validity, subject, spki] = tbs.slice(i, i + 6);
    const [from, to] = kids(b, validity);
    const keyAlgParts = kids(b, kids(b, spki)[0]);
    const keyAlg = oid(b, keyAlgParts[0]);
    const curve = keyAlg === OID.ec && keyAlgParts[1]?.tag === 0x06 ? oid(b, keyAlgParts[1]) : null;
    return {
      der: raw(b, node),
      tbs: raw(b, tbsNode),
      sigAlg: oid(b, kids(b, algNode)[0]),
      sig: content(b, sigNode).subarray(1), // BIT STRING: skip the unused-bits byte
      serial: content(b, serial),
      issuerRaw: content(b, issuer),
      subjectRaw: content(b, subject),
      issuer: name(b, issuer),
      subject: name(b, subject),
      validFrom: time(b, from),
      validTo: time(b, to),
      spki: raw(b, spki),
      keyAlg,
      curve,
    };
  }

  // CMS SignedData → certificates and the (first) signer.
  function parseCms(b) {
    const contentInfo = der(b, 0);
    const signedData = kids(b, kids(b, contentInfo)[1])[0];
    const parts = kids(b, signedData);
    const certSet = parts.find((n) => n.tag === 0xa0);
    const certs = certSet
      ? kids(b, certSet)
          .filter((n) => n.tag === 0x30)
          .map((n) => parseCert(b, n))
      : [];
    const signerInfo = kids(b, parts[parts.length - 1])[0];
    const si = kids(b, signerInfo);
    let k = 1;
    const sid = si[k++];
    const digestAlg = oid(b, kids(b, si[k++])[0]);
    const signedAttrsNode = si[k].tag === 0xa0 ? si[k++] : null;
    const sigAlg = oid(b, kids(b, si[k++])[0]);
    const signature = content(b, si[k++]);
    const attrs = {};
    if (signedAttrsNode)
      for (const attr of kids(b, signedAttrsNode)) {
        const [type, values] = kids(b, attr);
        attrs[oid(b, type)] = kids(b, values)[0];
      }
    // The signed attributes are signed as a DER SET (tag 0x31), not as stored ([0] implicit).
    let signedAttrs = null;
    if (signedAttrsNode) {
      signedAttrs = raw(b, signedAttrsNode).slice();
      signedAttrs[0] = 0x31;
    }
    let signerCert = null;
    if (sid.tag === 0x30) {
      const [issuer, serial] = kids(b, sid);
      signerCert = certs.find(
        (c) => same(c.issuerRaw, content(b, issuer)) && same(c.serial, content(b, serial)),
      );
    }
    signerCert ??= certs.find(
      (c) => !certs.some((o) => o !== c && same(o.issuerRaw, c.subjectRaw)),
    );
    return {
      certs,
      signerCert,
      digestAlg,
      sigAlg,
      signature,
      signedAttrs,
      messageDigest: attrs[OID.messageDigest] ? content(b, attrs[OID.messageDigest]) : null,
      signingTime: attrs[OID.signingTime] ? time(b, attrs[OID.signingTime]) : null,
    };
  }

  // ───────────── the PDF ─────────────
  // A PDF literal string: escape codes (\n, \(, \055 octal …) and UTF-16 text (starts FE FF).
  const PDF_ESCAPES = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' };
  function pdfString(dict, key) {
    const m = new RegExp('/' + key + '\\s*\\(((?:\\\\[\\s\\S]|[^\\\\)])*)\\)').exec(dict);
    if (!m) return null;
    const s = m[1].replace(/\\([0-7]{1,3}|[\s\S])/g, (_, c) =>
      /^[0-7]/.test(c)
        ? String.fromCharCode(parseInt(c, 8) & 0xff)
        : c in PDF_ESCAPES
          ? PDF_ESCAPES[c]
          : c === '\n' || c === '\r'
            ? ''
            : c,
    );
    if (s.charCodeAt(0) === 0xfe && s.charCodeAt(1) === 0xff) {
      let u = '';
      for (let i = 2; i + 1 < s.length; i += 2)
        u += String.fromCharCode(s.charCodeAt(i) * 256 + s.charCodeAt(i + 1));
      return u;
    }
    return s;
  }
  // Every signature: its byte range, CMS bytes and the dictionary's /M and /Reason.
  function pdfSignatures(bytes) {
    const textAll = new TextDecoder('latin1').decode(bytes);
    const out = [];
    for (const m of textAll.matchAll(/\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g)) {
      const range = m.slice(1, 5).map(Number);
      const gap = textAll.slice(range[0] + range[1], range[2]);
      const hexText = /<([0-9A-Fa-f\s]+)>/.exec(gap)?.[1].replace(/\s/g, '');
      if (!hexText) continue;
      const cms = new Uint8Array(hexText.length / 2);
      for (let i = 0; i < cms.length; i++) cms[i] = parseInt(hexText.slice(i * 2, i * 2 + 2), 16);
      const objStart = textAll.lastIndexOf(' obj', m.index);
      const objEnd = textAll.indexOf('endobj', m.index);
      const dict = textAll.slice(objStart, objEnd < 0 ? m.index + 2000 : objEnd).replace(gap, '');
      out.push({
        range,
        cms,
        reason: pdfString(dict, 'Reason'),
        location: pdfString(dict, 'Location'),
        pdfTime: pdfString(dict, 'M'),
        wholeFile: range[0] === 0 && range[2] + range[3] === bytes.length,
      });
    }
    return out;
  }

  async function sha(alg, data) {
    return new Uint8Array(await crypto.subtle.digest(alg, data));
  }
  // ECDSA signatures are DER SEQUENCE { r, s }; WebCrypto wants r and s as fixed-size halves.
  function ecdsaRaw(sigDer, size) {
    const [r, s] = kids(sigDer, der(sigDer, 0)).map((n) => content(sigDer, n));
    const fit = (x) => {
      let v = x;
      while (v.length > size && v[0] === 0) v = v.subarray(1);
      const out = new Uint8Array(size);
      out.set(v, size - v.length);
      return out;
    };
    const out = new Uint8Array(size * 2);
    out.set(fit(r), 0);
    out.set(fit(s), size);
    return out;
  }
  // true / false, or null when the key type is not one this checks.
  async function verifyWith(cert, hash, signature, data) {
    if (!hash) return null;
    if (cert.keyAlg === OID.rsa) {
      const key = await crypto.subtle.importKey(
        'spki',
        cert.spki,
        { name: 'RSASSA-PKCS1-v1_5', hash },
        false,
        ['verify'],
      );
      return crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature, data);
    }
    if (cert.keyAlg === OID.ec && CURVES[cert.curve]) {
      const [namedCurve, size] = CURVES[cert.curve];
      const key = await crypto.subtle.importKey(
        'spki',
        cert.spki,
        { name: 'ECDSA', namedCurve },
        false,
        ['verify'],
      );
      return crypto.subtle.verify({ name: 'ECDSA', hash }, key, ecdsaRaw(signature, size), data);
    }
    return null;
  }

  // The CCA roots as certificates, decoded once, so a chain can be completed when the PDF does not
  // carry its root. Filled from verify-roots (base64 DER) when present; fingerprints always pin.
  const extraRoots = [];
  function addRoots(base64List) {
    for (const b64 of base64List) {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      extraRoots.push(parseCert(bytes, der(bytes, 0)));
    }
  }

  // Checks one signature. Never throws: problems are reported in the result.
  async function checkSignature(bytes, sig) {
    const out = {
      reason: sig.reason,
      location: sig.location,
      wholeFile: sig.wholeFile,
      fileUnchanged: null,
      signatureValid: null,
      chain: [],
      chainValid: null,
      rootTrusted: false,
      rootName: null,
      certsValidAtSigning: null,
      signer: null,
      signedAt: null,
      problem: null,
    };
    try {
      const cms = parseCms(sig.cms);
      const signer = cms.signerCert;
      if (!signer) throw new Error('the signature carries no signer certificate');
      out.signer = {
        name: signer.subject[OID.cn] || null,
        organization: signer.subject[OID.org] || null,
        state: signer.subject[OID.state] || null,
        postalCode: signer.subject[OID.postal] || null,
        issuer: signer.issuer[OID.cn] || null,
        validFrom: signer.validFrom,
        validTo: signer.validTo,
      };
      out.signedAt = cms.signingTime;
      const hash = HASHES[cms.digestAlg];
      if (!hash) throw new Error('unknown digest algorithm ' + cms.digestAlg);
      // 1. The signed bytes have not changed.
      const [a, b, c, d] = sig.range;
      const covered = new Uint8Array(b + d);
      covered.set(bytes.subarray(a, a + b), 0);
      covered.set(bytes.subarray(c, c + d), b);
      out.fileUnchanged =
        Boolean(cms.messageDigest) && same(await sha(hash, covered), cms.messageDigest);
      // 2. The signature verifies with the signer's key.
      if (cms.signedAttrs)
        out.signatureValid = await verifyWith(
          signer,
          HASHES[cms.sigAlg] || hash,
          cms.signature,
          cms.signedAttrs,
        );
      // 3. The chain, up to a root.
      const pool = [...cms.certs, ...extraRoots];
      let cert = signer,
        ok = true;
      for (let step = 0; step < 8; step++) {
        out.chain.push(cert.subject[OID.cn] || '(no name)');
        const selfSigned = same(cert.issuerRaw, cert.subjectRaw);
        const issuer = selfSigned ? cert : pool.find((p) => same(p.subjectRaw, cert.issuerRaw));
        if (!issuer) {
          ok = false;
          out.chain.push((cert.issuer[OID.cn] || 'issuer') + ' (not in the file)');
          break;
        }
        ok = ok && (await verifyWith(issuer, HASHES[cert.sigAlg], cert.sig, cert.tbs)) === true;
        if (selfSigned) {
          const fingerprint = hex(await sha('SHA-256', cert.der));
          out.rootName = CCA_ROOTS[fingerprint] || cert.subject[OID.cn] || null;
          out.rootTrusted = fingerprint in CCA_ROOTS;
          break;
        }
        cert = issuer;
      }
      out.chainValid = ok;
      // 4. Every certificate was valid at the signing time.
      if (out.signedAt)
        out.certsValidAtSigning = cms.certs.every(
          (c) =>
            !c.validFrom ||
            !c.validTo ||
            (c.validFrom <= out.signedAt && out.signedAt <= c.validTo),
        );
    } catch (error) {
      out.problem = String(error?.message || error);
    }
    return out;
  }

  async function lookup(sha256) {
    const cfg = window.SAMPADHA_CONFIG;
    const res = await fetch(cfg.supabaseUrl + '/rest/v1/rpc/verify_signed_report', {
      method: 'POST',
      headers: {
        apikey: cfg.supabaseKey,
        'Content-Type': 'application/json',
        'Content-Profile': 'v2',
      },
      body: JSON.stringify({ p_sha256: sha256 }),
    });
    if (!res.ok) throw new Error('Sampadha’s record could not be checked (' + res.status + ').');
    return res.json();
  }

  // Both checks for a file's bytes. record: Sampadha's answer, or { error }.
  async function verifyBytes(bytes) {
    const sha256 = hex(await sha('SHA-256', bytes));
    let record;
    try {
      record = await lookup(sha256);
    } catch (error) {
      record = { error: error.message };
    }
    const signatures = [];
    for (const sig of pdfSignatures(bytes)) signatures.push(await checkSignature(bytes, sig));
    return { sha256, record, signatures };
  }

  // ───────────── showing the result ─────────────
  const esc = (v) =>
    String(v ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
  const when = (iso) =>
    iso
      ? new Date(iso).toLocaleString('en-IN', {
          timeZone: 'Asia/Kolkata',
          dateStyle: 'medium',
          timeStyle: 'short',
        }) + ' IST'
      : '';
  const list = (rows) =>
    '<dl>' +
    rows
      .filter(([, v]) => v)
      .map(([k, v, html]) => '<dt>' + esc(k) + '</dt><dd>' + (html ? v : esc(v)) + '</dd>')
      .join('') +
    '</dl>';
  const mark = (ok, yes, no, unknown) =>
    ok === true
      ? '<span class="vf-yes">✓ ' + esc(yes) + '</span>'
      : ok === false
        ? '<span class="vf-no">✗ ' + esc(no) + '</span>'
        : '<span class="vf-unknown">– ' + esc(unknown) + '</span>';

  function signatureGood(s) {
    return s.fileUnchanged && s.signatureValid && s.chainValid && s.rootTrusted && !s.problem;
  }

  function renderRecord(record, expectedRef) {
    if (record.error)
      return (
        '<section class="vf-part vf-unknown-box"><h3>Sampadha’s record</h3><p>' +
        esc(record.error) +
        '</p></section>'
      );
    if (!record.found)
      return '<section class="vf-part vf-bad"><h3>Sampadha’s record: not a match</h3><p>No report signed through the Sampadha portal matches this exact file. It may have been changed after signing (even re-saving or printing to PDF changes it), or it may not be a Sampadha report.</p></section>';
    // A client document (agreement, consent) rather than a research report.
    const isDoc = record.kind === 'document',
      noun = isDoc ? 'document' : 'report';
    const product = isDoc
      ? ''
      : record.segment === 'Cash'
        ? [PRODUCTS[record.product] || record.product, record.frequency].filter(Boolean).join(' · ')
        : 'Multi Segment';
    const notes = [];
    if (expectedRef && expectedRef !== record.reportRef)
      notes.push(
        'You asked about ' + expectedRef + ', but this file is ' + noun + ' ' + record.reportRef + '.',
      );
    if (!record.latest)
      notes.push(
        'This is an earlier signed version: Sampadha later signed a replacement of this report.',
      );
    if (record.withdrawnAt)
      notes.push('Sampadha withdrew this report on ' + when(record.withdrawnAt) + '.');
    return (
      '<section class="vf-part vf-good"><h3>Sampadha’s record: genuine ' + noun + '</h3><p>This file is exactly a PDF Sampadha signed through its portal. Not a single byte has changed.</p>' +
      list([
        [isDoc ? 'Document' : 'Report', record.reportRef],
        ['Product', product],
        ['Title', record.title],
        ['Signed on', when(record.signedAt)],
        [record.signerFromCertificate ? 'Signed by (as on Aadhaar)' : 'Signed by', record.signer],
        ['NSDL transaction', record.nsdlTransaction],
        ['Issued by', record.firm],
      ]) +
      notes.map((n) => '<p class="vf-note">' + esc(n) + '</p>').join('') +
      '</section>'
    );
  }

  function renderSignature(s, i, count) {
    const good = signatureGood(s);
    const title =
      (count > 1 ? 'Signature ' + (i + 1) + ' inside the file' : 'Signature inside the file') +
      ': ' +
      (good ? 'valid' : 'problem');
    return (
      '<section class="vf-part ' +
      (good ? 'vf-good' : 'vf-bad') +
      '"><h3>' +
      esc(title) +
      '</h3><p>Checked from the file itself, independent of Sampadha.</p>' +
      list([
        ['Signed by (certificate)', s.signer?.name],
        ['State / PIN code', [s.signer?.state, s.signer?.postalCode].filter(Boolean).join(' ')],
        ['Signed at', when(s.signedAt)],
        ['Reason', s.reason],
        ['Location', s.location],
        ['Certificate chain', s.chain.join(' → ')],
        [
          'File unchanged since signing',
          mark(s.fileUnchanged, 'yes', 'no: the signed content was changed', 'could not check'),
          true,
        ],
        ['Signature valid', mark(s.signatureValid, 'yes', 'no', 'not checked here'), true],
        [
          'Chain to the root',
          mark(s.chainValid, 'every certificate verified', 'broken', 'not checked'),
          true,
        ],
        [
          'Root is CCA India',
          mark(
            s.rootTrusted,
            (s.rootName || 'CCA India') + ', matches the root published on cca.gov.in',
            s.rootName
              ? 'no: “' + s.rootName + '” is not one of CCA India’s published root certificates'
              : 'no: the chain has no root',
            '',
          ),
          true,
        ],
        [
          'Certificates valid when signed',
          s.certsValidAtSigning == null ? '' : mark(s.certsValidAtSigning, 'yes', 'no'),
          true,
        ],
        [
          'Covers the whole file',
          s.wholeFile ? '' : mark(false, '', 'no: content was added after this signature'),
          true,
        ],
        ['Could not read', s.problem],
      ]) +
      '</section>'
    );
  }

  // The whole result as HTML. expectedRef: the report number the reader expected (?r=…).
  function render(result, expectedRef) {
    const sigs = result.signatures;
    const sigGood = sigs.length > 0 && sigs.every(signatureGood);
    const recordGood = result.record?.found === true;
    const verdict =
      recordGood && sigGood
        ? [
            'vf-good',
            'Genuine, signed Sampadha ' + (result.record.kind === 'document' ? 'document' : 'report'),
            'Sampadha’s record and the signature inside the file both confirm it.',
          ]
        : sigGood
          ? [
              'vf-warn',
              'Validly signed, but not in Sampadha’s record',
              'The signature in this file is valid and chains to CCA India, but this exact file is not a report Sampadha’s portal signed.',
            ]
          : recordGood
            ? [
                'vf-warn',
                'In Sampadha’s record, but the signature check failed',
                'See the details below.',
              ]
            : [
                'vf-bad',
                'Not verified',
                sigs.length
                  ? 'Neither check confirms this file.'
                  : 'This PDF has no digital signature, and it is not in Sampadha’s record.',
              ];
    return (
      '<div class="vf-verdict ' +
      verdict[0] +
      '"><h2>' +
      esc(verdict[1]) +
      '</h2><p>' +
      esc(verdict[2]) +
      '</p></div>' +
      renderRecord(result.record, expectedRef) +
      sigs.map((s, i) => renderSignature(s, i, sigs.length)).join('') +
      '<p class="vf-fingerprint">File fingerprint (SHA-256): <code>' +
      esc(result.sha256) +
      '</code>. Not checked here: whether a certificate was later revoked. Adobe Acrobat Reader can check that online.</p>'
    );
  }

  return {
    verifyBytes,
    render,
    pdfSignatures,
    checkSignature,
    parseCms,
    addRoots,
    signatureGood,
    CCA_ROOTS,
  };
})();
if (typeof window !== 'undefined') window.SampadhaVerify = SampadhaVerify;
// CCA India 2022 and CCA India 2022 SPL root certificates as published on
// cca.gov.in/root_certificate.html (downloaded 4 Dec 2026; their SHA-256 are the pins above), so a
// chain can be completed when a PDF does not carry its root.
SampadhaVerify.addRoots([
  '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',
]);
