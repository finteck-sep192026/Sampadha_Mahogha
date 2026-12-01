// KYC record: when a client's set of documents counts as complete.
import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load.mjs';

const site = load('kyc-record.js');
const state = (docs) => JSON.parse(JSON.stringify(site.get('kycRequiredState')(docs)));
const complete = site.get('kycComplete');
const doc = (kind, status) => ({ kind, status });

test('with nothing uploaded every required document is missing', () => {
  assert.deepEqual(state([]), [
    ['PAN card', 'Missing'],
    ['Address proof', 'Missing'],
    ['Bank proof', 'Missing'],
  ]);
  assert.equal(complete([]), false);
});

test('a record is complete only when each required document is verified', () => {
  const docs = [doc('PAN card', 'Verified'), doc('Address proof', 'Verified'), doc('Bank proof', 'Submitted')];
  assert.equal(complete(docs), false);
  assert.equal(complete([...docs, doc('Bank proof', 'Verified')]), true);
});

test('a verified copy counts even if an earlier copy was rejected', () => {
  assert.deepEqual(state([doc('PAN card', 'Rejected'), doc('PAN card', 'Verified')])[0], ['PAN card', 'Verified']);
});

test('a new upload after a rejection shows as waiting, not rejected', () => {
  assert.deepEqual(state([doc('PAN card', 'Rejected'), doc('PAN card', 'Submitted')])[0], ['PAN card', 'Submitted']);
  assert.deepEqual(state([doc('PAN card', 'Rejected')])[0], ['PAN card', 'Rejected']);
});

test('optional documents do not make a record complete', () => {
  assert.equal(complete([doc('Photograph', 'Verified'), doc('Signature', 'Verified'), doc('Other', 'Verified')]), false);
});
