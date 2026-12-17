import fs from 'node:fs';
import path from 'node:path';

/**
 * Controlled file access: every path the platform reads or writes on behalf of a request is resolved here and
 * must stay inside an allowed root, including after symlinks/junctions are resolved.
 */

export class PathGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PathGuardError';
  }
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Rejects suspicious relative path text before it is joined to anything. */
export function assertSafeRelative(rel: string): void {
  if (!rel || typeof rel !== 'string') throw new PathGuardError('empty path');
  if (path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel) || rel.startsWith('\\\\')) throw new PathGuardError(`absolute path not allowed: ${rel}`);
  if (/%[0-9a-f]{2}/i.test(rel) || rel.includes('\0') || rel.includes('~')) throw new PathGuardError(`encoded or special path not allowed: ${rel}`);
  const parts = rel.split(/[\\/]+/);
  if (parts.some((p) => p === '..')) throw new PathGuardError(`parent traversal not allowed: ${rel}`);
}

/**
 * Resolves `rel` under `root` and checks the result (and, if it exists, its real path) stays inside `root`.
 * For a path that does not exist yet, its nearest existing ancestor is checked instead.
 */
export function resolveInside(root: string, rel: string): string {
  assertSafeRelative(rel);
  const absRoot = path.resolve(root);
  const target = path.resolve(absRoot, rel);
  if (!isInside(absRoot, target)) throw new PathGuardError(`path escapes its root: ${rel}`);
  const realRoot = fs.existsSync(absRoot) ? fs.realpathSync(absRoot) : absRoot;
  let probe = target;
  while (!fs.existsSync(probe) && path.dirname(probe) !== probe) probe = path.dirname(probe);
  const realProbe = fs.realpathSync(probe);
  if (!isInside(realRoot, realProbe)) throw new PathGuardError(`path resolves outside its root (link or junction): ${rel}`);
  return target;
}

/** Converts an absolute path inside root to a forward-slash relative path. */
export function toRelative(root: string, abs: string): string {
  return path.relative(root, abs).split(path.sep).join('/');
}
