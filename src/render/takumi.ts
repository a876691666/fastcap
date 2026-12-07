/**
 * Takumi（Rust 渲染引擎）适配层。
 *
 * 生产管线只通过这里调用 Takumi；Satori / resvg 不再参与生产渲染。
 * Takumi 接受 HTML 字符串，因此 Vue SSR + unocss 的输出可以直接送入；
 * 图表以 SVG data URI 注入为 <img>，由 Takumi 直接绘制，避免二次光栅化。
 */
import { render, renderSvg } from 'takumi-js';
import { loadFonts, type LoadedFont } from './fonts';

export interface TakumiRenderOptions {
  width: number;
  /** 0 / undefined = 按内容自动高度 */
  height?: number;
  fonts: LoadedFont[];
}

const takumiFontCache = new WeakMap<LoadedFont[], ReturnType<typeof buildTakumiFonts>>();

/** LoadedFont -> Takumi 字体描述（复用同一份 ArrayBuffer，Takumi 内部按字体缓存） */
export function toTakumiFonts(fonts: LoadedFont[]) {
  const hit = takumiFontCache.get(fonts);
  if (hit) return hit;
  const built = buildTakumiFonts(fonts);
  takumiFontCache.set(fonts, built);
  return built;
}

function buildTakumiFonts(fonts: LoadedFont[]) {
  const list = fonts.map((f) => ({
    name: f.name,
    data: f.data,
    weight: f.weight,
    style: f.style,
  }));
  // 线上模板里常见的系统字体栈：映射到已加载的 Noto，避免 Takumi 每次渲染打 warning。
  // 只加别名、不改变实际 glyph：Arial/Arial Unicode MS/PingFang SC/Microsoft YaHei -> Noto Sans SC。
  const regular = fonts.find((f) => f.name === 'Noto Sans SC' && f.weight === 400) ?? fonts[0];
  const bold = fonts.find((f) => f.name === 'Noto Sans SC' && f.weight === 700) ?? regular;
  const aliases = ['Arial', 'Arial Unicode MS', 'PingFang SC', 'Microsoft YaHei'];
  if (regular) {
    for (const name of aliases) {
      list.push({ name, data: regular.data, weight: 400, style: 'normal' });
      if (bold) list.push({ name, data: bold.data, weight: 700, style: 'normal' });
    }
  }
  return list;
}

function options(opts: TakumiRenderOptions): Parameters<typeof render>[1] {
  return {
    width: opts.width,
    fonts: toTakumiFonts(opts.fonts),
    ...(opts.height && opts.height > 0 ? { height: opts.height } : {}),
  } as Parameters<typeof render>[1];
}

/** HTML -> PNG */
export async function renderHtmlToPng(html: string, opts: TakumiRenderOptions): Promise<Buffer> {
  const out = await render(html, options(opts));
  return Buffer.from(out);
}

/** HTML -> SVG */
export async function renderHtmlToSvg(html: string, opts: TakumiRenderOptions): Promise<string> {
  return await renderSvg(html, options(opts) as never);
}

/**
 * 修改 SVG 根节点的 width/height（保留 viewBox）。
 * Takumi 渲染 SVG <img> 时按根节点尺寸决定输出像素；如果只改 CSS 宽高，
 * 内容会按 SVG 固有尺寸画在左上角，所以必须在 SVG 层缩放。
 */
export function resizeSvgRoot(svg: string, width: number, height: number): string {
  return svg.replace(/<svg([^>]*)>/, (_m, attrs: string) => {
    const rest = attrs.replace(/\swidth="[^"]*"/, '').replace(/\sheight="[^"]*"/, '');
    return `<svg${rest} width="${Math.round(width)}" height="${Math.round(height)}">`;
  });
}

export function svgDataUri(svg: string): string {
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

/** 启动预热：加载默认字体并渲染一次小图，初始化 Takumi native/字体/glyph 缓存。 */
export async function prewarmTakumi(): Promise<void> {
  const fonts = await loadFonts({ fonts: [] } as never, '');
  await renderHtmlToPng(
    '<html><body style="margin:0;padding:0"><div style="display:flex;width:64px;height:64px;background:#fff;font-family:Noto Sans SC,Noto Sans;font-size:16px">预热</div></body></html>',
    { width: 64, height: 64, fonts },
  );
}

/** 把一张 SVG 按目标像素尺寸渲染成 PNG（用于 chart 模板独立出图） */
export async function renderSvgToPng(
  svg: string,
  width: number,
  height: number,
  fonts: LoadedFont[],
): Promise<Buffer> {
  const sized = resizeSvgRoot(svg, width, height);
  const html = `<html><body style="margin:0;padding:0"><img src="${svgDataUri(sized)}" style="display:block;width:${Math.round(width)}px;height:${Math.round(height)}px"></body></html>`;
  return await renderHtmlToPng(html, { width: Math.round(width), height: Math.round(height), fonts });
}

/** 从 SVG 根节点读取宽高（Takumi renderSvg 输出） */
export function svgSize(svg: string): { width: number; height: number } {
  const tag = svg.slice(0, svg.indexOf('>') + 1);
  const w = Number(tag.match(/\swidth="([\d.]+)"/)?.[1] ?? 0);
  const h = Number(tag.match(/\sheight="([\d.]+)"/)?.[1] ?? 0);
  if (w > 0 && h > 0) return { width: w, height: h };
  const vb = tag.match(/viewBox="[\d.\s-]*?([\d.]+)[,\s]+([\d.]+)"/);
  return vb ? { width: Number(vb[1]), height: Number(vb[2]) } : { width: w, height: h };
}
