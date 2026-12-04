// Where the Aadhaar eSign box goes: always fully on the page, at the bottom centre a reader sees.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SIGN_BOX, signPositions, signSpot } from '../supabase/functions/_shared/sign-spot.ts';

const page = (width, height, rotation = 0, x = 0, y = 0) => ({ x, y, width, height, rotation });
const inside = (p, spot) =>
  spot.x >= p.x && spot.y >= p.y && spot.x + SIGN_BOX.width <= p.x + p.width && spot.y + SIGN_BOX.height <= p.y + p.height;

test('the box sits at the bottom centre of any page size', () => {
  // The uploaded Cash report of 6 Nov 2026 (510 × 660): the old fixed x 560 was off the page.
  assert.deepEqual(signSpot(page(510, 660)), { x: 180, y: 24 });
  assert.deepEqual(signSpot(page(595.28, 841.89)), { x: 223, y: 24 }); // A4 portrait
  assert.deepEqual(signSpot(page(841.89, 595.28)), { x: 346, y: 24 }); // A4 landscape (Multi PDFs)
  assert.deepEqual(signSpot(page(612, 792)), { x: 231, y: 24 }); // US Letter
  for (const p of [page(510, 660), page(595.28, 841.89), page(841.89, 595.28), page(612, 792)])
    assert.ok(inside(p, signSpot(p)));
});

test('a page box that does not start at 0,0 is respected', () => {
  const p = page(595, 842, 0, 30, 50);
  assert.deepEqual(signSpot(p), { x: 253, y: 74 });
  assert.ok(inside(p, signSpot(p)));
});

test('rotated pages get what shows as the bottom centre, still fully on the page', () => {
  assert.deepEqual(signSpot(page(595, 842, 90)), { x: 421, y: 391 });
  assert.deepEqual(signSpot(page(595, 842, 180)), { x: 223, y: 758 });
  assert.deepEqual(signSpot(page(595, 842, 270)), { x: 24, y: 391 });
  assert.deepEqual(signSpot(page(595, 842, -90)), signSpot(page(595, 842, 270)));
  for (const r of [90, 180, 270]) assert.ok(inside(page(595, 842, r), signSpot(page(595, 842, r))));
});

test('a page smaller than the box with margins still keeps the box on it', () => {
  const p = page(170, 70);
  assert.deepEqual(signSpot(p), { x: 10, y: 5 });
  assert.ok(inside(p, signSpot(p)));
});

test('last page only, or every page, numbered from 1', () => {
  const pages = [page(595, 842), page(842, 595), page(510, 660)];
  assert.deepEqual(signPositions(pages, 'last'), { 3: [{ x: 180, y: 24 }] });
  assert.deepEqual(Object.keys(signPositions(pages, 'all')), ['1', '2', '3']);
  assert.deepEqual(signPositions(pages, 'all')[2], [{ x: 346, y: 24 }]);
});

test('the verify line starts at the bottom left a reader sees, clear of the signature box', async () => {
  const { stampSpot } = await import('../supabase/functions/_shared/sign-spot.ts');
  assert.deepEqual(stampSpot(page(510, 660)), { x: 24, y: 10, rotate: 0 });
  assert.deepEqual(stampSpot(page(595, 842, 0, 30, 50)), { x: 54, y: 60, rotate: 0 });
  assert.deepEqual(stampSpot(page(595, 842, 90)), { x: 585, y: 24, rotate: 90 });
  assert.deepEqual(stampSpot(page(595, 842, 180)), { x: 571, y: 832, rotate: 180 });
  assert.deepEqual(stampSpot(page(595, 842, 270)), { x: 10, y: 818, rotate: 270 });
  // Unrotated: the line runs along the bottom, below the signature box's lower edge (y 24).
  assert.ok(stampSpot(page(510, 660)).y < signSpot(page(510, 660)).y);
});

test('the box width follows its longest line, as FinAnalyz draws it', async () => {
  const { signBoxWidth } = await import('../supabase/functions/_shared/sign-spot.ts');
  assert.equal(signBoxWidth([141.7, 109, 138.6]), 150); // CASH-27229: real box 150 wide
  assert.equal(signBoxWidth([141.7, 109, 170.4]), 180); // CASH-27239: real box 180 wide
  assert.equal(signBoxWidth([141.7, 109, 295.9]), 300); // with the Aadhaar name in the reason
  assert.equal(signBoxWidth([20]), 150);
});

test('a wider box still ends inside the page', () => {
  const a4 = page(595, 842);
  assert.deepEqual(signSpot(a4, 300), { x: 148, y: 24 });
  assert.ok(signSpot(a4, 300).x + 300 <= 595 - 24);
  assert.deepEqual(signPositions([a4], 'last', 180), { 1: [{ x: 208, y: 24 }] });
});
