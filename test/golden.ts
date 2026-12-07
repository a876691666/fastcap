/**
 * 真实模板视觉回归：当前管线输出 vs 平台基线。
 *
 * 基线由 `bun run update-goldens` 生成；按平台分目录（darwin/linux/...）。
 * 比较：尺寸必须一致，pixelmatch 差异像素比例 <= 0.2%。
 * 运行：bun test/golden.ts
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';
import { renderTemplate } from '../src/templates.ts';

const ROOT = join(import.meta.dir, '..');
const FIXTURE_DIR = join(ROOT, 'test', 'fixtures', 'real-templates');
const PLATFORM = process.env.GOLDEN_PLATFORM || process.platform;
const GOLDEN_DIR = join(ROOT, 'test', 'golden', 'real-templates', PLATFORM);
const TEMPLATES = ['0adb4320', 'ojita-depth', 'lp-histogram', 'lp-histogram-panel', 'dump-table'];
const MAX_DIFF_RATIO = 0.002; // 0.2%

let failures = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) console.log(`  ✓ ${name}`);
  else {
    failures++;
    console.log(`  ✗ ${name}`, extra ?? '');
  }
}

if (!existsSync(GOLDEN_DIR)) {
  console.log(`SKIP GOLDEN_TEST: no baseline for platform ${PLATFORM} (${GOLDEN_DIR})`);
  process.exit(0);
}

process.env.TEMPLATES_DIR = FIXTURE_DIR;
const workdir = join(ROOT, '.render-cache', 'golden-test');
await mkdir(workdir, { recursive: true });

try {
  for (const id of TEMPLATES) {
    const data = JSON.parse(await readFile(join(FIXTURE_DIR, id, 'data.json'), 'utf8'));
    const result = await renderTemplate(id, data, undefined, { workdirBase: workdir, timeoutMs: 20000 });
    const actual = PNG.sync.read(result.buffer);
    const expected = PNG.sync.read(await readFile(join(GOLDEN_DIR, `${id}.png`)));
    check(`${id} 尺寸一致`, actual.width === expected.width && actual.height === expected.height, {
      actual: `${actual.width}×${actual.height}`,
      expected: `${expected.width}×${expected.height}`,
    });
    if (actual.width !== expected.width || actual.height !== expected.height) continue;

    const diff = new PNG({ width: actual.width, height: actual.height });
    const changed = pixelmatch(actual.data, expected.data, diff.data, actual.width, actual.height, {
      threshold: 0.1,
      includeAA: false,
    });
    const ratio = changed / (actual.width * actual.height);
    check(`${id} 视觉差异 ${(ratio * 100).toFixed(3)}% <= ${(MAX_DIFF_RATIO * 100).toFixed(1)}%`, ratio <= MAX_DIFF_RATIO, {
      changed,
      ratio,
      baseline: join(GOLDEN_DIR, `${id}.png`),
    });
  }
} finally {
  await rm(workdir, { recursive: true, force: true });
}

if (failures === 0) console.log(`GOLDEN_TEST_OK (${PLATFORM})`);
else {
  console.log(`GOLDEN_TEST_FAILED (${failures})`);
  process.exit(1);
}
