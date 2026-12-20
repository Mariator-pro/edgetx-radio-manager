import { mkdir, readdir, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { removeAppleDouble } from './appledouble.ts';
import { cardGone, writeList, type InstalledList, type ListedFile } from './card.ts';
import type { PackageContent } from './content.ts';
import { AppError } from './errors.ts';
import { isCardPath } from './paths.ts';
import type { PlanItem } from './plan.ts';

// For a conflict: keep the card's file, or go ahead (write the package version, or delete).
export type Resolution = 'keep' | 'apply';

interface ApplyInput {
  plan: PlanItem[];
  contents: PackageContent[];
  held?: Pick<InstalledList, 'packages' | 'files'>; // packages switched on but not available: kept in the list as they are
}

export interface ApplyProgress {
  path: string;
  done: number;
  total: number;
}

interface ApplyResult {
  written: number;
  deleted: number;
  kept: number;
}

// A replaced or removed .lua makes the radio's compiled .luac stale.
async function dropLuac(root: string, path: string): Promise<void> {
  if (path.endsWith('.lua')) await rm(join(root, `${path}c`), { force: true });
}

// The card root needs no mkdir, and Windows refuses one on a drive root with EPERM.
export async function makeParent(root: string, path: string): Promise<void> {
  if (path.includes('/')) await mkdir(dirname(join(root, path)), { recursive: true });
}

// Removes folders left empty by deletions, never the top-level card folders.
async function dropEmptyDirs(root: string, path: string): Promise<void> {
  for (let dir = dirname(path); dir.includes('/'); dir = dirname(dir)) {
    const full = join(root, dir);
    if ((await readdir(full).catch(() => ['?'])).length > 0) return;
    await rmdir(full);
  }
}

export async function applyPlan(
  root: string,
  { plan, contents, held }: ApplyInput,
  resolutions: Map<string, Resolution> = new Map(),
  onProgress: (pr: ApplyProgress) => void = () => {},
  signal?: AbortSignal,
): Promise<ApplyResult> {
  const result: ApplyResult = { written: 0, deleted: 0, kept: 0 };
  // checked before the first change: a path leading off the card stops the whole update
  const outside = plan.find((i) => !isCardPath(i.path));
  if (outside) throw new AppError('invalidRequest', { what: `path ${outside.path}` });
  const todo = plan.filter((i) => i.action !== 'unchanged');
  const kept = new Set<string>();
  try {
    for (const [n, item] of todo.entries()) {
      if (signal?.aborted) throw new AppError('cancelled');
      const go = item.action !== 'conflict' || resolutions.get(item.path) === 'apply';
      if (!go) {
        result.kept++;
        kept.add(item.path);
      } else if (item.wanted) {
        await makeParent(root, item.path);
        await writeFile(join(root, item.path), item.wanted.data);
        await dropLuac(root, item.path);
        result.written++;
      } else {
        await rm(join(root, item.path), { force: true });
        await dropLuac(root, item.path);
        await dropEmptyDirs(root, item.path);
        result.deleted++;
      }
      onProgress({ path: item.path, done: n + 1, total: todo.length });
    }
    await writeList(root, await listAfter(root, plan, contents, held, kept));
    await removeAppleDouble(root);
  } catch (e) {
    if (!(e instanceof AppError) && (await cardGone(root, e))) throw new AppError('updateInterrupted', {});
    throw e;
  }
  return result;
}

// Records every package file, kept conflicts included, so a changed file stays a conflict next time; with what is
// on the card now, so the next check needn't read it again.
async function listAfter(root: string, plan: PlanItem[], contents: PackageContent[], held: ApplyInput['held'], kept: Set<string>): Promise<InstalledList> {
  const files: Record<string, ListedFile> = { ...held?.files };
  for (const item of plan) {
    if (!item.wanted) continue;
    const st = await stat(join(root, item.path)).catch(() => undefined);
    const seen = st?.isFile() ? { size: st.size, mtime: st.mtimeMs, same: !kept.has(item.path) } : undefined;
    files[item.path] = { sha256: item.wanted.sha, from: item.wanted.from, written: item.wanted.written, size: item.wanted.data.length, ...(seen ? { seen } : {}) };
  }
  const list: InstalledList = {
    tool: 1,
    updated: new Date().toISOString(),
    packages: {
      ...held?.packages,
      ...Object.fromEntries(contents.map((c) => [c.name, { version: c.version, origin: c.origin, ...(c.voices ? { voices: c.voices } : {}), ...(c.kept ? { kept: true } : {}) }])),
    },
    files,
  };
  return list;
}
