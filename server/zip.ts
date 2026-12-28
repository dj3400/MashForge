import { fail } from "./http";

export interface ZipEntryLike {
  entryName: string;
  isDirectory: boolean;
  header: { size?: number; compressedSize?: number };
  getData(): Buffer;
}

export interface ZipReadLimits {
  maxTotalBytes: number;
  maxSingleBytes?: number;
  maxRatio?: number;
}

export function declaredZipEntrySize(entry: ZipEntryLike): number {
  const size = Number(entry.header?.size ?? 0);
  return Number.isFinite(size) && size >= 0 ? size : 0;
}

export function assertZipEntrySafe(entry: ZipEntryLike, limits: ZipReadLimits, label = entry.entryName): void {
  const declared = declaredZipEntrySize(entry);
  const compressed = Number(entry.header?.compressedSize ?? 0);
  const maxSingle = limits.maxSingleBytes ?? limits.maxTotalBytes;
  if (declared > limits.maxTotalBytes || declared > maxSingle) {
    fail(400, "ARCHIVE_TOO_LARGE", `Archive entry is too large: ${label}`);
  }
  if (declared === 0 && compressed > 1024) {
    fail(400, "INVALID_ARCHIVE", `Archive entry has an invalid size header: ${label}`);
  }
  const maxRatio = limits.maxRatio ?? 500;
  if (compressed > 0 && declared / compressed > maxRatio) {
    fail(400, "ARCHIVE_TOO_LARGE", `Archive entry has a suspicious compression ratio: ${label}`);
  }
}

export function readZipEntrySafe(entry: ZipEntryLike, limits: ZipReadLimits, label = entry.entryName): Buffer {
  assertZipEntrySafe(entry, limits, label);
  let data: Buffer;
  try {
    data = entry.getData();
  } catch {
    fail(400, "INVALID_ARCHIVE", `Could not read archive entry: ${label}`);
  }
  const maxSingle = limits.maxSingleBytes ?? limits.maxTotalBytes;
  if (data.length > limits.maxTotalBytes || data.length > maxSingle) {
    fail(400, "ARCHIVE_TOO_LARGE", `Archive entry expands beyond the allowed size: ${label}`);
  }
  return data;
}
