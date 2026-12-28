const VERSION = 1;
const IV_BYTES = 12;
const utf8 = (text: string) => new TextEncoder().encode(text);

function subtleOrThrow(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("WebCrypto is required");
  return subtle;
}

/** Use a separate HKDF context for each kind of wallet record. */
export async function deriveRecordKey(secret: Uint8Array, context: string): Promise<CryptoKey> {
  const subtle = subtleOrThrow();
  const bytes = new Uint8Array(secret);
  const base = await subtle.importKey("raw", bytes, "HKDF", false, ["deriveKey"]).finally(() => bytes.fill(0));
  return subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: utf8("neurai-webwallet"), info: utf8(context) },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function encryptRecord(key: CryptoKey, name: string, value: unknown): Promise<string> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const cipher = await subtleOrThrow().encrypt(
    { name: "AES-GCM", iv, additionalData: utf8(name) }, key, utf8(JSON.stringify(value)),
  );
  return JSON.stringify({ v: VERSION, iv: toBase64(iv), ct: toBase64(new Uint8Array(cipher)) });
}

export async function decryptRecord(key: CryptoKey, name: string, stored: string): Promise<unknown> {
  const envelope = JSON.parse(stored);
  if (envelope?.v !== VERSION || typeof envelope.iv !== "string" || typeof envelope.ct !== "string") {
    throw new Error("Invalid encrypted wallet record.");
  }
  const plain = await subtleOrThrow().decrypt(
    { name: "AES-GCM", iv: fromBase64(envelope.iv), additionalData: utf8(name) }, key, fromBase64(envelope.ct),
  );
  return JSON.parse(new TextDecoder().decode(plain));
}
