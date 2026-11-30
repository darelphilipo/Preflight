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

const utf8 = new TextEncoder();

/**
 * UTF-8 size of a stored string.
 *
 * The packer writes a story body to IndexedDB and the cache clearer reads the
 * same body back, so both must measure it with this one helper. Otherwise the
 * "MB offline" figure and the "Freed …" receipt could disagree by a rounding
 * quirk and make the app look like it lost (or invented) storage.
 */
export function textByteLength(value: string | null | undefined): number {
  if (!value) return 0;
  return utf8.encode(value).byteLength;
}
