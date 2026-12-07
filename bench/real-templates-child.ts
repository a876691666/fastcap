/**
 * 单个 (模板, 引擎) 的真实模板基准子进程。
 * 输出 RESULT:{...}；首次渲染 PNG 写到 bench/out-real/<template>-<engine>.png 供效果对比。
 */
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { renderTemplate } from '../src/templates.ts';
import { REAL_TEMPLATES_DIR, renderTakumi, templateData } from './lib/real-takumi.ts';
import { CACHE_DIR } from './lib/inputs.ts';

function arg(name: string, fallback: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
}

const template = arg('template', '0adb4320');
const engine = arg('engine', 'takumi') as 'current' | 'takumi';
const iterations = Math.max(1, Number(arg('iterations', '5')));
const soak = Math.max(0, Number(arg('soak', '5')));

process.env.TEMPLATES_DIR = REAL_TEMPLATES_DIR;
const outDir = join(import.meta.dir, 'out-real');
await mkdir(outDir, { recursive: true });

const data = await templateData(template);
const rss = () => Math.round((process.memoryUsage().rss / 1048576) * 10) / 10;

async function renderOnce(): Promise<Buffer> {
  if (engine === 'takumi') return await renderTakumi(template, data);
  const result = await renderTemplate(template, data, undefined, {
    workdirBase: join(CACHE_DIR, 'real-work', template),
    timeoutMs: 15000,
  });
  return result.buffer;
}

function pngSize(buf: Buffer) {
  return { width: buf.length > 24 ? buf.readUInt32BE(16) : 0, height: buf.length > 24 ? buf.readUInt32BE(20) : 0 };
}

const rssBase = rss();
let rssPeak = rssBase;
const track = () => {
  const v = rss();
  if (v > rssPeak) rssPeak = v;
};

try {
  const t0 = performance.now();
  const first = await renderOnce();
  const coldMs = performance.now() - t0;
  track();
  const size = pngSize(first);
  await Bun.write(join(outDir, `${template}-${engine}.png`), first);

  const times: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const t = performance.now();
    await renderOnce();
    times.push(performance.now() - t);
    track();
  }
  times.sort((a, b) => a - b);

  for (let i = 0; i < soak; i++) {
    await renderOnce();
    track();
  }
  const rssEnd = rss();
  Bun.gc(true);
  await Bun.sleep(150);
  const rssAfterGc = rss();

  const p = (q: number) => times[Math.min(times.length - 1, Math.max(0, Math.ceil((q / 100) * times.length) - 1))] ?? 0;
  console.log(
    'RESULT:' +
      JSON.stringify({
        template,
        engine,
        iterations,
        soak,
        coldMs: round(coldMs),
        p50: round(p(50)),
        p95: round(p(95)),
        min: round(times[0] ?? 0),
        max: round(times[times.length - 1] ?? 0),
        pngBytes: first.length,
        width: size.width,
        height: size.height,
        rssBase,
        rssPeak,
        rssEnd,
        rssAfterGc,
        rssDelta: round(rssPeak - rssBase),
      }),
  );
} catch (e) {
  console.log('ERROR:' + JSON.stringify({ template, engine, message: e instanceof Error ? (e.stack ?? e.message) : String(e) }));
  process.exitCode = 1;
}

function round(n: number) {
  return Math.round(n * 10) / 10;
}
