// Base64url (RFC 4648 §5) helpers shared by the browser (applicationServerKey)
// and the Workers (subscription keys, JWT segments, record headers).

export function base64UrlToUint8Array(base64Url: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(base64Url)) {
    throw new Error("invalid base64url input");
  }
  // Both `atob` (browser) and Node's global `atob` accept unpadded input only
  // once re-padded; normalize here.
  const base64 = base64Url.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64.padEnd(
    base64.length + ((4 - (base64.length % 4)) % 4),
    "=",
  );
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function uint8ArrayToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
