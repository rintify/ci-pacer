import { gzipSync } from "node:zlib";

// Gzip normally records the build OS. Use the portable "unknown" marker so
// Windows and Linux produce identical release, fallback and rollback bytes.
export function portableGzip(input) {
  const bytes = gzipSync(input, { level: 9 });
  bytes[9] = 255;
  return bytes;
}
