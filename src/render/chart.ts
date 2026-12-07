/**
 * chart 模板渲染：纯图表模板（manifest.json + render.js，无 Vue）。
 *
 * render.js 在 Worker 中产出 SVG → 以 SVG 形式注入到 Takumi；
 * 单独渲染时由 Takumi 输出 PNG（按 manifest.dpr 放大）。
 */
import { join } from 'node:path';
import { runChartScript } from './execute';
import { loadFonts } from './fonts';
import { loadPackage } from './pkg';
import { RENDER_SCRIPT } from './manifest';
import { ensureSvgXmlns, svgIntrinsicSize } from './svg-size';
import { renderSvgToPng, resizeSvgRoot, svgDataUri } from './takumi';
import type { RenderEnv } from './pipeline';

export interface ChartImage {
  /** 供 Takumi <img> 内嵌的 SVG data URI */
  dataUri: string;
  /** 图表原始 SVG 字符串 */
  svg: string;
  /** 输出尺寸（px，逻辑尺寸） */
  width: number;
  height: number;
  /** 单独渲染时的字节产物（按 manifest.format：png/svg） */
  buffer: Buffer;
  contentType: string;
}

/** chart 模板 render.js 返回值中取主图：优先 main，其次唯一键 */
function pickSvg(charts: Record<string, string>): string {
  if (charts.main) return charts.main;
  const values = Object.values(charts);
  if (values.length === 1) return values[0];
  if (values.length === 0) throw new Error('chart 模板的 render.js 未返回任何图表');
  throw new Error(
    `chart 模板的 render.js 返回了多个图表（${Object.keys(charts).join('、')}），请用 main 指定主图`,
  );
}

/**
 * 渲染一个 chart 模板为图片。
 * @param size 嵌入时由 <Chart :width/:height> 覆盖尺寸（优先级最高）
 */
export async function renderChartImage(
  files: Record<string, string>,
  data: unknown,
  env: RenderEnv,
  size?: { width?: number; height?: number },
  opts: { injectOnly?: boolean } = {},
): Promise<ChartImage> {
  const pkg = await loadPackage(files, env.workdirBase);
  try {
    const manifest = pkg.manifest;
    // 已确定的宽高（<Chart :width/:height> > manifest）先传给 render.js，便于按目标尺寸绘制
    const knownWidth = size?.width ?? manifest.width ?? 0;
    const knownHeight = size?.height ?? manifest.height ?? 0;
    const charts = await runChartScript({
      entryPath: join(pkg.root, RENDER_SCRIPT),
      data,
      manifest: { ...manifest, width: knownWidth, height: knownHeight },
      timeoutMs: env.timeoutMs,
    });
    const svg = ensureSvgXmlns(pickSvg(charts));
    const intrinsic = svgIntrinsicSize(svg);
    // 尺寸优先级：size（<Chart :width/:height>）> manifest > SVG 固有；只给一边时按宽高比推算
    let width = knownWidth;
    let height = knownHeight;
    if (width > 0 && height > 0) {
      // 显式宽高：按指定画布
    } else if (width > 0) {
      height = Math.round((width * intrinsic.height) / intrinsic.width);
    } else if (height > 0) {
      width = Math.round((height * intrinsic.width) / intrinsic.height);
    } else {
      width = intrinsic.width;
      height = intrinsic.height;
    }

    const logicalSvg = resizeSvgRoot(svg, width, height);
    const dataUri = svgDataUri(logicalSvg);

    if (manifest.format === 'svg' || opts.injectOnly) {
      // <Chart> 注入只需要 SVG/dataUri；跳过 loadFonts + PNG 渲染
      return { dataUri, svg, width, height, buffer: Buffer.from(logicalSvg), contentType: 'image/svg+xml; charset=utf-8' };
    }

    const dpr = manifest.dpr ?? 2;
    const fonts = await loadFonts(manifest, pkg.root);
    const png = await renderSvgToPng(svg, Math.round(width * dpr), Math.round(height * dpr), fonts);
    return { dataUri, svg, width, height, buffer: png, contentType: 'image/png' };
  } finally {
    await pkg.cleanup();
  }
}
