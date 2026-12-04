// Who signed a PDF, read from the certificate inside its last signature. An Aadhaar eSign
// certificate (issued through e-Mudhra under CCA India) carries the name exactly as on Aadhaar,
// the state and PIN code, but never the Aadhaar number (only an anonymous pseudonym).
// FinAnalyz draws the visible signature box with the name we send when signing starts, so the
// esign function learns this name after a signing and sends it the next time.
// Pure: no Deno or npm imports, so the tests run it in Node.

export type SignerCertificate = {
  commonName: string;
  organization: string | null;
  state: string | null;
  postalCode: string | null;
  title: string | null;
  issuer: string | null;
  serial: string;
  validFrom: string | null;
  validTo: string | null;
};

type Node = { tag: number; start: number; end: number; next: number };

// One DER/BER element at `at`: its tag, where its content starts and ends, and where the next
// begins. Signatures from the eSign service use BER's indefinite length (0x80), whose content
// runs to an end-of-contents marker (00 00).
function der(b: Uint8Array, at: number): Node {
  const tag = b[at];
  let len = b[at + 1],
    start = at + 2;
  if (len === 0x80) {
    let p = start;
    while (!(b[p] === 0 && b[p + 1] === 0)) {
      if (p >= b.length) throw new Error('BER element has no end');
      p = der(b, p).next;
    }
    return { tag, start, end: p, next: p + 2 };
  }
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n < 1 || n > 4) throw new Error('unsupported DER length');
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + b[at + 2 + i];
    start += n;
  }
  if (start + len > b.length) throw new Error('DER element runs past the data');
  return { tag, start, end: start + len, next: start + len };
}
function children(b: Uint8Array, node: Node): Node[] {
  const out: Node[] = [];
  for (let at = node.start; at < node.end; ) {
    const child = der(b, at);
    out.push(child);
    at = child.next;
  }
  return out;
}
function oid(b: Uint8Array, node: Node): string {
  const bytes = b.subarray(node.start, node.end);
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
function text(b: Uint8Array, node: Node): string {
  const bytes = b.subarray(node.start, node.end);
  if (node.tag === 0x1e) {
    let s = '';
    for (let i = 0; i + 1 < bytes.length; i += 2) s += String.fromCharCode(bytes[i] * 256 + bytes[i + 1]);
    return s;
  }
  return new TextDecoder().decode(bytes);
}
// A Name as { OID: value }, first value of each type.
function name(b: Uint8Array, node: Node): Record<string, string> {
  const out: Record<string, string> = {};
  for (const set of children(b, node))
    for (const pair of children(b, set)) {
      const [type, value] = children(b, pair);
      const key = oid(b, type);
      if (!(key in out)) out[key] = text(b, value);
    }
  return out;
}
// UTCTime 'YYMMDDHHMMSSZ' or GeneralizedTime 'YYYYMMDDHHMMSSZ' → ISO.
function time(b: Uint8Array, node: Node): string | null {
  const t = text(b, node);
  const m = /^(\d{2}|\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(t);
  if (!m) return null;
  const year = m[1].length === 2 ? (Number(m[1]) < 50 ? 2000 : 1900) + Number(m[1]) : Number(m[1]);
  return `${year}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
}

const CN = '2.5.4.3',
  O = '2.5.4.10',
  ST = '2.5.4.8',
  POSTAL = '2.5.4.17',
  TITLE = '2.5.4.12';

// The signer certificate of a CMS SignedData (DER): the one that issued no other certificate.
export function signerFromCms(b: Uint8Array): SignerCertificate | null {
  const contentInfo = der(b, 0);
  const signedData = children(b, children(b, contentInfo)[1])[0];
  const certSet = children(b, signedData).find((n) => n.tag === 0xa0);
  if (!certSet) return null;
  const certs = children(b, certSet)
    .filter((n) => n.tag === 0x30)
    .map((cert) => {
      const tbs = children(b, children(b, cert)[0]);
      const i = tbs[0].tag === 0xa0 ? 1 : 0; // optional [0] version
      const [serial, , issuer, validity, subject] = tbs.slice(i, i + 5);
      const [from, to] = children(b, validity);
      return {
        serial: [...b.subarray(serial.start, serial.end)].map((x) => x.toString(16).padStart(2, '0')).join(''),
        issuerRaw: b.subarray(issuer.start, issuer.end).join(','),
        subjectRaw: b.subarray(subject.start, subject.end).join(','),
        issuer: name(b, issuer),
        subject: name(b, subject),
        validFrom: time(b, from),
        validTo: time(b, to),
      };
    });
  const leaf = certs.find((c) => !certs.some((o) => o !== c && o.issuerRaw === c.subjectRaw));
  if (!leaf?.subject[CN]) return null;
  return {
    commonName: leaf.subject[CN].trim(),
    organization: leaf.subject[O] ?? null,
    state: leaf.subject[ST] ?? null,
    postalCode: leaf.subject[POSTAL] ?? null,
    title: leaf.subject[TITLE] ?? null,
    issuer: leaf.issuer[CN] ?? null,
    serial: leaf.serial,
    validFrom: leaf.validFrom,
    validTo: leaf.validTo,
  };
}

// The signer of the last signature in a PDF, or null if it has none that can be read.
export function signerFromPdf(pdf: Uint8Array): SignerCertificate | null {
  const raw = new TextDecoder('latin1').decode(pdf);
  const ranges = [...raw.matchAll(/\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g)];
  for (const range of ranges.reverse()) {
    // The signature's /Contents <hex> fills the gap the byte range leaves out.
    const gap = raw.slice(Number(range[1]) + Number(range[2]), Number(range[3]));
    const hex = /<([0-9A-Fa-f\s]+)>/.exec(gap)?.[1].replace(/\s/g, '');
    if (!hex) continue;
    const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    try {
      const signer = signerFromCms(bytes);
      if (signer) return signer;
    } catch {
      /* not a readable signature: try an earlier one */
    }
  }
  return null;
}
