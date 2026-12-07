/**
 * 迁移前（v0.2.3）性能占比拆解：Satori+resvg 当前管线 / Takumi 适配器。
 * v0.3.0 生产已切 Takumi；本脚本保留用于复盘旧管线成本。
 * 输出 bench/RESULTS-stages.md。
 *
 * 说明：stage 是 warm 平均（3 次预热 + 5 次采样）；chart/最终光栅化包含 PNG 编码。
 */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { render as takumiRender } from 'takumi-js';
import { loadPackage } from '../src/render/pkg.ts';
import { runChartScript } from '../src/render/execute.ts';
import { vueTemplateToHtml } from '../src/render/vue.ts';
import { inlineUnocssStyles } from '../src/render/unocss.ts';
import { extractChartRefs, extractChartSlots, parseTemplate, rootToSatori } from '../src/render/html.ts';
import { loadFonts, defaultFontPaths } from '../src/render/fonts.ts';
import { ensureSvgXmlns, svgIntrinsicSize, svgToPng } from '../src/render/resvg.ts';
import { parseManifest } from '../src/render/manifest.ts';
import satori from 'satori';
import { fonts } from './lib/inputs.ts';
import { prepareTakumi, REAL_TEMPLATES_DIR, templateData } from './lib/real-takumi.ts';

const TEMPLATES = ['0adb4320', 'ojita-depth', 'lp-histogram', 'lp-histogram-panel', 'dump-table'];
const WORK = join(import.meta.dir, '.bench-cache', 'stages-work');

type Stage = Record<string, number>;
const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
const ms = (t: number) => Math.round(t * 10) / 10;

async function filesOf(id: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const name of ['manifest.json', 'template.vue', 'render.js', 'data.json']) {
    try { out[name] = await readFile(join(REAL_TEMPLATES_DIR, id, name), 'utf8'); } catch {}
  }
  return out;
}

function pickSvg(charts: Record<string, string>): string {
  if (charts.main) return charts.main;
  const values = Object.values(charts);
  if (values.length === 1) return values[0];
  throw new Error('无法确定主图');
}

function cropSvgHeight(svg: string, h: number): string {
  return svg
    .replace(/height="[\d.]+"/, `height="${h}"`)
    .replace(/viewBox="0 0 ([\d.]+) ([\d.]+)"/, (_m, w: string) => `viewBox="0 0 ${w} ${h}"`);
}

async function currentChart(id: string, files: Record<string, string>, manifest: any, data: unknown): Promise<Stage> {
  const st: Stage = { io: 0, d3: 0, chartResvg: 0 };
  let t = performance.now();
  const pkg = await loadPackage(files, WORK);
  st.io += performance.now() - t;
  try {
    t = performance.now();
    const charts = await runChartScript({ entryPath: join(pkg.root, 'render.js'), data, manifest, timeoutMs: 15000 });
    st.d3 += performance.now() - t;

    t = performance.now();
    const svg = ensureSvgXmlns(pickSvg(charts));
    const intrinsic = svgIntrinsicSize(svg);
    const dpr = manifest.dpr ?? 2;
    const fontFiles = await defaultFontPaths();
    svgToPng(svg, { width: Math.round(intrinsic.width * dpr), fontFiles });
    st.chartResvg += performance.now() - t;
  } finally {
    t = performance.now();
    await pkg.cleanup();
    st.io += performance.now() - t;
  }
  return st;
}

async function currentVue(id: string, files: Record<string, string>, manifest: any, data: unknown): Promise<Stage> {
  const st: Stage = { io: 0, d3: 0, vue: 0, unocss: 0, parse: 0, chartD3: 0, chartResvg: 0, satori: 0, finalResvg: 0 };
  let t = performance.now();
  const pkg = await loadPackage(files, WORK);
  st.io += performance.now() - t;
  try {
    if (files['render.js']?.trim()) {
      t = performance.now();
      await runChartScript({ entryPath: join(pkg.root, 'render.js'), data, manifest, timeoutMs: 15000 });
      st.d3 += performance.now() - t;
    }

    t = performance.now();
    const ssr = await vueTemplateToHtml(await readFile(join(pkg.root, manifest.template), 'utf8'), data);
    st.vue += performance.now() - t;

    t = performance.now();
    const html = await inlineUnocssStyles(ssr);
    st.unocss += performance.now() - t;

    t = performance.now();
    const root = parseTemplate(html);
    const refs = extractChartRefs(root);
    const slots = extractChartSlots(root);
    st.parse += performance.now() - t;

    // 图表引用（Chart 组件）
    for (const ref of refs) {
      const chartFiles = await filesOf(ref.id);
      const chartManifest = JSON.parse(chartFiles['manifest.json']);
      const chartData = ref.data ?? JSON.parse(chartFiles['data.json']);
      t = performance.now();
      const chartPkg = await loadPackage(chartFiles, WORK);
      try {
        const charts = await runChartScript({ entryPath: join(chartPkg.root, 'render.js'), data: chartData, manifest: chartManifest, timeoutMs: 15000 });
        st.chartD3 += performance.now() - t;
        t = performance.now();
        const svg = ensureSvgXmlns(pickSvg(charts));
        const size = svgIntrinsicSize(svg);
        const w = ref.width ?? size.width, h = ref.height ?? size.height;
        const dpr = chartManifest.dpr ?? 2;
        const fontFiles = await defaultFontPaths();
        const png = svgToPng(svg, { width: Math.round(w * dpr), fontFiles });
        st.chartResvg += performance.now() - t;
        root.querySelector(`[data-chart-key="${ref.key}"]`)?.replaceWith(`<img src="data:image/png;base64,${png.toString('base64')}" width="${w}" height="${h}">`);
      } finally {
        await chartPkg.cleanup();
      }
    }

    if (slots.length) {
      // 5 个模板没有 data-chart 槽位；保留分支说明
    }

    t = performance.now();
    const loaded = await loadFonts(manifest, pkg.root);
    st.io += performance.now() - t;

    t = performance.now();
    const elements = rootToSatori(root, {});
    st.parse += performance.now() - t;

    t = performance.now();
    let contentBottom = 0;
    const auto = manifest.height === 0;
    const opts: Parameters<typeof satori>[1] = {
      width: manifest.width,
      height: auto ? 20000 : manifest.height,
      fonts: loaded as never,
    };
    if (auto) opts.onNodeDetected = (n: any) => { contentBottom = Math.max(contentBottom, n.top + n.height); };
    const svg = await satori((elements.length === 1 ? elements[0] : elements) as never, opts);
    const finalSvg = auto ? cropSvgHeight(svg, Math.max(1, Math.ceil(contentBottom))) : svg;
    st.satori += performance.now() - t;

    t = performance.now();
    svgToPng(finalSvg, { fontFiles: await defaultFontPaths() });
    st.finalResvg += performance.now() - t;
  } finally {
    t = performance.now();
    await pkg.cleanup();
    st.io += performance.now() - t;
  }
  return st;
}

async function takumiStages(id: string, data: unknown): Promise<Stage> {
  const st: Stage = { prepare: 0, render: 0 };
  const t = performance.now();
  const p = await prepareTakumi(id, data);
  st.prepare += performance.now() - t;
  const o: any = { width: p.width, fonts: fonts().takumi, ...(p.height ? { height: p.height } : {}) };
  const t2 = performance.now();
  await takumiRender(p.html, o);
  st.render += performance.now() - t2;
  return st;
}

const rows: Array<{ template: string; engine: string; total: number; stages: Stage }> = [];

for (const id of TEMPLATES) {
  const files = await filesOf(id);
  const manifest = parseManifest(JSON.parse(files['manifest.json']), files);
  const data = await templateData(id);
  const kind = manifest.kind;

  const curStages: Stage[] = [];
  const takStages: Stage[] = [];
  for (let i = 0; i < 3; i++) {
    curStages.push(kind === 'chart' ? await currentChart(id, files, manifest, data) : await currentVue(id, files, manifest, data));
    takStages.push(await takumiStages(id, data));
  }
  curStages.length = 0; takStages.length = 0;
  for (let i = 0; i < 5; i++) {
    curStages.push(kind === 'chart' ? await currentChart(id, files, manifest, data) : await currentVue(id, files, manifest, data));
    takStages.push(await takumiStages(id, data));
  }

  const merge = (arr: Stage[]): Stage => {
    const keys = [...new Set(arr.flatMap((s) => Object.keys(s)))];
    const out: Stage = {};
    for (const k of keys) out[k] = avg(arr.map((s) => s[k] ?? 0));
    return out;
  };
  const cur = merge(curStages);
  const tak = merge(takStages);
  rows.push({ template: id, engine: 'current', total: Object.values(cur).reduce((a, b) => a + b, 0), stages: cur });
  rows.push({ template: id, engine: 'takumi', total: Object.values(tak).reduce((a, b) => a + b, 0), stages: tak });
  console.log(id, 'current', ms(Object.values(cur).reduce((a, b) => a + b, 0)), cur, 'takumi', ms(Object.values(tak).reduce((a, b) => a + b, 0)), tak);
}

await writeFile(join(import.meta.dir, 'RESULTS-stages.json'), JSON.stringify(rows, null, 2));

const allKeys = [...new Set(rows.flatMap((r) => Object.keys(r.stages)))];
const lines: string[] = [];
lines.push('# 性能占比拆解（真实模板）');
lines.push('');
lines.push('- 环境：Bun / macOS x64 / 16 核');
lines.push('- 每项：3 次预热 + 5 次采样平均；stage 包含其内部 IO/PNG 编码');
lines.push('- 当前管线：Vue SSR + unocss + Satori + resvg；Takumi：同一 HTML/图表 SVG');
lines.push('');
lines.push('## 明细（ms）');
lines.push('');
lines.push(`| 模板 | 引擎 | ${allKeys.join(' | ')} | 合计 |`);
lines.push(`|---|---|${allKeys.map(() => '---:').join('|')}|---:|`);
for (const r of rows) {
  lines.push(`| ${r.template} | ${r.engine} | ${allKeys.map((k) => ms(r.stages[k] ?? 0)).join(' | ')} | ${ms(r.total)} |`);
}
lines.push('');
lines.push('## 占比（%）');
lines.push('');
for (const r of rows) {
  const parts = allKeys
    .filter((k) => (r.stages[k] ?? 0) > 0.05)
    .sort((a, b) => (r.stages[b] ?? 0) - (r.stages[a] ?? 0))
    .map((k) => `${k} ${((r.stages[k] / r.total) * 100).toFixed(1)}%`);
  lines.push(`- **${r.template} / ${r.engine}**（${ms(r.total)}ms）：${parts.join(' · ')}`);
}
lines.push('');
await writeFile(join(import.meta.dir, 'RESULTS-stages.md'), lines.join('\n'));
console.log(lines.join('\n'));
