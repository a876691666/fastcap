/**
 * 把 out-real/<id>-current.png 与 <id>-takumi.png 拼成带标签的对比图。
 * 运行：bun make-compare-images.ts
 * 输出：out-real/compare-<id>.png + out-real/compare-all.png
 */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';

const DIR = join(import.meta.dir, 'out-real');
const TEMPLATES = ['0adb4320', 'ojita-depth', 'lp-histogram', 'lp-histogram-panel', 'dump-table'];

async function meta(path: string) {
  return await sharp(path).metadata();
}

function labelSvg(width: number, height: number, text: string, x: number, align: 'start' | 'end' = 'start') {
  return Buffer.from(
    `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
      <text x="${x}" y="27" font-family="Arial, sans-serif" font-size="17" font-weight="700" fill="#e5e7eb" text-anchor="${align}">${text}</text>
    </svg>`,
  );
}

const images: Buffer[] = [];
for (const id of TEMPLATES) {
  const curPath = join(DIR, `${id}-current.png`);
  const takPath = join(DIR, `${id}-takumi.png`);
  const [cur, tak] = await Promise.all([meta(curPath), meta(takPath)]);
  const gap = 24, margin = 18, header = 44;
  const w = (cur.width ?? 0) + (tak.width ?? 0) + gap + margin * 2;
  const h = Math.max(cur.height ?? 0, tak.height ?? 0) + header + margin * 2;
  const canvas = sharp({ create: { width: w, height: h, channels: 4, background: '#111827' } });
  const left = await sharp(curPath).png().toBuffer();
  const right = await sharp(takPath).png().toBuffer();
  const top = header + margin;
  const composite = await canvas
    .composite([
      { input: left, left: margin, top },
      { input: right, left: margin + (cur.width ?? 0) + gap, top },
      { input: labelSvg(w, header, `${id} · current (fastcap)  ${cur.width}×${cur.height}`, margin), left: 0, top: 0 },
      {
        input: labelSvg(w, header, `Takumi  ${tak.width}×${tak.height}`, w - margin, 'end'),
        left: 0,
        top: 0,
      },
    ])
    .png()
    .toBuffer();
  const out = join(DIR, `compare-${id}.png`);
  await writeFile(out, composite);
  images.push(composite);
  console.log('wrote', out, `${w}×${h}`, `${(composite.length / 1024).toFixed(0)}KB`);
}

// 总览：统一缩放到 760 宽后纵向拼接
const thumbs = await Promise.all(images.map((b) => sharp(b).resize({ width: 900, fit: 'inside' }).png().toBuffer()));
const metas = await Promise.all(thumbs.map((b) => sharp(b).metadata()));
const gap = 18;
const totalW = Math.max(...metas.map((m) => m.width ?? 0));
const totalH = metas.reduce((s, m) => s + (m.height ?? 0), 0) + gap * (thumbs.length - 1);
const sheet = sharp({ create: { width: totalW, height: totalH, channels: 4, background: '#0b1220' } });
let y = 0;
const comps = thumbs.map((b, i) => {
  const c = { input: b, left: 0, top: y };
  y += (metas[i].height ?? 0) + gap;
  return c;
});
await sheet.composite(comps).png().toFile(join(DIR, 'compare-all.png'));
console.log('wrote', join(DIR, 'compare-all.png'));
