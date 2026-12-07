/**
 * 真实模板回归测试：用 eve-mission-rust 的 5 个 render-templates 作为 fastcap 的输入，
 * 覆盖 Vue / chart / Vue+<Chart> 三种模板形态，以及空数据、长文本、极端值、auto-height、
 * SVG 输出、缓存、stages 等场景。
 *
 * 模板来源：eve-mission-rust @ 72c7844 `render-templates/`（已复制到 test/fixtures）。
 * 运行：bun test/real-templates.ts
 */
import { mkdir, mkdtemp, readFile, rm, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from '../src/index';

const fixtureDir = join(import.meta.dir, 'fixtures', 'real-templates');
const baseDir = join(import.meta.dir, 'tmp-real-templates');
await mkdir(baseDir, { recursive: true });
const workdir = await mkdtemp(join(baseDir, 'real-'));
const templatesDir = join(workdir, 'templates');
await mkdir(templatesDir, { recursive: true });
process.env.TEMPLATES_DIR = templatesDir;

/** 把 fixture 模板原样安装到临时 TEMPLATES_DIR */
async function installFixtures(): Promise<string[]> {
  const ids = (await readdir(fixtureDir, { withFileTypes: true }))
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  for (const id of ids) {
    const dest = join(templatesDir, id);
    await mkdir(dest, { recursive: true });
    for (const name of await readdir(join(fixtureDir, id))) {
      const buf = await readFile(join(fixtureDir, id, name));
      await writeFile(join(dest, name), buf);
    }
  }
  return ids;
}

const server = createServer({ port: 0, workdirBase: join(workdir, '.cache') });
const base = `http://127.0.0.1:${server.port}`;

let failures = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) console.log(`  ✓ ${name}`);
  else {
    failures++;
    console.log(`  ✗ ${name}`, extra ?? '');
  }
}

interface RenderResult {
  status: number;
  ct: string;
  cache: string;
  buf: Buffer;
  json?: any;
}

async function render(id: string, data: unknown, options?: unknown): Promise<RenderResult> {
  const res = await fetch(`${base}/api/templates/${id}/render`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ data, options }),
  });
  const ct = res.headers.get('content-type') ?? '';
  const cache = res.headers.get('x-cache') ?? '';
  if (ct.includes('json')) {
    return { status: res.status, ct, cache, buf: Buffer.alloc(0), json: await res.json() };
  }
  return { status: res.status, ct, cache, buf: Buffer.from(await res.arrayBuffer()) };
}

async function stages(id: string, data: unknown): Promise<any> {
  const res = await fetch(`${base}/api/templates/${id}/stages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ data }),
  });
  return res.json() as Promise<any>;
}

function pngSize(buf: Buffer): { width: number; height: number } {
  if (buf.length < 24) return { width: 0, height: 0 };
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function isPng(buf: Buffer): boolean {
  return buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
}

async function loadDefault(id: string): Promise<any> {
  return JSON.parse(await readFile(join(fixtureDir, id, 'data.json'), 'utf8'));
}

function clone<T>(v: T): T {
  return structuredClone(v);
}

async function main() {
  const ids = await installFixtures();
  console.log('installed templates:', ids.join(', '));
  check('5 个真实模板已安装', ids.length === 5 && ids.includes('0adb4320') && ids.includes('dump-table'), ids);

  const list = (await fetch(`${base}/api/templates`).then((r) => r.json())) as any;
  check('模板列表包含 5 个真实模板', list.list?.length === 5 && list.list.every((t: any) => ids.includes(t.id)), list.list);

  // ================= 0adb4320: Vue + 可选 render.js，width=120 / auto-height =================
  {
    const d = await loadDefault('0adb4320');
    const baseRes = await render('0adb4320', d);
    const baseSize = pngSize(baseRes.buf);
    check('0adb4320 默认数据 → 200 PNG', baseRes.status === 200 && isPng(baseRes.buf), baseRes.status);
    check('0adb4320 宽度=120（manifest）', baseSize.width === 120, baseSize);
    check('0adb4320 auto-height > 0', baseSize.height > 0, baseSize);

    const onlyBoss = await render('0adb4320', { title: '只剩老板', groups: [d.groups[0]] });
    check('0adb4320 单 group 渲染 → 200', onlyBoss.status === 200 && isPng(onlyBoss.buf), onlyBoss.status);
    check('0adb4320 单 group 高度小于默认（auto-height）', pngSize(onlyBoss.buf).height < baseSize.height, {
      single: pngSize(onlyBoss.buf).height,
      base: baseSize.height,
    });

    const empty = await render('0adb4320', { title: '空', groups: [] });
    check('0adb4320 空 groups → 200 PNG', empty.status === 200 && isPng(empty.buf), empty.status);
    check('0adb4320 空 groups 高度 ≤ 单 group', pngSize(empty.buf).height <= pngSize(onlyBoss.buf).height, pngSize(empty.buf));

    const long = await render('0adb4320', {
      title: '很长的标题'.repeat(6),
      groups: [
        {
          name: '老板 · 我发布的 · 超长分组名称'.repeat(2),
          color: '#0B5CD6',
          list: [
            { label: '一个非常非常长的状态标签'.repeat(3), value: '12345678901234567890 ISK'.repeat(3), color: '#C74406', width: 100 },
            { label: '宽度为零', value: '0', color: '#237A3C', width: 0 },
          ],
        },
      ],
    });
    check('0adb4320 长文本/宽度 0/100 → 200 PNG', long.status === 200 && isPng(long.buf), long.status);
    check('0adb4320 文本变化会改变输出', !long.buf.equals(empty.buf) && long.buf.length !== empty.buf.length, { long: long.buf.length, empty: empty.buf.length });

    const wide = await render('0adb4320', d, { width: 240 });
    check('0adb4320 options.width=240 覆盖 manifest', pngSize(wide.buf).width === 240, pngSize(wide.buf));

    const svg = await render('0adb4320', d, { format: 'svg' });
    const svgText = svg.buf.toString('utf8');
    check('0adb4320 format=svg → image/svg+xml', svg.status === 200 && svg.ct.includes('image/svg+xml') && svgText.startsWith('<svg'), svg.ct);
    check('0adb4320 SVG 宽度=120', /width="120"/.test(svgText.slice(0, 300)), svgText.slice(0, 120));

    const st = await stages('0adb4320', d);
    check('0adb4320 stages → HTML/SVG/字体', st.ok === true && st.stages?.html?.includes('老板') && st.stages?.svg?.startsWith('<svg') && st.stages?.fonts?.length > 0, {
      html: st.stages?.html?.slice(0, 80),
    });

    const cacheData = { title: `cache-${Date.now()}`, groups: [] };
    const c1 = await render('0adb4320', cacheData);
    const c2 = await render('0adb4320', cacheData);
    check('0adb4320 相同 data 二次请求命中缓存', c1.cache === 'MISS' && c2.cache === 'HIT', { c1: c1.cache, c2: c2.cache });
    const c3 = await render('0adb4320', { ...cacheData, title: `${cacheData.title}-x` });
    check('0adb4320 data 变化缓存失效', c3.cache === 'MISS', c3.cache);
  }

  // ================= ojita-depth: chart + d3，width=0 自适应，dpr=2 =================
  {
    const d = await loadDefault('ojita-depth');
    const baseRes = await render('ojita-depth', d);
    const baseSize = pngSize(baseRes.buf);
    check('ojita-depth 默认数据 → 200 PNG', baseRes.status === 200 && isPng(baseRes.buf), baseRes.status);
    check('ojita-depth 宽度=560×dpr2=1120', baseSize.width === 1120, baseSize);
    check('ojita-depth 高度 > 0', baseSize.height > 0, baseSize);

    const empty = await render('ojita-depth', {
      title: '空盘口',
      name_en: 'Empty Book',
      best_buy: null,
      best_sell: null,
      mid_price: null,
      spread_pct: null,
      bins: [],
      alternatives: [],
      buy: { orders: 0, volume: 0, value: 0 },
      sell: { orders: 0, volume: 0, value: 0 },
    });
    check('ojita-depth 空 bins/alternatives → 200 PNG', empty.status === 200 && isPng(empty.buf), empty.status);
    check('ojita-depth 空数据高度小于默认', pngSize(empty.buf).height < baseSize.height, { empty: pngSize(empty.buf).height, base: baseSize.height });

    const manyBins = Array.from({ length: 40 }, (_, i) => ({
      side: i % 2 ? 'buy' : 'sell',
      lo: 100_000_000 - i * 5_000_000,
      hi: 105_000_000 - i * 5_000_000,
      qty: (i + 1) * 17,
      value: (i + 1) * 987_654_321,
    }));
    const deep = await render('ojita-depth', {
      ...d,
      bins: manyBins,
      alternatives: Array.from({ length: 8 }, (_, i) => ({ name: `候选物品 ${i + 1}`, name_en: `Candidate ${i + 1}` })),
      alt_total: 9,
    });
    check('ojita-depth 40 档 + 8 候选 → 200 PNG', deep.status === 200 && isPng(deep.buf), deep.status);
    check('ojita-depth 档位更多 → 高度更大', pngSize(deep.buf).height > baseSize.height, { deep: pngSize(deep.buf).height, base: baseSize.height });

    const extreme = await render('ojita-depth', {
      ...d,
      title: '极端数值 / Extreme Numbers',
      name_en: 'A'.repeat(120),
      best_buy: 1,
      best_sell: 999_999_999_999,
      mid_price: 500_000_000_000,
      spread_pct: 1234567.89,
      step: 0.0001,
      bins: [
        { side: 'sell', lo: 0.0001, hi: 0.0002, qty: 1, value: 1 },
        { side: 'buy', lo: 999_999_999_999, hi: 1_000_000_000_000, qty: 1_000_000_000, value: 1e15 },
      ],
    });
    check('ojita-depth 极端数值/长英文名 → 200 PNG', extreme.status === 200 && isPng(extreme.buf), extreme.status);

    const missing = await render('ojita-depth', { title: '只有标题' });
    check('ojita-depth 缺省可选字段 → 200 PNG', missing.status === 200 && isPng(missing.buf), missing.status);

    const st = await stages('ojita-depth', d);
    check('ojita-depth stages → SVG + 尺寸', st.ok === true && st.stages?.svg?.startsWith('<svg') && st.stages?.width > 0, {
      w: st.stages?.width,
      h: st.stages?.height,
    });
  }

  // ================= lp-histogram: chart + d3，width=640，dpr=2 =================
  {
    const d = await loadDefault('lp-histogram');
    const baseRes = await render('lp-histogram', d);
    const baseSize = pngSize(baseRes.buf);
    check('lp-histogram 默认数据 → 200 PNG', baseRes.status === 200 && isPng(baseRes.buf), baseRes.status);
    check('lp-histogram 宽度=640×dpr2=1280', baseSize.width === 1280, baseSize);

    const empty = await render('lp-histogram', { title: '空区间', buckets: [], step: 100, acq: 100 });
    check('lp-histogram 空 buckets → 200 PNG', empty.status === 200 && isPng(empty.buf), empty.status);
    check('lp-histogram 空 buckets 高度小于默认', pngSize(empty.buf).height < baseSize.height, { empty: pngSize(empty.buf).height, base: baseSize.height });

    const many = await render('lp-histogram', {
      ...d,
      buckets: Array.from({ length: 40 }, (_, i) => ({
        lo: 4000 - i * 100,
        hi: 4100 - i * 100,
        lp: 10_000 + i * 20_000,
        profit: (i % 5 === 0 ? -1 : 1) * (i + 1) * 1_000_000,
      })),
    });
    check('lp-histogram 40 个区间 → 200 PNG', many.status === 200 && isPng(many.buf), many.status);
    check('lp-histogram 区间更多 → 高度更大', pngSize(many.buf).height > baseSize.height, { many: pngSize(many.buf).height, base: baseSize.height });

    const negNoAcq = await render('lp-histogram', {
      title: '全负利润 / acq=0',
      step: 50,
      acq: 0,
      buckets: [
        { lo: 300, hi: 350, lp: 1000, profit: -500 },
        { lo: 250, hi: 300, lp: 2000, profit: -900 },
      ],
    });
    check('lp-histogram 全负利润/acq=0 → 200 PNG', negNoAcq.status === 200 && isPng(negNoAcq.buf), negNoAcq.status);
  }

  // ================= lp-histogram-panel: Vue + <Chart id="lp-histogram"> =================
  {
    const d = await loadDefault('lp-histogram-panel');
    const baseRes = await render('lp-histogram-panel', d);
    const baseSize = pngSize(baseRes.buf);
    check('lp-histogram-panel 默认数据 → 200 PNG', baseRes.status === 200 && isPng(baseRes.buf), baseRes.status);
    check('lp-histogram-panel 宽度=672（manifest）', baseSize.width === 672, baseSize);

    const noCorp = await render('lp-histogram-panel', { title: d.title, chart: d.chart });
    check('lp-histogram-panel 无 corp/faction → 200 PNG', noCorp.status === 200 && isPng(noCorp.buf), noCorp.status);
    check('lp-histogram-panel 无 corp 行高度更小', pngSize(noCorp.buf).height < baseSize.height, {
      noCorp: pngSize(noCorp.buf).height,
      base: baseSize.height,
    });

    const acq0 = await render('lp-histogram-panel', { ...d, chart: { ...d.chart, acq: 0 } });
    check('lp-histogram-panel chart.acq=0 → 200 PNG', acq0.status === 200 && isPng(acq0.buf), acq0.status);
    check('lp-histogram-panel acq=0 图例/图表变化', !acq0.buf.equals(baseRes.buf), { base: baseRes.buf.length, acq0: acq0.buf.length });

    const emptyChart = await render('lp-histogram-panel', { ...d, chart: { ...d.chart, buckets: [] } });
    check('lp-histogram-panel 空 buckets → 200 PNG', emptyChart.status === 200 && isPng(emptyChart.buf), emptyChart.status);
    check('lp-histogram-panel 空图表高度更小', pngSize(emptyChart.buf).height < baseSize.height, {
      empty: pngSize(emptyChart.buf).height,
      base: baseSize.height,
    });

    const missingChart = await render('lp-histogram-panel', { title: '没有 chart 字段' });
    check('lp-histogram-panel 缺 chart → 200 PNG（空图）', missingChart.status === 200 && isPng(missingChart.buf), missingChart.status);

    const longNames = await render('lp-histogram-panel', {
      ...d,
      faction: '一个非常长的势力名称'.repeat(4),
      corp: '一个非常长的军团名称'.repeat(4),
    });
    check('lp-histogram-panel 长势力/军团名 → 200 PNG', longNames.status === 200 && isPng(longNames.buf), longNames.status);

    const st = await stages('lp-histogram-panel', d);
    const stageHtml = st.stages?.html ?? '';
    check('lp-histogram-panel stages HTML 注入图表 <img>', st.ok === true && stageHtml.includes('<img') && stageHtml.includes('data:image') && !stageHtml.includes('data-chart-ref'), stageHtml.slice(0, 120));
    check('lp-histogram-panel stages SVG/尺寸', st.stages?.svg?.startsWith('<svg') && st.stages?.width === 672, { w: st.stages?.width });
  }

  // ================= dump-table: Vue 宽表，auto-height =================
  {
    const d = await loadDefault('dump-table');
    const baseRes = await render('dump-table', d);
    const baseSize = pngSize(baseRes.buf);
    check('dump-table 默认 36 行 → 200 PNG', baseRes.status === 200 && isPng(baseRes.buf), baseRes.status);
    check('dump-table 宽度=1360（manifest）', baseSize.width === 1360, baseSize);

    const reduced = await render('dump-table', { ...d, offers: d.offers.slice(0, 5), count: 5, total: 5 });
    check('dump-table 5 行 → 200 PNG', reduced.status === 200 && isPng(reduced.buf), reduced.status);
    check('dump-table 行数少 → 高度更小', pngSize(reduced.buf).height < baseSize.height, {
      reduced: pngSize(reduced.buf).height,
      base: baseSize.height,
    });

    const empty = await render('dump-table', { ...d, offers: [], count: 0, total: 0 });
    check('dump-table 空 offers → 200 PNG（无数据）', empty.status === 200 && isPng(empty.buf), empty.status);
    check('dump-table 空表高度更小', pngSize(empty.buf).height < pngSize(reduced.buf).height, {
      empty: pngSize(empty.buf).height,
      reduced: pngSize(reduced.buf).height,
    });

    const mixed = await render('dump-table', {
      ...d,
      offers: [
        { ...d.offers[0], dump: null, isk_cost: null },
        { ...d.offers[1], is_blueprint: false, dump: { ...d.offers[1].dump, profit: null, ratio: null } },
        { offer_id: 1, name_zh: '只有名字', quantity: 1, lp_cost: 1, isk_cost: 1, product_quantity: 1, dump_lp: 1, dump_isk: 1 },
      ],
      count: 3,
      total: 3,
    });
    check('dump-table null/dump 缺失/字段不全 → 200 PNG', mixed.status === 200 && isPng(mixed.buf), mixed.status);

    const acqOff = await render('dump-table', { ...d, offers: d.offers.slice(0, 5), acq_on: false, acq: 9999 });
    check('dump-table acq_on=false → 200 PNG', acqOff.status === 200 && isPng(acqOff.buf), acqOff.status);
    check('dump-table acq_on 变化影响输出', !acqOff.buf.equals(reduced.buf), { reduced: reduced.buf.length, acqOff: acqOff.buf.length });

    const many = await render('dump-table', {
      ...d,
      offers: Array.from({ length: 24 }, (_, i) => ({ ...d.offers[i % d.offers.length], offer_id: 10000 + i })),
      count: 24,
      total: 24,
    });
    check('dump-table 24 行 → 200 PNG', many.status === 200 && isPng(many.buf), many.status);
    check('dump-table 24 行高度大于 5 行', pngSize(many.buf).height > pngSize(reduced.buf).height, {
      many: pngSize(many.buf).height,
      reduced: pngSize(reduced.buf).height,
    });

    const svg = await render('dump-table', { ...d, offers: d.offers.slice(0, 3) }, { format: 'svg' });
    check('dump-table format=svg → SVG', svg.status === 200 && svg.ct.includes('image/svg+xml') && svg.buf.toString('utf8').startsWith('<svg'), svg.ct);
  }

  server.stop();
  await rm(baseDir, { recursive: true, force: true });
  if (failures === 0) console.log('REAL_TEMPLATES_TEST_OK');
  else {
    console.log(`REAL_TEMPLATES_TEST_FAILED (${failures})`);
    process.exit(1);
  }
}

main().catch(async (e) => {
  console.error(e);
  server.stop();
  await rm(baseDir, { recursive: true, force: true }).catch(() => {});
  process.exit(1);
});