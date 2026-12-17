import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { assertSafeRelative, resolveInside } from '../security/paths.js';

/**
 * Evidence storage. Files are addressed by a key (forward-slash path such as
 * `executions/US-26511/execution-011/TC-AQA-1/attempt-1/videos/video.webm`) and their metadata lives in the
 * database (attachments table), so the store can later be replaced by cloud object storage (S3, Azure Blob)
 * implementing the same interface.
 */
export interface EvidenceStore {
  readonly kind: string;
  /** Stores a file under key (moving it when move=true). */
  put(key: string, sourcePath: string, opts?: { move?: boolean }): { size: number; sha256: string };
  putBuffer(key: string, data: Buffer | string): { size: number; sha256: string };
  exists(key: string): boolean;
  size(key: string): number;
  /** Readable stream, optionally a byte range (inclusive end) for video seeking. */
  read(key: string, range?: { start: number; end: number }): fs.ReadStream;
  readBuffer(key: string): Buffer;
  remove(key: string): boolean;
  /** Absolute local path when the store is local (null for remote stores). */
  localPath(key: string): string | null;
}

function sha256File(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export class LocalEvidenceStore implements EvidenceStore {
  readonly kind = 'local';
  constructor(private readonly root: string) {}

  private abs(key: string): string {
    assertSafeRelative(key);
    return resolveInside(this.root, key);
  }

  put(key: string, sourcePath: string, opts: { move?: boolean } = {}) {
    const dest = this.abs(key);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (path.resolve(sourcePath) !== path.resolve(dest)) {
      if (opts.move) {
        try {
          fs.renameSync(sourcePath, dest);
        } catch {
          // different volume or file in use: copy then remove
          fs.copyFileSync(sourcePath, dest);
          fs.rmSync(sourcePath, { force: true });
        }
      } else fs.copyFileSync(sourcePath, dest);
    }
    return { size: fs.statSync(dest).size, sha256: sha256File(dest) };
  }

  putBuffer(key: string, data: Buffer | string) {
    const dest = this.abs(key);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data);
    return { size: fs.statSync(dest).size, sha256: sha256File(dest) };
  }

  exists(key: string) {
    try {
      return fs.statSync(this.abs(key)).isFile();
    } catch {
      return false;
    }
  }

  size(key: string) {
    return fs.statSync(this.abs(key)).size;
  }

  read(key: string, range?: { start: number; end: number }) {
    return fs.createReadStream(this.abs(key), range);
  }

  readBuffer(key: string) {
    return fs.readFileSync(this.abs(key));
  }

  remove(key: string) {
    const p = this.abs(key);
    if (!fs.existsSync(p)) return false;
    fs.rmSync(p, { force: true });
    return true;
  }

  localPath(key: string) {
    return this.abs(key);
  }
}

/** Storage layout. */
export const evidenceKeys = {
  resultDir(storyId: number | null, executionId: number, testRef: string) {
    const story = storyId ? `US-${storyId}` : 'regression';
    return `executions/${story}/execution-${String(executionId).padStart(3, '0')}/${testRef}`;
  },
  attemptDir(resultDir: string, attemptNo: number) {
    return `${resultDir}/attempt-${attemptNo}`;
  },
  folderFor(kind: string) {
    return kind === 'screenshot' ? 'screenshots' : kind === 'video' ? 'videos' : kind === 'trace' ? 'traces' : kind === 'log' || kind === 'page-snapshot' ? 'logs' : 'other';
  },
};

/** Safe file name inside the store (keeps the extension). */
export function storeFileName(name: string): string {
  const base = path.basename(name).replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 120);
  return base || 'file';
}
