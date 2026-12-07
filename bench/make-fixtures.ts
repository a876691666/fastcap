/**
 * 生成 benchmark 用的图表 SVG 夹具（与 examples/bar-chart 的 render.js 输出一致）。
 * 运行：cd bench && bun make-fixtures.ts
 */
import { parseHTML } from 'linkedom';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const { document } = parseHTML('<!doctype html><html><body></body></html>');
(globalThis as Record<string, unknown>).document = document;

const mod = (await import(pathToFileURL(join(import.meta.dir, '..', 'examples', 'bar-chart', 'render.js')).href)) as {
  default: (ctx: { data: unknown }) => Promise<Record<string, string>>;
};
const charts = await mod.default({ data: { values: [12, 19, 8, 15, 22, 30, 27, 35, 40, 38, 45, 52] } });
let svg = charts.revenue;
if (!/xmlns=/.test(svg.slice(0, 300))) svg = svg.replace(/^<svg/, '<svg xmlns="http://www.w3.org/2000/svg"');
writeFileSync(join(import.meta.dir, 'fixtures', 'bar-chart.svg'), svg);
console.log(`wrote bar-chart.svg (${(svg.length / 1024).toFixed(1)}KB, ${(svg.match(/<text/g) || []).length} text nodes)`);
