/**
 * 生成真实模板的视觉基线（golden PNG）。
 *
 * 按平台分目录：test/golden/real-templates/<platform>/<template>.png
 * 原因：不同 OS 的字体 rasterization/抗锯齿会有细微差异，按平台存基线避免 CI 误报。
 *
 * 运行：
 *   bun run update-goldens             # 当前平台
 *   GOLDEN_PLATFORM=linux bun scripts/update-goldens.ts
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { renderTemplate } from '../src/templates.ts';

const ROOT = join(import.meta.dir, '..');
const FIXTURE_DIR = join(ROOT, 'test', 'fixtures', 'real-templates');
const PLATFORM = process.env.GOLDEN_PLATFORM || process.platform;
const OUT_DIR = join(ROOT, 'test', 'golden', 'real-templates', PLATFORM);
const TEMPLATES = ['0adb4320', 'ojita-depth', 'lp-histogram', 'lp-histogram-panel', 'dump-table'];

process.env.TEMPLATES_DIR = FIXTURE_DIR;
await mkdir(OUT_DIR, { recursive: true });
const workdir = join(ROOT, '.render-cache', 'golden');
await mkdir(workdir, { recursive: true });

function pngSize(buf: Buffer) {
  return { width: buf.length > 24 ? buf.readUInt32BE(16) : 0, height: buf.length > 24 ? buf.readUInt32BE(20) : 0 };
}

try {
  const meta: Record<string, unknown> = { platform: PLATFORM, generatedAt: new Date().toISOString(), templates: {} };
  for (const id of TEMPLATES) {
    const data = JSON.parse(await readFile(join(FIXTURE_DIR, id, 'data.json'), 'utf8'));
    const t0 = performance.now();
    const result = await renderTemplate(id, data, undefined, { workdirBase: workdir, timeoutMs: 20000 });
    const size = pngSize(result.buffer);
    await writeFile(join(OUT_DIR, `${id}.png`), result.buffer);
    (meta.templates as Record<string, unknown>)[id] = { ...size, bytes: result.buffer.length, renderMs: Math.round(performance.now() - t0) };
    console.log(`✓ ${PLATFORM}/${id}.png ${size.width}×${size.height} ${(result.buffer.length / 1024).toFixed(0)}KB`);
  }
  await writeFile(join(OUT_DIR, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
  console.log(`\nwrote ${OUT_DIR}`);
} finally {
  await rm(workdir, { recursive: true, force: true });
}
