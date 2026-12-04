// Where the Aadhaar eSign box goes: always fully on the page, at the bottom right a reader sees.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SIGN_BOX, signPositions, signSpot } from '../supabase/functions/_shared/sign-spot.ts';

const page = (width, height, rotation = 0, x = 0, y = 0) => ({ x, y, width, height, rotation });
const inside = (p, spot) =>
  spot.x >= p.x && spot.y >= p.y && spot.x + SIGN_BOX.width <= p.x + p.width && spot.y + SIGN_BOX.height <= p.y + p.height;

test('the box sits inside the bottom right of any page size', () => {
  // The uploaded Cash report of 6 Nov 2026 (510 × 660): the old fixed x 560 was off the page.
  assert.deepEqual(signSpot(page(510, 660)), { x: 336, y: 24 });
  assert.deepEqual(signSpot(page(595.28, 841.89)), { x: 421, y: 24 }); // A4 portrait
  assert.deepEqual(signSpot(page(841.89, 595.28)), { x: 668, y: 24 }); // A4 landscape (Multi PDFs)
  assert.deepEqual(signSpot(page(612, 792)), { x: 438, y: 24 }); // US Letter
  for (const p of [page(510, 660), page(595.28, 841.89), page(841.89, 595.28), page(612, 792)])
    assert.ok(inside(p, signSpot(p)));
});

test('a page box that does not start at 0,0 is respected', () => {
  const p = page(595, 842, 0, 30, 50);
  assert.deepEqual(signSpot(p), { x: 451, y: 74 });
  assert.ok(inside(p, signSpot(p)));
});

test('rotated pages get the corner that shows as bottom right, still fully on the page', () => {
  assert.deepEqual(signSpot(page(595, 842, 90)), { x: 421, y: 758 });
  assert.deepEqual(signSpot(page(595, 842, 180)), { x: 24, y: 758 });
  assert.deepEqual(signSpot(page(595, 842, 270)), { x: 24, y: 24 });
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
  assert.deepEqual(signPositions(pages, 'last'), { 3: [{ x: 336, y: 24 }] });
  assert.deepEqual(Object.keys(signPositions(pages, 'all')), ['1', '2', '3']);
  assert.deepEqual(signPositions(pages, 'all')[2], [{ x: 668, y: 24 }]);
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
