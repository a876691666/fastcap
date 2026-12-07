/**
 * 渲染引擎适配层。每个引擎接收相同的 HTML/图表 SVG/字体，产出 PNG。
 *
 * 引擎：
 * - current: 当前仓库真实管线（satori 0.29 + resvg + d3 + 临时目录）
 * - satori029-resvg: satori 0.29 + resvg（图表用 resvg 光栅化，最终 resvg）
 * - satori064-resvg: satori 0.64 + resvg
 * - satori064-sharp: satori 0.64 + sharp 最终 PNG（图表仍 resvg）
 * - satori064-subset-resvg: satori 0.64 + 图表字体子集 + resvg
 * - satori064-subset-sharp: satori 0.64 + 图表字体子集 + sharp
 * - takumi: Takumi 直接渲染 HTML，图表以 SVG 内嵌
 */
import { Resvg } from '@resvg/resvg-js';
import satori029 from 'satori029';
import satori064 from 'satori064';
import sharp from 'sharp';
import { render as takumiRender } from 'takumi-js';
import { parseTemplate, rootToSatori } from '../../src/render/html.ts';
import { renderPackage } from '../../src/render/pipeline.ts';
import {
  BAR_CHART_DATA,
  CACHE_DIR,
  SubsetCache,
  chartDataUriFromPng,
  chartDataUriFromSvg,
  fonts,
  type ScenarioInput,
} from './inputs.ts';
import { join } from 'node:path';

export type EngineName =
  | 'current'
  | 'satori029-resvg'
  | 'satori064-resvg'
  | 'satori064-sharp'
  | 'satori064-subset-resvg'
  | 'satori064-subset-sharp'
  | 'takumi';

export interface EngineOptions {
  scenario: ScenarioInput;
  /** 图表 dpr（与 manifest 默认一致） */
  dpr?: number;
}

export interface EngineOutput {
  png: Buffer;
  /** 图表子集化耗时（仅 subset 引擎，第一次请求非 0） */
  subsetMs?: number;
  subsetBytes?: number;
}

const DPR = 2;

function toArrayBuffer(buf: Buffer): ArrayBuffer {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

let satoriFontList: ReturnType<typeof buildSatoriFonts> | null = null;
function buildSatoriFonts() {
  return fonts().satori.map((f) => ({ ...f, data: toArrayBuffer(f.data) }));
}
function satoriFonts() {
  // 必须复用同一组 ArrayBuffer：satori 内部用 WeakMap 按 data 缓存已解析字体
  return (satoriFontList ??= buildSatoriFonts());
}

function rasterizeChart(svg: string, width: number, dpr: number, fontFiles: string[]): Buffer {
  const resvg = new Resvg(svg, {
    font: { loadSystemFonts: false, fontFiles },
    fitTo: { mode: 'width', value: Math.round(width * dpr) },
  });
  return resvg.render().asPng();
}

function finalResvg(svg: string): Buffer {
  // Satori 默认 embedFont=true，文字已是 path，最终渲染不需要字体
  return new Resvg(svg, { font: { loadSystemFonts: false } }).render().asPng();
}

function htmlWithChart(input: ScenarioInput, chartUri: string): string {
  return input.html(chartUri);
}

async function renderSatori(
  satori: typeof satori029 | typeof satori064,
  input: ScenarioInput,
  chartUri: string,
  final: 'resvg' | 'sharp',
): Promise<Buffer> {
  const elements = rootToSatori(parseTemplate(htmlWithChart(input, chartUri)), {});
  const root = elements.length === 1 ? elements[0] : elements;
  const svg = await satori(root as never, {
    width: input.width,
    height: input.height,
    fonts: satoriFonts() as never,
  });
  if (final === 'sharp') return await sharp(Buffer.from(svg)).png().toBuffer();
  return finalResvg(svg);
}

let subsetCache: SubsetCache | null = null;
function getSubsetCache(): SubsetCache {
  return (subsetCache ??= new SubsetCache());
}

export async function runEngine(engine: EngineName, opts: EngineOptions): Promise<EngineOutput> {
  const input = opts.scenario;
  const dpr = opts.dpr ?? DPR;

  if (engine === 'current') {
    if (!input.files) throw new Error('current 引擎只支持 chart 场景');
    const result = await renderPackage(
      { files: input.files, data: input.data ?? BAR_CHART_DATA },
      { workdirBase: join(CACHE_DIR, 'work'), timeoutMs: 10000 },
    );
    return { png: result.buffer };
  }

  if (engine === 'takumi') {
    const chartUri = input.chartSvg ? chartDataUriFromSvg(input.chartSvg) : '';
    const png = await takumiRender(htmlWithChart(input, chartUri), {
      width: input.width,
      height: input.height,
      fonts: fonts().takumi,
    });
    return { png: Buffer.from(png) };
  }

  // 图表：先把 d3 SVG 光栅化为 PNG（Takumi 之外的所有 satori 引擎）
  let chartUri = '';
  let subsetMs: number | undefined;
  let subsetBytes: number | undefined;
  if (input.chartSvg && input.chartWidth > 0) {
    if (engine === 'satori064-subset-resvg' || engine === 'satori064-subset-sharp') {
      const sub = await getSubsetCache().get(fonts().paths[0], input.chartChars ?? '');
      subsetMs = sub.cached ? 0 : sub.subsetMs;
      subsetBytes = sub.bytes;
      chartUri = chartDataUriFromPng(rasterizeChart(input.chartSvg, input.chartWidth, dpr, [sub.path]));
    } else {
      chartUri = chartDataUriFromPng(rasterizeChart(input.chartSvg, input.chartWidth, dpr, fonts().paths));
    }
  }

  switch (engine) {
    case 'satori029-resvg':
      return { png: await renderSatori(satori029, input, chartUri, 'resvg'), subsetMs, subsetBytes };
    case 'satori064-resvg':
      return { png: await renderSatori(satori064, input, chartUri, 'resvg'), subsetMs, subsetBytes };
    case 'satori064-sharp':
      return { png: await renderSatori(satori064, input, chartUri, 'sharp'), subsetMs, subsetBytes };
    case 'satori064-subset-resvg':
      return { png: await renderSatori(satori064, input, chartUri, 'resvg'), subsetMs, subsetBytes };
    case 'satori064-subset-sharp':
      return { png: await renderSatori(satori064, input, chartUri, 'sharp'), subsetMs, subsetBytes };
  }
}

export const ENGINES_BY_SCENARIO: Record<string, EngineName[]> = {
  card: ['satori029-resvg', 'satori064-resvg', 'satori064-sharp', 'takumi'],
  icon: ['satori029-resvg', 'satori064-resvg', 'satori064-sharp', 'takumi'],
  tiny: ['satori029-resvg', 'satori064-resvg', 'satori064-sharp', 'takumi'],
  small: ['satori029-resvg', 'satori064-resvg', 'satori064-sharp', 'takumi'],
  chart: [
    'current',
    'satori029-resvg',
    'satori064-resvg',
    'satori064-sharp',
    'satori064-subset-resvg',
    'satori064-subset-sharp',
    'takumi',
  ],
  large: ['satori029-resvg', 'satori064-resvg', 'satori064-sharp', 'takumi'],
};
