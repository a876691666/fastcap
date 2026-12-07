import { Resvg } from '@resvg/resvg-js';
import { ensureSvgXmlns, svgIntrinsicSize as fastSize } from './svg-size';

export { ensureSvgXmlns };

export interface SvgToPngOptions {
  /** 额外字体文件路径（传给 resvg，用于图表内文字） */
  fontFiles?: string[];
  /** 输出宽度（缩放，保持宽高比），默认用 SVG 自身尺寸 */
  width?: number;
  /** 背景色，CSS 颜色字符串；默认透明 */
  background?: string;
}

/** SVG -> PNG Buffer */
export function svgToPng(svg: string, opts: SvgToPngOptions = {}): Buffer {
  // 只使用显式提供的字体文件，不扫描系统字体（系统字体扫描每次约 100ms，且不可控）
  const resvg = new Resvg(ensureSvgXmlns(svg), {
    font: { loadSystemFonts: false, fontFiles: opts.fontFiles },
    background: opts.background,
    ...(opts.width ? { fitTo: { mode: 'width' as const, value: Math.round(opts.width) } } : {}),
  });
  return resvg.render().asPng();
}

/** 把图表 SVG 光栅化为 PNG data URI（供 Satori 的 <img> 内嵌） */
export function chartSvgToDataUri(
  svg: string,
  width: number,
  height: number,
  dpr: number,
  fontFiles?: string[],
): string {
  const png = svgToPng(svg, { width: Math.round(width * dpr), fontFiles });
  return `data:image/png;base64,${png.toString('base64')}`;
}

/** 读取 SVG 固有尺寸（root 的 width/height，缺省用 viewBox），用于 auto-height 时确定图表槽位尺寸 */
export function svgIntrinsicSize(svg: string): { width: number; height: number } {
  const fast = fastSize(svg);
  if (fast.width > 0 && fast.height > 0) return fast;
  // 兜底：交给 resvg 解析（仅测试/旧路径使用；生产用 ./svg-size）
  const r = new Resvg(ensureSvgXmlns(svg), { font: { loadSystemFonts: false } });
  if (r.width > 0 && r.height > 0) return { width: r.width, height: r.height };
  const img = r.render();
  return { width: img.width, height: img.height };
}
