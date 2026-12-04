// The in-browser signature check (Sampadha-v2/verify-core.js) on made-up signed PDFs: a chain
// whose root is only named "CCA India 2022", and one whose CA only claims CCA India as issuer.
// Both must fail; the same chain passes only if its root is pinned (test only). Real Aadhaar eSign
// reports were checked separately (all four checks pass) and are not kept here: they hold a
// real person's certificate.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

globalThis.window = globalThis;
vm.runInThisContext(
  readFileSync(resolve(import.meta.dirname, '..', 'Sampadha-v2', 'verify-core.js'), 'utf8') +
    '\nglobalThis.SampadhaVerifyForTest = SampadhaVerify;',
);
const SV = globalThis.SampadhaVerifyForTest;
const fixture = (name) =>
  new Uint8Array(readFileSync(resolve(import.meta.dirname, 'fixtures', name)));
const check = async (bytes) => SV.checkSignature(bytes, SV.pdfSignatures(bytes)[0]);

test('a look-alike root named CCA India 2022 is not trusted, though everything else holds', async () => {
  const r = await check(fixture('lookalike-cca-root.pdf'));
  assert.equal(r.signer.name, 'Test Signer Name');
  assert.equal(r.signer.state, 'Telangana');
  assert.equal(r.reason, 'Research report CASH-99999');
  assert.equal(r.wholeFile, true);
  assert.equal(r.fileUnchanged, true);
  assert.equal(r.signatureValid, true); // ECDSA P-256, as Aadhaar eSign signs
  assert.equal(r.chainValid, true);
  assert.deepEqual(r.chain, ['Test Signer Name', 'Test Sub CA for eKYC', 'CCA India 2022']);
  assert.equal(r.rootTrusted, false);
  assert.equal(SV.signatureGood(r), false);
});

test('a CA that only claims the real CCA India root as issuer fails the chain', async () => {
  const r = await check(fixture('claims-real-cca-root.pdf'));
  assert.equal(r.signatureValid, true);
  assert.equal(r.chainValid, false); // the real CCA root's key did not sign it
  assert.equal(SV.signatureGood(r), false);
});

test('one changed byte in the signed content is caught', async () => {
  const bytes = fixture('lookalike-cca-root.pdf');
  bytes[100] ^= 1;
  const r = await check(bytes);
  assert.equal(r.fileUnchanged, false);
  assert.equal(SV.signatureGood(r), false);
});

test('the same chain passes when its root is the pinned one (pin added in this test only)', async () => {
  const bytes = fixture('lookalike-cca-root.pdf');
  const cms = SV.parseCms(SV.pdfSignatures(bytes)[0].cms);
  const root = cms.certs.find((c) => c.subject['2.5.4.3'] === 'CCA India 2022');
  const fingerprint = [...new Uint8Array(await crypto.subtle.digest('SHA-256', root.der))]
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('');
  SV.CCA_ROOTS[fingerprint] = 'Test root';
  try {
    const r = await check(bytes);
    assert.equal(r.rootTrusted, true);
    assert.equal(SV.signatureGood(r), true);
  } finally {
    delete SV.CCA_ROOTS[fingerprint];
  }
});

test('the embedded CCA roots are the ones pinned', () => {
  assert.deepEqual(Object.values(SV.CCA_ROOTS).sort(), ['CCA India 2022', 'CCA India 2022 SPL']);
});

test('a PDF without a signature has none', () => {
  assert.deepEqual(SV.pdfSignatures(new TextEncoder().encode('%PDF-1.7\n%%EOF')), []);
});
