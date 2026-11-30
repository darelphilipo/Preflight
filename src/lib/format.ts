/**
 * Human storage size — KB below a megabyte so tiny packs never read as "0 MB".
 *
 * Shared by the boarding card's storage meter and the cache-clearing controls so
 * "freed" and "used" can never be formatted differently.
 */
export function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 MB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const megabytes = bytes / (1024 * 1024);
  return `${megabytes < 10 ? megabytes.toFixed(1) : Math.round(megabytes)} MB`;
}
