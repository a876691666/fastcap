/**
 * Benchmark 输入：字体、模板 HTML、图表 SVG、字体子集缓存。
 * 所有引擎使用完全相同的输入，保证可比性。
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import subsetFont from 'subset-font';

export const BENCH_DIR = join(import.meta.dir, '..');
export const FONT_DIR = join(BENCH_DIR, '..', 'fonts');
export const CACHE_DIR = join(BENCH_DIR, '.bench-cache');

export interface Fonts {
  /** satori / Takumi 字体描述 */
  satori: Array<{ name: string; data: Buffer; weight: number; style: 'normal' }>;
  /** resvg 字体文件路径（完整字体） */
  paths: string[];
  /** Takumi 字体描述（与 satori 相同，类型别名） */
  takumi: Array<{ name: string; data: Buffer; weight: number; style: 'normal' }>;
}

const FONT_FILES = {
  scRegular: join(FONT_DIR, 'NotoSansSC-Regular.otf'),
  scBold: join(FONT_DIR, 'NotoSansSC-Bold.otf'),
  latinRegular: join(FONT_DIR, 'NotoSans-Regular.ttf'),
  latinBold: join(FONT_DIR, 'NotoSans-Bold.ttf'),
};

let fontsCache: Fonts | null = null;

export function fonts(): Fonts {
  if (fontsCache) return fontsCache;
  const satori = [
    { name: 'Noto Sans SC', data: readFileSync(FONT_FILES.scRegular), weight: 400, style: 'normal' as const },
    { name: 'Noto Sans SC', data: readFileSync(FONT_FILES.scBold), weight: 700, style: 'normal' as const },
    { name: 'Noto Sans', data: readFileSync(FONT_FILES.latinRegular), weight: 400, style: 'normal' as const },
    { name: 'Noto Sans', data: readFileSync(FONT_FILES.latinBold), weight: 700, style: 'normal' as const },
  ];
  fontsCache = {
    satori,
    takumi: satori,
    paths: [FONT_FILES.scRegular, FONT_FILES.scBold, FONT_FILES.latinRegular, FONT_FILES.latinBold],
  };
  return fontsCache;
}

export function chartSvg(): string {
  return readFileSync(join(BENCH_DIR, 'fixtures', 'bar-chart.svg'), 'utf8');
}

/** 从 SVG 的 <text>/<tspan> 中提取字符（用于子集化） */
export function svgTextChars(svg: string): string {
  const texts: string[] = [];
  for (const m of svg.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)) {
    texts.push(m[1].replace(/<[^>]+>/g, ''));
  }
  for (const m of svg.matchAll(/<tspan\b[^>]*>([\s\S]*?)<\/tspan>/g)) {
    texts.push(m[1].replace(/<[^>]+>/g, ''));
  }
  return [...new Set(texts.join(''))].join('');
}

export function hasCjk(text: string): boolean {
  return /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff]/.test(text);
}

const svgText = chartSvg();
export const CHART_CHARS = svgTextChars(svgText);
export const CHART_HAS_CJK = hasCjk(CHART_CHARS);

/**
 * 字体子集缓存：按「字体 + charset」缓存子集文件。
 * - 首次调用会真正执行子集化（计入 cold）；
 * - 后续调用直接复用文件（计入 warm，接近 0ms）。
 */
export class SubsetCache {
  private map = new Map<string, string>();
  constructor(private dir = join(CACHE_DIR, 'subsets')) {
    mkdirSync(dir, { recursive: true });
  }

  /** 返回可用于 resvg 的字体路径：无 CJK 时直接用 Latin 字体；有 CJK 时返回子集文件 */
  async get(fontPath: string, chars: string): Promise<{ path: string; subsetMs: number; bytes: number; cached: boolean }> {
    if (!hasCjk(chars)) {
      return { path: FONT_FILES.latinRegular, subsetMs: 0, bytes: statSync(FONT_FILES.latinRegular).size, cached: true };
    }
    const st = statSync(fontPath);
    const key = createHash('md5')
      .update(`${fontPath}:${st.size}:${st.mtimeMs}:${chars}`)
      .digest('hex');
    const hit = this.map.get(key);
    if (hit && existsSync(hit)) {
      return { path: hit, subsetMs: 0, bytes: statSync(hit).size, cached: true };
    }
    const file = join(this.dir, `${key}.ttf`);
    if (existsSync(file)) {
      this.map.set(key, file);
      return { path: file, subsetMs: 0, bytes: statSync(file).size, cached: true };
    }
    const t0 = performance.now();
    const subset = await subsetFont(readFileSync(fontPath), chars, { targetFormat: 'truetype' });
    writeFileSync(file, subset);
    const subsetMs = performance.now() - t0;
    this.map.set(key, file);
    return { path: file, subsetMs, bytes: subset.length, cached: false };
  }
}

export function escapeAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

export function chartDataUriFromPng(png: Buffer): string {
  return `data:image/png;base64,${png.toString('base64')}`;
}

export function chartDataUriFromSvg(svg: string): string {
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

/** 真实 bar-chart 模板：把 data-chart 占位替换为 <img> */
export function barChartHtml(chartUri: string): string {
  const raw = readFileSync(join(BENCH_DIR, '..', 'examples', 'bar-chart', 'template.html'), 'utf8');
  return raw.replace(
    /<div[^>]*\bdata-chart="revenue"[^>]*>\s*<\/div>/,
    `<img src="${escapeAttr(chartUri)}" style="width:1104px;height:400px;margin-top:28px">`,
  );
}

export function barChartFiles(): Record<string, string> {
  const dir = join(BENCH_DIR, '..', 'examples', 'bar-chart');
  const files: Record<string, string> = {};
  for (const name of ['manifest.json', 'template.html', 'render.js']) {
    files[name] = readFileSync(join(dir, name), 'utf8');
  }
  return files;
}

export const BAR_CHART_DATA = { values: [12, 19, 8, 15, 22, 30, 27, 35, 40, 38, 45, 52] };

/** 纯 HTML 卡片（无图表），用于比较布局/文本渲染 */
export function cardHtml(): string {
  const rows = Array.from({ length: 12 }, (_, i) => `
    <div style="display:flex;flex-direction:row;align-items:center;margin-top:8px;font-size:16px;color:#334155">
      <div style="display:flex;width:160px">项目名称 ${i + 1}</div>
      <div style="width:300px;height:14px;border-radius:7px;background-color:#38bdf8"></div>
      <div style="display:flex;margin-left:12px">${(i * 7) % 100}%</div>
    </div>`).join('');
  return `<div style="display:flex;flex-direction:column;width:800px;height:600px;padding:32px;background-color:#ffffff;font-family:'Noto Sans SC'">
    <div style="font-size:36px;font-weight:700;color:#0f172a">月度渲染性能报告</div>
    <div style="font-size:16px;color:#94a3b8;margin-top:4px">数据来源：线上服务 · 2026 年 12 月</div>
    ${rows}
  </div>`;
}

/** 大画布：1600×1200，带一个 1200×600 的图表 */
export function largeHtml(chartUri: string): string {
  return `<div style="display:flex;flex-direction:column;width:1600px;height:1200px;padding:64px;background-color:#0f172a;color:#e2e8f0;font-family:'Noto Sans SC'">
    <div style="display:flex;flex-direction:column">
      <div style="font-size:64px;font-weight:700;letter-spacing:-1px">大画布渲染基准</div>
      <div style="font-size:24px;color:#94a3b8;margin-top:8px">1600 × 1200</div>
    </div>
    <img src="${escapeAttr(chartUri)}" style="width:1200px;height:600px;margin-top:32px">
    <div style="display:flex;flex-direction:row;justify-content:space-between;margin-top:24px;color:#64748b;font-size:18px">
      <div>数据来源：benchmark</div>
      <div>fastcap render benchmark</div>
    </div>
  </div>`;
}

/** 64×64 图标：测试固定开销与小画布 */
export function iconHtml(): string {
  return `<div style="display:flex;align-items:center;justify-content:center;width:64px;height:64px;background-color:#0f172a;color:#38bdf8;font-family:'Noto Sans SC';font-size:28px;font-weight:700">快</div>`;
}

/** 200×120 小图：两行文字 */
export function tinyHtml(): string {
  return `<div style="display:flex;flex-direction:column;justify-content:center;width:200px;height:120px;padding:12px;background-color:#0f172a;color:#e2e8f0;font-family:'Noto Sans SC'">
    <div style="font-size:18px;font-weight:700">小图场景</div>
    <div style="font-size:11px;color:#94a3b8;margin-top:4px">200 × 120</div>
  </div>`;
}

/** 480×270 小卡片：标题 + 6 行 */
export function smallHtml(): string {
  const rows = Array.from({ length: 6 }, (_, i) => `
    <div style="display:flex;flex-direction:row;align-items:center;margin-top:6px;font-size:11px;color:#cbd5e1">
      <div style="display:flex;width:90px">指标 ${i + 1}</div>
      <div style="width:130px;height:8px;border-radius:4px;background-color:#38bdf8"></div>
      <div style="display:flex;margin-left:8px">${(i * 13) % 100}%</div>
    </div>`).join('');
  return `<div style="display:flex;flex-direction:column;width:480px;height:270px;padding:20px;background-color:#0f172a;color:#e2e8f0;font-family:'Noto Sans SC'">
    <div style="font-size:24px;font-weight:700">小图卡片</div>
    <div style="font-size:12px;color:#94a3b8;margin-top:4px">480 × 270</div>
    ${rows}
  </div>`;
}

export type Scenario = 'card' | 'chart' | 'large' | 'icon' | 'tiny' | 'small';

export interface ScenarioInput {
  html: (chartUri: string) => string;
  width: number;
  height: number;
  chartWidth: number;
  chartHeight: number;
  chartSvg?: string;
  chartChars?: string;
  chartHasCjk?: boolean;
  files?: Record<string, string>;
  data?: unknown;
}

export function scenarioInput(name: Scenario): ScenarioInput {
  switch (name) {
    case 'card':
      return { html: () => cardHtml(), width: 800, height: 600, chartWidth: 0, chartHeight: 0 };
    case 'icon':
      return { html: () => iconHtml(), width: 64, height: 64, chartWidth: 0, chartHeight: 0 };
    case 'tiny':
      return { html: () => tinyHtml(), width: 200, height: 120, chartWidth: 0, chartHeight: 0 };
    case 'small':
      return { html: () => smallHtml(), width: 480, height: 270, chartWidth: 0, chartHeight: 0 };
    case 'chart':
      return {
        html: barChartHtml,
        width: 1200,
        height: 630,
        chartWidth: 1104,
        chartHeight: 400,
        chartSvg: chartSvg(),
        chartChars: CHART_CHARS,
        chartHasCjk: CHART_HAS_CJK,
        files: barChartFiles(),
        data: BAR_CHART_DATA,
      };
    case 'large':
      return {
        html: largeHtml,
        width: 1600,
        height: 1200,
        chartWidth: 1200,
        chartHeight: 600,
        chartSvg: chartSvg(),
        chartChars: CHART_CHARS,
        chartHasCjk: CHART_HAS_CJK,
      };
  }
}
