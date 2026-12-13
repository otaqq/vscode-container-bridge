import * as path from 'node:path';
import type { Target } from './settings';

/** A folder on this machine and where it is in the container. */
export interface PathMap {
  /** Absolute local path. */
  local: string;
  /** Absolute path in the container. */
  remote: string;
}

/** The target's root, where commands run, and more folders that are in both places. */
export interface Roots extends PathMap {
  pathMaps?: PathMap[];
}

/** The roots of a target in a workspace folder, with local paths made absolute. */
export function targetRoots(folder: string, target: Target): Roots {
  return {
    local: path.join(folder, target.localRoot),
    remote: target.remoteRoot,
    pathMaps: target.pathMaps?.map((m) => ({ local: path.join(folder, m.local), remote: m.remote })),
  };
}

/**
 * Maps a path printed in the container to the local path. Relative paths are relative to the remote root (the
 * command runs there). Absolute paths outside the remote root and the path maps are returned as they are.
 */
export function toLocal(p: string, roots: Roots): string {
  if (p.startsWith('/')) return remoteToLocal(p, roots) ?? p;
  return path.join(roots.local, ...p.replace(/^\.\//, '').split('/'));
}

/** The local path of an absolute path in the container, or undefined when no map holds it. The longest match wins. */
export function remoteToLocal(p: string, roots: Roots): string | undefined {
  let best: { map: PathMap; rel: string } | undefined;
  for (const map of [roots, ...(roots.pathMaps ?? [])]) {
    const rel = path.posix.relative(map.remote, p);
    if (rel === '..' || rel.startsWith('../') || path.posix.isAbsolute(rel)) continue;
    if (!best || map.remote.length > best.map.remote.length) best = { map, rel };
  }
  return best && (best.rel ? path.join(best.map.local, ...best.rel.split('/')) : best.map.local);
}

/** The path in the container of an absolute local path, or undefined when no map holds it. The longest match wins. */
export function toRemote(file: string, roots: Roots): string | undefined {
  let best: { map: PathMap; rel: string } | undefined;
  for (const map of [roots, ...(roots.pathMaps ?? [])]) {
    const rel = path.relative(map.local, file);
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) continue;
    if (!best || map.local.length > best.map.local.length) best = { map, rel };
  }
  return best && (best.rel ? path.posix.join(best.map.remote, ...best.rel.split(path.sep)) : best.map.remote);
}

/** The path of a local file relative to the local root, with `/`, or undefined when it is outside. */
export function toRelative(file: string, localRoot: string): string | undefined {
  const rel = path.relative(localRoot, file);
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return undefined;
  return rel.split(path.sep).join('/');
}
