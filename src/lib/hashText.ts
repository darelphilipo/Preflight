/** A short stable key for a string. Not for security. */
export function hashText(input: string): string {
  let hashA = 0x811c9dc5;
  let hashB = 0x9e3779b9;

  for (let index = 0; index < input.length; index += 1) {
    const code = input.charCodeAt(index);
    hashA ^= code;
    hashA = Math.imul(hashA, 0x01000193);
    hashB = Math.imul(hashB ^ code, 0x85ebca6b);
    hashB ^= hashB >>> 13;
  }

  return (
    (hashA >>> 0).toString(16).padStart(8, "0") +
    (hashB >>> 0).toString(16).padStart(8, "0")
  ).slice(0, 12);
}
