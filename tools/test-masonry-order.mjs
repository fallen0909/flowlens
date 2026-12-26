import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const core = fs.readFileSync(new URL("../src/core/flowlens-core.js", import.meta.url), "utf8");
const state = { mediaRatioByImage: new Map() };
let columns, gap;
const context = vm.createContext({
  state, window: {innerHeight: 1080}, ensureMasonryColumns: () => columns,
  masonryGap: () => gap, keyForUrl: url => url
});
for (const name of ["appendTilesToMasonry", "shortestColumnIndex", "estimatedTileHeight", "columnHeight"]) {
  const fn = core.match(new RegExp("  function " + name + "\\([^]*?\\n  \\}"));
  assert(fn, name);
  vm.runInContext(fn[0], context);
}
assert.equal(context.shortestColumnIndex([600, 580, 570], 40), 0);
assert.equal(context.shortestColumnIndex([900, 620, 600], 40), 1);
assert.equal(context.shortestColumnIndex([900, 720, 600], 40), 2);
assert.equal(context.shortestColumnIndex([100, 0, 0], 150), 1);

function layout(count, sizes, batchSize, hideEvery = 0) {
  const width = count < 4 ? 123 : 314;
  gap = count < 4 ? 4 : 10;
  columns = Array.from({length: count}, () => ({
    clientWidth: width, children: [], appendChild(tile) { this.children.push(tile); }
  }));
  state.masonryColumnHeights = columns.map(() => 0);
  const tiles = sizes.map((height, i) => {
    const url = "https://example.test/" + i + ".jpg";
    state.mediaRatioByImage.set(url, 900 / height);
    return { dataset: { index: String(i), url }, hidden: !!hideEvery && i % hideEvery === 0,
      style: {}, querySelector: () => null };
  });
  for (let i = 0; i < tiles.length; i += batchSize) {
    context.appendTilesToMasonry(tiles.slice(i, i + batchSize));
    // A deferred layout between batches must not introduce rounding drift.
    const measured = columns.map(column => context.columnHeight(column));
    assert.deepEqual(measured, Array.from(state.masonryColumnHeights));
    state.masonryColumnHeights = measured;
  }
  assert.equal(new Set(columns.flatMap(c => c.children)).size, tiles.length);
  const placements = [];
  columns.forEach((column, x) => {
    let y = 0, last = -1;
    for (const tile of column.children) {
      const i = Number(tile.dataset.index);
      assert(i > last);
      last = i;
      assert.equal(tile.dataset.url, "https://example.test/" + i + ".jpg");
      if (tile.hidden) continue;
      const height = Math.max(96, Math.min(width * sizes[i] / 900, 1080 * .82));
      assert(Math.abs(parseFloat(tile.style.containIntrinsicHeight) - height) < .001);
      assert.equal(tile.style.height, undefined);
      placements.push({ i, x, y, height });
      y += height + gap;
    }
    assert(Math.abs(y - state.masonryColumnHeights[x]) < .001);
  });
  return placements.sort((a, b) => a.i - b.i);
}
const near = Array.from({length: 144}, (_, i) => 1200 + [6, 4, 2, 0, -2][i % 5]);
const placed = layout(5, near, 11);
assert.deepEqual(placed.slice(70, 75).map(tile => tile.x), [0, 1, 2, 3, 4]);
assert.deepEqual(placed, layout(5, near, 144));
console.log("PASS 71-75 read left to right with slightly uneven columns, independent of batch boundaries");

const mixed = Array.from({length: 250}, (_, i) => [510, 1200, 1680, 1900, 610, 850, 1200][i % 7]);
for (let count = 2; count <= 8; count++) {
  const positions = layout(count, mixed, 9, 7);
  const heights = Array(count).fill(0);
  for (const tile of positions) {
    // Only a close height tie may take precedence over the lowest column.
    assert(tile.y - Math.min(...heights) <= tile.height / 2 + .001);
    heights[tile.x] += tile.height + gap;
  }
  assert.deepEqual(positions, layout(count, mixed, 250, 7));
}
console.log("PASS 2-8 columns, mixed ratios, no spacer height, hidden tiles skipped, original indices and URLs retained");
