import { access, mkdir, mkdtemp, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { contentKey } from './cache';
import { ManifestError, parseManifest } from './manifest';
import type { Manifest } from './types';

export interface LoadedPackage {
  root: string;
  manifest: Manifest;
  files: Record<string, string>;
  cleanup: () => Promise<void>;
}

const PKG_CACHE_MAX = Math.max(0, Number(process.env.RENDER_PKG_CACHE_MAX ?? 256));

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * 把代码包（文件名 -> 内容）落盘到内容寻址目录：
 * `base/pkgs/<md5(files)>/`。
 *
 * 同一份文件只写一次；worker 里的 `import()` 路径稳定，ESM 模块缓存可命中。
 * 目录不随请求删除，由 `prunePackageCache()` 在启动时按数量清理。
 */
export async function loadPackage(
  files: Record<string, string>,
  base: string,
): Promise<LoadedPackage> {
  if (!files || typeof files !== 'object' || Array.isArray(files)) {
    throw new ManifestError('请求体需要 files 对象（文件名 -> 内容）');
  }
  if (typeof files['manifest.json'] !== 'string') {
    throw new ManifestError('代码包缺少 manifest.json');
  }

  for (const [p, content] of Object.entries(files)) {
    if (typeof content !== 'string') {
      throw new ManifestError(`文件 ${p} 的内容必须是 UTF-8 字符串`);
    }
    safeJoin('/pkg', p); // 路径校验（不写盘）
  }

  // manifest 先校验，非法包不落盘
  const manifest = parseManifest(JSON.parse(files['manifest.json']), files);
  const hash = contentKey([files]);
  const pkgsDir = join(base, 'pkgs');
  await mkdir(pkgsDir, { recursive: true });
  const root = join(pkgsDir, hash);
  const manifestPath = join(root, 'manifest.json');

  if (await exists(manifestPath)) {
    return { root, manifest, files, cleanup: async () => {} };
  }
  // 上次崩溃留下的半成品
  if (await exists(root)) await rm(root, { recursive: true, force: true });

  const tmp = await mkdtemp(join(base, 'pkg-tmp-'));
  try {
    for (const [p, content] of Object.entries(files)) {
      const dest = safeJoin(tmp, p);
      await mkdir(dirname(dest), { recursive: true });
      await writeFile(dest, content, 'utf8');
    }
    try {
      await rename(tmp, root);
    } catch (e) {
      // 并发请求同时写同一个 hash：另一个已成功，直接复用
      if (await exists(manifestPath)) {
        await rm(tmp, { recursive: true, force: true }).catch(() => {});
      } else {
        throw e;
      }
    }
    return { root, manifest, files, cleanup: async () => {} };
  } catch (e) {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
}

/** 启动时清理内容寻址包目录，保留最近的 max 个。 */
export async function prunePackageCache(base: string, max = PKG_CACHE_MAX): Promise<void> {
  if (max <= 0) return;
  const dir = join(base, 'pkgs');
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => /^[0-9a-f]{32}$/.test(n));
  } catch {
    return;
  }
  if (names.length <= max) return;
  const rows: Array<{ name: string; mtime: number }> = [];
  for (const name of names) {
    const st = await stat(join(dir, name)).catch(() => null);
    if (st) rows.push({ name, mtime: st.mtimeMs });
  }
  rows.sort((a, b) => b.mtime - a.mtime);
  await Promise.all(
    rows.slice(max).map((r) => rm(join(dir, r.name), { recursive: true, force: true }).catch(() => {})),
  );
}

export function safeJoin(root: string, p: string): string {
  if (isAbsolute(p)) throw new ManifestError(`文件路径不允许绝对路径：${p}`);
  const dest = resolve(root, p);
  const rel = relative(root, dest);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new ManifestError(`文件路径越界：${p}`);
  }
  return dest;
}
