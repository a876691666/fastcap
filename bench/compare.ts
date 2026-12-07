/** 渲染结果一致性检查：同一 chart 场景下比较各引擎输出（尺寸、暗像素、RMSE）。 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { runEngine, type EngineName } from './lib/engines.ts';
import { scenarioInput } from './lib/inputs.ts';

const input = scenarioInput('chart');
const outDir = join(import.meta.dir, 'out');
mkdirSync(outDir, { recursive: true });

const engines: EngineName[] = ['current', 'satori064-resvg', 'satori064-subset-sharp', 'takumi'];
const images: Record<string, { data: Buffer; w: number; h: number }> = {};

for (const engine of engines) {
  const { png } = await runEngine(engine, { scenario: input });
  writeFileSync(join(outDir, `${engine}.png`), png);
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let dark = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    if (data[i] < 96 && data[i + 1] < 96 && data[i + 2] < 96) dark++;
  }
  images[engine] = { data, w: info.width, h: info.height };
  console.log(`${engine.padEnd(24)} ${info.width}x${info.height} ${(png.length / 1024).toFixed(0)}KB dark=${dark}`);
}

function diff(a: string, b: string) {
  const A = images[a], B = images[b];
  if (!A || !B) return;
  if (A.w !== B.w || A.h !== B.h) { console.log(`${a} vs ${b}: size mismatch`); return; }
  let sum = 0, big = 0, n = A.w * A.h;
  for (let i = 0; i < A.data.length; i += 4) {
    const d = (Math.abs(A.data[i] - B.data[i]) + Math.abs(A.data[i+1] - B.data[i+1]) + Math.abs(A.data[i+2] - B.data[i+2])) / 3;
    sum += d;
    if (d > 32) big++;
  }
  console.log(`${a} vs ${b}: meanAbs=${(sum / n).toFixed(2)} >32=${(100 * big / n).toFixed(2)}%`);
}
diff('satori064-resvg', 'takumi');
diff('current', 'satori064-resvg');
diff('satori064-subset-sharp', 'satori064-resvg');
