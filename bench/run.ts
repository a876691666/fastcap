/**
 * Benchmark 编排器：按 (scenario, engine) 顺序启动独立子进程，汇总结果。
 *
 * 用法：
 *   cd bench && bun run.ts
 *   cd bench && bun run.ts --quick
 *   cd bench && bun run.ts --scenarios=chart --iterations=20 --soak=20
 *
 * 产物：
 *   bench/RESULTS.md / bench/RESULTS.json
 */
import { writeFileSync } from 'node:fs';
import { cpus, platform, arch } from 'node:os';
import { join } from 'node:path';
import { BENCH_DIR } from './lib/inputs.ts';
import { ENGINES_BY_SCENARIO } from './lib/engines.ts';

interface Result {
  scenario: string;
  engine: string;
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
  subsetMs: number | null;
  subsetBytes: number | null;
}

function arg(name: string, fallback: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
}

const quick = process.argv.includes('--quick');
const scenarios = arg('scenarios', 'card,chart,large').split(',').filter(Boolean);
const iterations = Math.max(1, Number(arg('iterations', quick ? '8' : '15')));
const soak = Math.max(0, Number(arg('soak', quick ? '8' : '15')));
const fresh = process.argv.includes('--fresh');
const outSuffix = arg('out', '').replace(/[^\w-]/g, '');

const results: Result[] = [];
const failures: Array<{ scenario: string; engine: string; message: string }> = [];

for (const scenario of scenarios) {
  const engines = ENGINES_BY_SCENARIO[scenario] ?? [];
  for (const engine of engines) {
    process.stderr.write(`\n▶ ${scenario} / ${engine} (n=${iterations}, soak=${soak})\n`);
    const proc = Bun.spawn(
      [
        process.execPath,
        join(BENCH_DIR, 'child.ts'),
        `--scenario=${scenario}`,
        `--engine=${engine}`,
        `--iterations=${iterations}`,
        `--soak=${soak}`,
        ...(fresh ? ['--fresh'] : []),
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
      const r = JSON.parse(resultLine.slice('RESULT:'.length)) as Result;
      results.push(r);
      process.stderr.write(
        `  cold ${r.coldMs}ms | p50 ${r.p50}ms | p95 ${r.p95}ms | ${(r.pngBytes / 1024).toFixed(0)}KB | RSS 峰值 +${r.rssDelta}MB（GC 后 +${round(r.rssAfterGc - r.rssBase)}MB）\n`,
      );
    } else {
      const message = errorLine
        ? (JSON.parse(errorLine.slice('ERROR:'.length)) as { message: string }).message
        : stderr || `exit ${code}`;
      failures.push({ scenario, engine, message });
      process.stderr.write(`  ✗ ${message.split('\n')[0]}\n`);
    }
  }
}

const date = new Date().toISOString();
const env = {
  date,
  bun: Bun.version,
  platform: platform(),
  arch: arch(),
  cpu: cpus()[0]?.model ?? 'unknown',
  cores: cpus().length,
  iterations,
  soak,
  fresh,
};

const resultsJson = join(BENCH_DIR, `RESULTS${outSuffix}.json`);
writeFileSync(resultsJson, JSON.stringify({ env, results, failures }, null, 2));

const lines: string[] = [];
lines.push('# Render Benchmark Results');
lines.push('');
lines.push(`- 日期：${date}`);
lines.push(`- 环境：Bun ${env.bun} · ${env.platform}/${env.arch} · ${env.cpu} · ${env.cores} 核`);
lines.push(`- 每项：cold 1 次 + warm ${iterations} 次（p50/p95）+ soak ${soak} 次（RSS）`);
lines.push(`- 子集缓存：${fresh ? '已清空（cold 含首次子集化）' : '复用已有缓存'}`);
lines.push(`- 输出：\`bench/RESULTS${outSuffix}.json\`（原始数据）`);
lines.push('');
lines.push('> 说明：`current` 为仓库真实管线（含 d3 + 临时目录）；其余引擎为同一 HTML/图表 SVG 输入的渲染对比。');
lines.push('> resvg 引擎的 RSS 会随 soak 线性增长（见 `docs/08-memory-management.md`）；Takumi 基本稳定。');
lines.push('');

for (const scenario of scenarios) {
  const rows = results.filter((r) => r.scenario === scenario);
  if (rows.length === 0) continue;
  lines.push(`## ${scenario}`);
  lines.push('');
  lines.push('| 引擎 | cold ms | p50 ms | p95 ms | PNG KB | 尺寸 | RSS 峰值Δ MB | GC 后Δ MB | 子集 ms |');
  lines.push('|---|---:|---:|---:|---:|---|---:|---:|---:|');
  for (const r of rows) {
    const subset = r.subsetMs == null ? '-' : r.subsetMs > 0 ? `${r.subsetMs}` : '0 (cache)';
    lines.push(
      `| ${r.engine} | ${r.coldMs} | ${r.p50} | ${r.p95} | ${(r.pngBytes / 1024).toFixed(0)} | ${r.width}×${r.height} | +${r.rssDelta} | +${round(r.rssAfterGc - r.rssBase)} | ${subset} |`,
    );
  }
  lines.push('');
}

if (failures.length > 0) {
  lines.push('## 失败项');
  lines.push('');
  for (const f of failures) {
    lines.push(`- **${f.scenario} / ${f.engine}**：${f.message.split('\n')[0]}`);
  }
  lines.push('');
}

const resultsMd = join(BENCH_DIR, `RESULTS${outSuffix}.md`);
writeFileSync(resultsMd, lines.join('\n'));
process.stderr.write(`\n✓ 写入 ${resultsMd}\n`);
console.log(lines.join('\n'));

function round(n: number): number {
  return Math.round(n * 10) / 10;
}
