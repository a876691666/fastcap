import { join, basename } from 'node:path';
import { contentKey, type RenderCache } from './cache';
import { runChartScript } from './execute';
import { loadFonts, localFontFiles, parseFontFile, type LoadedFont } from './fonts';
import { extractChartRefs, extractChartSlots, parseTemplate, renderPreviewHtml, type ChartInjection } from './html';
import { loadPackage } from './pkg';
import { RENDER_SCRIPT } from './manifest';
import { svgIntrinsicSize } from './svg-size';
import { inlineUnocssStyles } from './unocss';
import { vueTemplateToHtml } from './vue';
import { renderHtmlToPng, renderHtmlToSvg, resizeSvgRoot, svgDataUri, svgSize } from './takumi';
import type { Manifest, RenderRequest } from './types';

/** <Chart> 组件解析结果 */
export interface ChartInjectionResult {
  /** 图表 SVG 的 data URI（vector，由 Takumi 直接绘制） */
  dataUri: string;
  width: number;
  height: number;
}

/** vue 模板中 <Chart id> 组件的解析器（由模板路由注入：加载 chart 模板并渲染成 SVG） */
export type ChartResolver = (
  chartId: string,
  data: unknown,
  size?: { width?: number; height?: number },
) => Promise<ChartInjectionResult>;

export interface RenderEnv {
  workdirBase: string;
  timeoutMs: number;
  /** 解析 vue 模板中 <Chart id> 组件（缺省时若模板用了 <Chart> 会报错） */
  resolveChart?: ChartResolver;
  /** 渲染结果缓存（按 data + 模板文件内容 md5）；未提供则不做缓存 */
  cache?: RenderCache;
}

export interface RenderResult {
  buffer: Buffer;
  contentType: string;
  /** 是否命中缓存 */
  cached?: boolean;
  /** 仅当 captureStages=true 时存在：管线中间产物，供编辑器调试预览 */
  stages?: RenderStages;
}

/** 管线中间产物：HTML 阶段（Vue SSR + unocss 后、送入 Takumi 前）与 SVG 阶段（Takumi 输出） */
export interface RenderStages {
  /** 送入 Takumi 的最终 HTML 字符串 */
  html: string;
  /** Takumi 输出的 SVG */
  svg: string;
  /** 最终 SVG（当前没有截断，和 svg 相同） */
  finalSvg: string;
  /** 是否 auto-height（manifest.height === 0） */
  autoHeight: boolean;
  /** 内容实际底部像素（auto-height 时为内容高度） */
  contentBottom: number;
  /** 最终宽度 */
  width: number;
  /** 最终高度（auto-height 时为内容高度） */
  height: number;
  /** 渲染实际使用的字体（供 HTML 阶段预览 @font-face 注入，保证字体一致） */
  fonts: StageFont[];
}

/** HTML 阶段预览用的字体描述 */
export interface StageFont {
  family: string;
  weight: number;
  style: string;
  /** 字体文件 URL（本地字体走 /api/font-files/<file>；否则为 data URI） */
  url: string;
}

export interface RenderOptions {
  /** 采集管线中间产物（HTML / SVG），用于调试预览 */
  captureStages?: boolean;
}

/** 主渲染管线：代码包 -> 图片（Takumi） */
export async function renderPackage(
  req: RenderRequest,
  env: RenderEnv,
  opts: RenderOptions = {},
): Promise<RenderResult> {
  // 结果缓存：key 由 data + 代码包文件内容 + options 决定（md5）。采集阶段产物时跳过缓存。
  const cache = opts.captureStages ? undefined : env.cache;
  const cacheKey = cache ? contentKey([req.files, req.data ?? null, req.options ?? null]) : '';
  if (cache && cacheKey) {
    const hit = await cache.get(cacheKey);
    if (hit) return { ...hit, cached: true };
  }

  const pkg = await loadPackage(req.files, env.workdirBase);
  try {
    const manifest = applyOverrides(pkg.manifest, req.options);

    // 1) 执行 d3 图表脚本（固定 render.js，独立子进程）；vue 模板可无 render.js
    const entrySrc = req.files[RENDER_SCRIPT];
    const hasEntry = !!entrySrc && entrySrc.trim().length > 0;
    const charts = hasEntry
      ? await runChartScript({
          entryPath: join(pkg.root, RENDER_SCRIPT),
          data: req.data,
          manifest,
          timeoutMs: env.timeoutMs,
        })
      : {};

    // 2) Vue SSR + unocss
    const templateRaw = await Bun.file(join(pkg.root, manifest.template!)).text();
    const templateSsr = manifest.template!.endsWith('.vue')
      ? await vueTemplateToHtml(templateRaw, req.data ?? {})
      : templateRaw;
    const templateHtml = await inlineUnocssStyles(templateSsr);
    const root = parseTemplate(templateHtml);
    const slots = extractChartSlots(root);
    const refs = extractChartRefs(root);

    // 3) 图表注入：SVG data URI（vector），由 Takumi 直接绘制
    const injections: Record<string, ChartInjection> = {};
    for (const slot of slots) {
      const override = manifest.charts?.[slot.name];
      const svg = charts[slot.name];
      if (!svg) {
        throw new Error(
          `模板声明了图表槽位 "${slot.name}"，但 render.js 未返回同名键（返回了：${Object.keys(charts).join(', ') || '无'}）`,
        );
      }
      const intrinsic = svgIntrinsicSize(svg);
      const w = override?.width ?? slot.width ?? intrinsic.width;
      const h = override?.height ?? slot.height ?? intrinsic.height;
      injections[slot.name] = {
        dataUri: svgDataUri(resizeSvgRoot(svg, w, h)),
        width: w,
        height: h,
      };
    }

    // <Chart id> 组件：加载对应 chart 模板，注入 SVG
    for (const ref of refs) {
      if (!env.resolveChart) {
        throw new Error(
          `模板使用了 <Chart id="${ref.id}"> 组件，但当前渲染环境未提供图表解析器（generic /render 不支持）`,
        );
      }
      const inj = await env.resolveChart(ref.id, ref.data, { width: ref.width, height: ref.height });
      injections[ref.key] = { dataUri: inj.dataUri, width: inj.width, height: inj.height };
    }

    // 4) 字体（Takumi 进程级缓存；首次渲染解析，之后复用）
    const fonts = await loadFonts(manifest, pkg.root);
    const fontFamilies = [...new Set(fonts.map((f) => f.name))];
    const stageFonts = opts.captureStages ? await describeStageFonts(fonts) : [];

    // 5) 生成最终 HTML（图表占位替换为 <img>，字体归一到已加载字体）
    const html = renderPreviewHtml(root, injections, fontFamilies);
    const autoHeight = manifest.height === 0;
    const height = autoHeight ? undefined : manifest.height;

    // 6) Takumi 输出
    const needSvg = manifest.format === 'svg' || opts.captureStages;
    const svg = needSvg ? await renderHtmlToSvg(html, { width: manifest.width, height, fonts }) : '';
    const size = svg ? svgSize(svg) : { width: manifest.width, height: manifest.height };
    const stages: RenderStages | undefined = opts.captureStages
      ? {
          html,
          svg,
          finalSvg: svg,
          autoHeight,
          contentBottom: size.height,
          width: size.width || manifest.width,
          height: size.height,
          fonts: stageFonts,
        }
      : undefined;

    if (manifest.format === 'svg') {
      const buffer = Buffer.from(svg);
      if (cache) await cache.set(cacheKey, { buffer, contentType: 'image/svg+xml; charset=utf-8' });
      return { buffer, contentType: 'image/svg+xml; charset=utf-8', stages };
    }

    const png = await renderHtmlToPng(html, { width: manifest.width, height, fonts });
    if (cache) await cache.set(cacheKey, { buffer: png, contentType: 'image/png' });
    return { buffer: png, contentType: 'image/png', stages };
  } finally {
    await pkg.cleanup();
  }
}

/** HTML 阶段预览的字体描述：本地字体目录内的给 URL，其余（manifest 内联字体）走 data URI */
async function describeStageFonts(fonts: LoadedFont[]): Promise<StageFont[]> {
  const locals = localFontFiles();
  return fonts.map((f) => {
    const match = locals.find((p) => {
      const m = parseFontFile(p);
      return m.family === f.name && m.weight === f.weight && m.style === f.style;
    });
    const url = match
      ? `/api/font-files/${encodeURIComponent(basename(match))}`
      : `data:font/otf;base64,${Buffer.from(f.data).toString('base64')}`;
    return { family: f.name, weight: f.weight, style: f.style, url };
  });
}

function applyOverrides(manifest: Manifest, options?: RenderRequest['options']): Manifest {
  return {
    ...manifest,
    ...(options?.width !== undefined ? { width: options.width } : {}),
    ...(options?.height !== undefined ? { height: options.height } : {}),
    ...(options?.format ? { format: options.format } : {}),
    ...(options?.dpr !== undefined ? { dpr: options.dpr } : {}),
  };
}
