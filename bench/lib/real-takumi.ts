/**
 * 把 fastcap 的真实 render-templates 转成 Takumi 可直接渲染的 HTML。
 *
 * - Vue 模板：Vue SSR → unocss 内联 → 把 <Chart>/data-chart 占位替换成图表 SVG <img>
 * - chart 模板：d3 生成 SVG → 按 dpr 放大 width/height → 作为 <img> 渲染
 *
 * 关键点：Takumi 渲染 SVG <img> 时按 SVG 根节点的 width/height 决定输出像素，
 * 所以必须把 SVG 根节点 width/height 改成目标尺寸（保留 viewBox），否则只画在左上角。
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { render as takumiRender } from 'takumi-js';
import { vueTemplateToHtml } from '../../src/render/vue.ts';
import { inlineUnocssStyles } from '../../src/render/unocss.ts';
import { extractChartRefs, extractChartSlots, parseTemplate } from '../../src/render/html.ts';
import { runChartScript } from '../../src/render/execute.ts';
import { ensureSvgXmlns, svgIntrinsicSize } from '../../src/render/resvg.ts';
import { fonts } from './inputs.ts';

export const REAL_TEMPLATES_DIR = join(import.meta.dir, '..', '..', 'test', 'fixtures', 'real-templates');

const file = (id: string, name: string) => readFile(join(REAL_TEMPLATES_DIR, id, name), 'utf8');
export const templateData = async (id: string) => JSON.parse(await file(id, 'data.json'));
export const templateManifest = async (id: string) => JSON.parse(await file(id, 'manifest.json'));

function pickSvg(charts: Record<string, string>): string {
  if (charts.main) return charts.main;
  const values = Object.values(charts);
  if (values.length === 1) return values[0];
  throw new Error(`图表脚本返回了 ${values.length} 个 SVG，无法确定主图`);
}

function withSize(svg: string, width: number, height: number): string {
  return svg.replace(/<svg([^>]*)>/, (_m, attrs: string) => {
    const rest = attrs.replace(/\swidth="[^"]*"/, '').replace(/\sheight="[^"]*"/, '');
    return `<svg${rest} width="${width}" height="${height}">`;
  });
}

async function chartSvg(id: string, data: unknown): Promise<{ svg: string; width: number; height: number }> {
  const manifest = await templateManifest(id);
  const charts = await runChartScript({
    entryPath: join(REAL_TEMPLATES_DIR, id, 'render.js'),
    data,
    manifest,
    timeoutMs: 15000,
  });
  const svg = ensureSvgXmlns(pickSvg(charts));
  return { svg, ...svgIntrinsicSize(svg) };
}

export interface TakumiPrepared {
  html: string;
  width: number;
  /** 0 = 自动高度（省略 height） */
  height: number;
}

export async function prepareTakumi(id: string, data: unknown, opts: { dpr?: number } = {}): Promise<TakumiPrepared> {
  const manifest = await templateManifest(id);

  if (manifest.kind === 'chart') {
    const dpr = opts.dpr ?? manifest.dpr ?? 2;
    const base = await chartSvg(id, data);
    const target = { width: base.width * dpr, height: base.height * dpr };
    const scaledSvg = withSize(base.svg, target.width, target.height);
    const uri = `data:image/svg+xml;base64,${Buffer.from(scaledSvg).toString('base64')}`;
    return {
      html: `<html><body style="margin:0;padding:0"><img src="${uri}" style="display:block;width:${target.width}px;height:${target.height}px"></body></html>`,
      width: target.width,
      height: target.height,
    };
  }

  const templateName = manifest.template ?? 'template.vue';
  let html = await vueTemplateToHtml(await file(id, templateName), data);
  html = await inlineUnocssStyles(html);
  const root = parseTemplate(html);

  for (const ref of extractChartRefs(root)) {
    const chartData = ref.data ?? JSON.parse(await file(ref.id, 'data.json'));
    const base = await chartSvg(ref.id, chartData);
    const width = ref.width ?? base.width;
    const height = ref.height ?? base.height;
    const scaledSvg = withSize(base.svg, Math.round(width), Math.round(height));
    const uri = `data:image/svg+xml;base64,${Buffer.from(scaledSvg).toString('base64')}`;
    root
      .querySelector(`[data-chart-key="${ref.key}"]`)
      ?.replaceWith(`<img src="${uri}" style="display:block;width:${width}px;height:${height}px">`);
  }

  const slots = extractChartSlots(root);
  if (slots.length > 0) {
    const entry = join(REAL_TEMPLATES_DIR, id, 'render.js');
    if (!existsSync(entry)) throw new Error(`模板 ${id} 有 data-chart 槽位但缺少 render.js`);
    const charts = await runChartScript({ entryPath: entry, data, manifest, timeoutMs: 15000 });
    for (const slot of slots) {
      const svg = ensureSvgXmlns(charts[slot.name]);
      const intrinsic = svgIntrinsicSize(svg);
      const width = slot.width ?? intrinsic.width;
      const height = slot.height ?? intrinsic.height;
      const scaled = withSize(svg, Math.round(width), Math.round(height));
      const uri = `data:image/svg+xml;base64,${Buffer.from(scaled).toString('base64')}`;
      root
        .querySelector(`[data-chart="${slot.name}"]`)
        ?.replaceWith(`<img src="${uri}" style="display:block;width:${width}px;height:${height}px">`);
    }
  }

  return {
    html: `<html><body style="margin:0;padding:0">${root.toString()}</body></html>`,
    width: manifest.width,
    height: manifest.height ?? 0,
  };
}

export async function renderTakumi(id: string, data: unknown, opts: { dpr?: number } = {}): Promise<Buffer> {
  const prepared = await prepareTakumi(id, data, opts);
  const options: Parameters<typeof takumiRender>[1] = {
    width: prepared.width,
    fonts: fonts().takumi,
    ...(prepared.height > 0 ? { height: prepared.height } : {}),
  };
  const out = await takumiRender(prepared.html, options);
  return Buffer.from(out);
}
