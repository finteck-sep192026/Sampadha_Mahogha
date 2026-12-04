// Where the Aadhaar eSign box goes on a page. The FinAnalyz gateway draws a 150 × 60 pt box with
// its bottom-left corner at the { x, y } it is given, in the page's own PDF coordinates (seen on
// signed reports of 6 Nov 2026: x 560, y 40 → Rect [560 40 710 100]). A fixed x 560 only fits
// pages wider than 710 pt: on a 510 pt wide uploaded report the box was drawn off the page.
// This places it inside the bottom-right corner of the page as a reader sees it, whatever its
// size, offset or rotation. Pure: no Deno or npm imports, so the tests run it in Node.

export const SIGN_BOX = { width: 150, height: 60 };
export const SIGN_MARGIN = 24;

export type PageBox = { x: number; y: number; width: number; height: number; rotation: number };
export type Spot = { x: number; y: number };

// Bottom-left corner of the box, in the page's unrotated coordinates.
export function signSpot(page: PageBox): Spot {
  const { width: bw, height: bh } = SIGN_BOX;
  const rotation = (((Math.round(page.rotation / 90) * 90) % 360) + 360) % 360;
  // Keep the box on the page even when the page is smaller than box + margins.
  const fit = (start: number, size: number, box: number, fromEnd: boolean) => {
    const margin = Math.max(0, Math.min(SIGN_MARGIN, (size - box) / 2));
    return Math.round(fromEnd ? start + size - box - margin : start + margin);
  };
  // The corner a reader sees as bottom right, for each /Rotate (clockwise).
  if (rotation === 90) return { x: fit(page.x, page.width, bw, true), y: fit(page.y, page.height, bh, true) };
  if (rotation === 180) return { x: fit(page.x, page.width, bw, false), y: fit(page.y, page.height, bh, true) };
  if (rotation === 270) return { x: fit(page.x, page.width, bw, false), y: fit(page.y, page.height, bh, false) };
  return { x: fit(page.x, page.width, bw, true), y: fit(page.y, page.height, bh, false) };
}

// Where the "Verify at …" line starts: the bottom left a reader sees, 24 pt in and 10 pt up, and
// the counter-clockwise rotation that keeps the text upright on a rotated page.
export function stampSpot(page: PageBox): { x: number; y: number; rotate: number } {
  const rotation = (((Math.round(page.rotation / 90) * 90) % 360) + 360) % 360;
  const u = SIGN_MARGIN,
    v = 10; // across and up, as the reader sees the page
  const { x: x0, y: y0, width: w, height: h } = page;
  if (rotation === 90) return { x: x0 + w - v, y: y0 + u, rotate: 90 };
  if (rotation === 180) return { x: x0 + w - u, y: y0 + h - v, rotate: 180 };
  if (rotation === 270) return { x: x0 + v, y: y0 + h - u, rotate: 270 };
  return { x: x0 + u, y: y0 + v, rotate: 0 };
}

// { pageNumber: [spot] } for the gateway: the last page, or every page.
export function signPositions(pages: PageBox[], which: 'last' | 'all'): Record<number, Spot[]> {
  const positions: Record<number, Spot[]> = {};
  pages.forEach((page, i) => {
    if (which === 'all' || i === pages.length - 1) positions[i + 1] = [signSpot(page)];
  });
  return positions;
}
