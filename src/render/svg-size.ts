/**
 * 纯字符串 SVG 工具：不依赖 resvg native。
 * 生产管线（Takumi）只用这里读取尺寸/补 xmlns，避免启动时加载 resvg-js。
 */

/** 确保根 <svg> 带有 xmlns（linkedom 的 HTML 序列化会丢掉它） */
export function ensureSvgXmlns(svg: string): string {
  const t = svg.trim();
  if (/^<svg[\s>]/.test(t) && !/xmlns=/.test(t.slice(0, 300))) {
    return t.replace(/^<svg/, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  return svg;
}

/** 读取 SVG 固有尺寸（root 的 width/height，缺省用 viewBox） */
export function svgIntrinsicSize(svg: string): { width: number; height: number } {
  const end = svg.indexOf('>');
  const openTag = end >= 0 ? svg.slice(0, end + 1) : svg.slice(0, 1000);
  const width = pxAttr(openTag, 'width');
  const height = pxAttr(openTag, 'height');
  if (width > 0 && height > 0) return { width, height };

  const vb = openTag.match(/viewBox=["']\s*[-\d.]+[ ,]+[-\d.]+[ ,]+([\d.]+)[ ,]+([\d.]+)/i);
  if (vb) {
    const vw = Number(vb[1]);
    const vh = Number(vb[2]);
    if (vw > 0 && vh > 0) return { width: width || vw, height: height || vh };
  }
  return { width: width || 0, height: height || 0 };
}

/** 读取开标签上的 px 长度属性（百分比/非数字返回 0） */
function pxAttr(openTag: string, name: string): number {
  const m = openTag.match(new RegExp(`[\\s]${name}=["']([^"']+)["']`, 'i'));
  if (!m) return 0;
  const v = m[1].trim();
  if (v.endsWith('%')) return 0;
  const n = Number.parseFloat(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}
