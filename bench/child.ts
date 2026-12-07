/**
 * 单个 (scenario, engine) 的基准子进程：独立进程保证内存测量隔离。
 * 输出一行 `RESULT:{...}` 供 run.ts 解析，避免各引擎的原生库/缓存互相影响。
 */
import { ENGINES_BY_SCENARIO, runEngine, type EngineName } from './lib/engines.ts';
import { CACHE_DIR, scenarioInput, type Scenario } from './lib/inputs.ts';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

function arg(name: string, fallback: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
}

const scenario = arg('scenario', 'chart') as Scenario;
const engine = arg('engine', 'takumi') as EngineName;
const iterations = Math.max(1, Number(arg('iterations', '15')));
const soak = Math.max(0, Number(arg('soak', '15')));
const fresh = process.argv.includes('--fresh');

if (fresh) {
  // 清空子集缓存，使 cold 真正包含首次子集化成本；warm 仍命中进程内缓存
  rmSync(join(CACHE_DIR, 'subsets'), { recursive: true, force: true });
  mkdirSync(join(CACHE_DIR, 'subsets'), { recursive: true });
}

const input = scenarioInput(scenario);
if (!ENGINES_BY_SCENARIO[scenario]?.includes(engine)) {
  console.error(`engine ${engine} 不支持 scenario ${scenario}`);
  process.exit(2);
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function pngSize(buf: Buffer): { width: number; height: number } {
  // PNG IHDR: width at 16..20, height at 20..24 (big-endian)
  if (buf.length < 24) return { width: 0, height: 0 };
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

const rssMB = () => Math.round((process.memoryUsage().rss / 1048576) * 10) / 10;

try {
  const rssBase = rssMB();
  let rssPeak = rssBase;
  const track = () => {
    const v = rssMB();
    if (v > rssPeak) rssPeak = v;
  };

  // cold：包含引擎首次初始化、字体解析、子集化（若适用）
  const coldStart = performance.now();
  const first = await runEngine(engine, { scenario: input });
  const coldMs = performance.now() - coldStart;
  const size = pngSize(first.png);
  track();

  // warm：固定输入重复渲染
  const times: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    await runEngine(engine, { scenario: input });
    times.push(performance.now() - t0);
    track();
  }
  times.sort((a, b) => a - b);

  // 内存：不提前 GC（GC 会把峰值藏起来），记录 soak 期间的真实峰值
  for (let i = 0; i < soak; i++) await runEngine(engine, { scenario: input });
  track();
  const rssEnd = rssMB();
  Bun.gc(true);
  await Bun.sleep(200);
  Bun.gc(true);
  const rssAfterGc = rssMB();

  console.log(
    'RESULT:' +
      JSON.stringify({
        scenario,
        engine,
        iterations,
        soak,
        coldMs: round(coldMs),
        p50: round(percentile(times, 50)),
        p95: round(percentile(times, 95)),
        min: round(times[0] ?? 0),
        max: round(times[times.length - 1] ?? 0),
        pngBytes: first.png.length,
        width: size.width,
        height: size.height,
        rssBase,
        rssPeak,
        rssEnd,
        rssAfterGc,
        rssDelta: round(rssPeak - rssBase),
        subsetMs: first.subsetMs ?? null,
        subsetBytes: first.subsetBytes ?? null,
      }),
  );
} catch (e) {
  console.log(
    'ERROR:' +
      JSON.stringify({
        scenario,
        engine,
        message: e instanceof Error ? (e.stack ?? e.message) : String(e),
      }),
  );
  process.exitCode = 1;
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}
