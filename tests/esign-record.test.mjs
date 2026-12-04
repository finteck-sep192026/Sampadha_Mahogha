// What is kept from FinAnalyz after a signing: the NSDL transaction number, the file name, and the
// full replies without any temporary download key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fileNameFromUrl,
  nsdlTransactionFrom,
  providerRecord,
  sanitiseReply,
} from '../supabase/functions/_shared/esign-record.ts';

const LINK =
  'https://files.example.com/esign/surepass_hRgy0XA_nsdl_8601771801624725570.pdf?X-Amz-Signature=secret&X-Amz-Expires=600';

test('the NSDL transaction number is read from the signed file name', () => {
  assert.equal(fileNameFromUrl(LINK), 'surepass_hRgy0XA_nsdl_8601771801624725570.pdf');
  assert.equal(nsdlTransactionFrom('surepass_hRgy0XA_nsdl_8601771801624725570'), '8601771801624725570');
  assert.equal(nsdlTransactionFrom('signed.pdf', null, undefined), null);
  assert.equal(fileNameFromUrl('not a link'), null);
});

test('links lose their temporary key; everything else is kept', () => {
  const kept = sanitiseReply({ url: LINK, completed: true, nested: { list: [LINK, 3] }, nsdl_error: null });
  assert.deepEqual(kept, {
    url: 'https://files.example.com/esign/surepass_hRgy0XA_nsdl_8601771801624725570.pdf',
    completed: true,
    nested: { list: ['https://files.example.com/esign/surepass_hRgy0XA_nsdl_8601771801624725570.pdf', 3] },
    nsdl_error: null,
  });
  assert.ok(!JSON.stringify(kept).includes('secret'));
});

test('a finished signing gives the full record', () => {
  const status = { status: 'esign_completed', completed: true, esign_error: false, extra: 'anything FinAnalyz adds' };
  const record = providerRecord(status, { url: LINK, message: 'ok' });
  assert.equal(record.nsdl_transaction, '8601771801624725570');
  assert.equal(record.provider_file_name, 'surepass_hRgy0XA_nsdl_8601771801624725570.pdf');
  assert.equal(record.provider_reply.status.extra, 'anything FinAnalyz adds');
  assert.equal(record.provider_reply.download.message, 'ok');
  assert.ok(!JSON.stringify(record).includes('X-Amz'));
});

test('an oversized reply is cut down rather than stored whole', () => {
  const big = Object.fromEntries(Array.from({ length: 30 }, (_, i) => ['k' + i, 'x'.repeat(1500)]));
  const record = providerRecord({ completed: true }, { url: LINK, big });
  assert.equal(record.provider_reply.note, 'reply too long to keep in full');
  assert.equal(record.nsdl_transaction, '8601771801624725570');
});
