/**
 * 真实模板 benchmark + 效果测试：fastcap 生产管线 vs bench Takumi 适配器。
 *
 * 对 eve-mission-rust 的 5 个模板（Vue / chart / Vue+<Chart>）分别：
 * - 当前管线：fastcap 生产管线（v0.3.0 起 = Vue SSR + unocss + Takumi）
 * - Takumi：bench 内部独立适配器（同一份 HTML/图表 SVG，用于对照模板 API/IO 开销）
 * 测 cold/p50/p95、内存峰值、PNG 尺寸/体积；
 * 并对两份输出做像素级效果对比（尺寸/meanAbs/差异像素/暗像素）。
 *
 * 用法：
 *   cd bench && bun real-templates.ts
 *   cd bench && bun real-templates.ts --iterations=10 --soak=10
 */
import { readFile, writeFile } from 'node:fs/promises';
import { cpus, platform, arch } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';

const BENCH_DIR = import.meta.dir;
const TEMPLATES = ['0adb4320', 'ojita-depth', 'lp-histogram', 'lp-histogram-panel', 'dump-table'];
const CHART_TEMPLATES = new Set(['ojita-depth', 'lp-histogram']);

function arg(name: string, fallback: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
}

const iterations = Math.max(1, Number(arg('iterations', '5')));
const soak = Math.max(0, Number(arg('soak', '5')));
const only = arg('templates', TEMPLATES.join(',')).split(',').filter(Boolean);
const templates = TEMPLATES.filter((t) => only.includes(t));

interface Row {
  template: string;
  engine: 'current' | 'takumi';
  iterations: number;
  soak: number;
  coldMs: number;
  p50: number;
  p95: number;
  min: number;
  max: number;
  pngBytes: number;
  width: number;
  height: number;
  rssBase: number;
  rssPeak: number;
  rssEnd: number;
  rssAfterGc: number;
  rssDelta: number;
}

const rows: Row[] = [];
const failures: Array<{ template: string; engine: string; message: string }> = [];

for (const template of templates) {
  for (const engine of ['current', 'takumi'] as const) {
    process.stderr.write(`\n▶ ${template} / ${engine}\n`);
    const proc = Bun.spawn(
      [
        process.execPath,
        join(BENCH_DIR, 'real-templates-child.ts'),
        `--template=${template}`,
        `--engine=${engine}`,
        `--iterations=${iterations}`,
        `--soak=${soak}`,
      ],
      { cwd: BENCH_DIR, stdout: 'pipe', stderr: 'pipe' },
    );
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    const code = await proc.exited;
    const resultLine = stdout.split('\n').find((l) => l.startsWith('RESULT:'));
    const errorLine = stdout.split('\n').find((l) => l.startsWith('ERROR:'));
    if (resultLine) {
      const r = JSON.parse(resultLine.slice('RESULT:'.length)) as Row;
      rows.push(r);
      process.stderr.write(
        `  cold ${r.coldMs}ms | p50 ${r.p50}ms | p95 ${r.p95}ms | ${r.width}x${r.height} | ${(r.pngBytes / 1024).toFixed(0)}KB | RSS +${r.rssDelta}MB\n`,
      );
    } else {
      const message = errorLine
        ? (JSON.parse(errorLine.slice('ERROR:'.length)) as { message: string }).message
        : stderr || `exit ${code}`;
      failures.push({ template, engine, message });
      process.stderr.write(`  ✗ ${message.split('\n')[0]}\n`);
    }
  }
}

async function imageStats(png: Buffer) {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let dark = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] < 96 && data[i + 1] < 96 && data[i + 2] < 96) dark++;
  }
  return { width: info.width, height: info.height, dark: dark / (info.width * info.height) };
}

async function compare(template: string): Promise<any> {
  const curBuf = await readFile(join(BENCH_DIR, 'out-real', `${template}-current.png`));
  const takBuf = await readFile(join(BENCH_DIR, 'out-real', `${template}-takumi.png`));
  const cur = await imageStats(curBuf);
  const tak = await imageStats(takBuf);
  // 高度不一致时按当前尺寸拉伸 Takumi，仅用于像素统计；尺寸差单独记录
  const A = await sharp(curBuf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const B = await sharp(takBuf)
    .resize(A.info.width, A.info.height, { fit: 'fill' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let sum = 0;
  let big = 0;
  const n = A.info.width * A.info.height;
  for (let i = 0; i < A.data.length; i += 4) {
    const d = (Math.abs(A.data[i] - B.data[i]) + Math.abs(A.data[i + 1] - B.data[i + 1]) + Math.abs(A.data[i + 2] - B.data[i + 2])) / 3;
    sum += d;
    if (d > 32) big++;
  }
  const meanAbs = sum / n;
  const diff32 = (100 * big) / n;
  const heightDiffPct = Math.abs(cur.height - tak.height) / Math.max(1, cur.height) * 100;
  const widthEqual = cur.width === tak.width;
  const darkDiff = Math.abs(cur.dark - tak.dark);
  const isChart = CHART_TEMPLATES.has(template);
  const heightLimit = isChart ? 0 : 10;
  const meanLimit = isChart ? 1 : 15;
  const diffLimit = isChart ? 1 : 15;
  const pass = widthEqual && heightDiffPct <= heightLimit && meanAbs <= meanLimit && diff32 <= diffLimit && darkDiff <= 0.05;
  return {
    template,
    current: { width: cur.width, height: cur.height, dark: cur.dark, bytes: curBuf.length },
    takumi: { width: tak.width, height: tak.height, dark: tak.dark, bytes: takBuf.length },
    widthEqual,
    heightDiffPct: round(heightDiffPct),
    meanAbs: round(meanAbs),
    diff32: round(diff32),
    darkDiff: round(darkDiff * 100),
    pass,
  };
}

const effects = [];
for (const template of templates) {
  const cur = rows.find((r) => r.template === template && r.engine === 'current');
  const tak = rows.find((r) => r.template === template && r.engine === 'takumi');
  if (cur && tak) effects.push(await compare(template));
}

const env = {
  date: new Date().toISOString(),
  bun: Bun.version,
  platform: platform(),
  arch: arch(),
  cpu: cpus()[0]?.model ?? 'unknown',
  cores: cpus().length,
  iterations,
  soak,
};

await writeFile(join(BENCH_DIR, 'RESULTS-real-templates.json'), JSON.stringify({ env, rows, effects, failures }, null, 2));

function round(n: number) {
  return Math.round(n * 10) / 10;
}

const lines: string[] = [];
lines.push('# Real Templates: fastcap vs Takumi');
lines.push('');
lines.push(`- 日期：${env.date}`);
lines.push(`- 环境：Bun ${env.bun} · ${env.platform}/${env.arch} · ${env.cpu} · ${env.cores} 核`);
lines.push(`- 每项：cold 1 + warm ${iterations} + soak ${soak}`);
lines.push('- 模板：eve-mission-rust `render-templates/`（0adb4320 / ojita-depth / lp-histogram / lp-histogram-panel / dump-table）');
lines.push('- 当前管线：fastcap 生产（v0.3.0 起 = Vue SSR + unocss + Takumi）；Takumi：bench 内部独立适配器（同一 HTML/图表 SVG，用于对照模板 API/IO 开销）');
lines.push('');
lines.push('## 性能');
lines.push('');
lines.push('| 模板 | 引擎 | cold ms | p50 ms | p95 ms | PNG KB | 尺寸 | RSS 峰值Δ MB |');
lines.push('|---|---|---:|---:|---:|---:|---|---:|');
for (const template of templates) {
  for (const engine of ['current', 'takumi'] as const) {
    const r = rows.find((x) => x.template === template && x.engine === engine);
    if (r) lines.push(`| ${template} | ${engine} | ${r.coldMs} | ${r.p50} | ${r.p95} | ${(r.pngBytes / 1024).toFixed(0)} | ${r.width}×${r.height} | +${r.rssDelta} |`);
  }
}
lines.push('');
lines.push('## 效果（Takumi vs 当前管线）');
lines.push('');
lines.push('| 模板 | 当前尺寸 | Takumi 尺寸 | 高度差 | meanAbs | 差异>32 | 暗像素差 | 判定 |');
lines.push('|---|---|---|---:|---:|---:|---:|---|');
for (const e of effects) {
  lines.push(
    `| ${e.template} | ${e.current.width}×${e.current.height} | ${e.takumi.width}×${e.takumi.height} | ${e.heightDiffPct}% | ${e.meanAbs} | ${e.diff32}% | ${e.darkDiff}% | ${e.pass ? '✅' : '❌'} |`,
  );
}
lines.push('');
lines.push('> chart 模板（ojita-depth / lp-histogram）要求尺寸一致、meanAbs≤1、差异>32≤1%；');
lines.push('> 生产与 bench 适配器同用 Takumi 后，预期尺寸/像素完全一致；阈值保留用于捕获模板 API/IO 回归。');
lines.push('');
if (failures.length) {
  lines.push('## 失败项');
  lines.push('');
  for (const f of failures) lines.push(`- ${f.template} / ${f.engine}: ${f.message.split('\n')[0]}`);
  lines.push('');
}

await writeFile(join(BENCH_DIR, 'RESULTS-real-templates.md'), lines.join('\n'));
console.log(lines.join('\n'));
if (failures.length || effects.some((e) => !e.pass)) process.exitCode = 1;

export {};
