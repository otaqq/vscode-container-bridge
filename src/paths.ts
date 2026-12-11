import * as path from 'node:path';

/** A folder on this machine and where it is in the container. */
export interface Roots {
  /** Absolute local path. */
  local: string;
  /** Absolute path in the container. */
  remote: string;
}

/**
 * Maps a path printed in the container to the local path. Relative paths are relative to the remote root (the
 * command runs there). Absolute paths outside the remote root are returned as they are.
 */
export function toLocal(p: string, roots: Roots): string {
  if (p.startsWith('/')) {
    const rel = path.posix.relative(roots.remote, p);
    if (rel === '..' || rel.startsWith('../')) return p;
    return path.join(roots.local, ...rel.split('/'));
  }
  return path.join(roots.local, ...p.replace(/^\.\//, '').split('/'));
}

/** The path of a local file relative to the local root, with `/`, or undefined when it is outside. */
export function toRelative(file: string, localRoot: string): string | undefined {
  const rel = path.relative(localRoot, file);
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return undefined;
  return rel.split(path.sep).join('/');
}
