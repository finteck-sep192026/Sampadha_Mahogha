// What FinAnalyz says about a finished signing, kept as evidence with the signing record:
//   • its full /status and /download replies (only four status fields used to be kept), with any
//     link cut to its address alone, since a download link's query string is a temporary key;
//   • the signed file's name, e.g. surepass_hRgy0XA_nsdl_8601771801624725570.pdf;
//   • the NSDL transaction number in that name (8601771801624725570), the reference NSDL and the
//     eSign provider know the signature by.
// Pure: no Deno or npm imports, so the tests run it in Node.

const MAX_REPLY_CHARS = 20000;

// A copy that is safe to store: links lose their query string and fragment, long text is cut.
export function sanitiseReply(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[nested too deep]';
  if (typeof value === 'string') {
    if (/^https?:\/\//i.test(value)) return value.replace(/[?#].*$/, '');
    return value.length > 2000 ? value.slice(0, 2000) + '…' : value;
  }
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => sanitiseReply(v, depth + 1));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, sanitiseReply(v, depth + 1)]),
    );
  return value;
}

// The file name at the end of a link, without its query string.
export function fileNameFromUrl(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  try {
    const name = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '');
    return name || null;
  } catch {
    return null;
  }
}

// 'surepass_hRgy0XA_nsdl_8601771801624725570.pdf' → '8601771801624725570'
export function nsdlTransactionFrom(...texts: (string | null | undefined)[]): string | null {
  for (const text of texts) {
    const match = /nsdl[_-]?(\d{6,})/i.exec(text ?? '');
    if (match) return match[1];
  }
  return null;
}

export type ProviderRecord = {
  provider_reply: unknown;
  provider_file_name: string | null;
  nsdl_transaction: string | null;
};

export function providerRecord(status: unknown, download: unknown): ProviderRecord {
  const fileName = fileNameFromUrl((download as { url?: unknown } | null)?.url);
  let reply = sanitiseReply({ status, download });
  if (JSON.stringify(reply).length > MAX_REPLY_CHARS)
    reply = { note: 'reply too long to keep in full', status: sanitiseReply(status) };
  // The number is in the file name; a status reply that carries it is searched too.
  const statusText = JSON.stringify(status ?? '');
  return {
    provider_reply: reply,
    provider_file_name: fileName,
    nsdl_transaction: nsdlTransactionFrom(fileName, statusText),
  };
}
