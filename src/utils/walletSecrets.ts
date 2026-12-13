import { key } from "@neuraiproject/neurai-jswallet";
import { forgetPrivacyWallet } from "../privacy-pool/privacyLocal";
import { forgetSilentRecord } from "../silent-payments/record";

const SEPARATOR = "|||";
const STORAGE_KEY = "mnemonic";
const SESSION_KEY = "mnemonic_session";

const STORAGE_KEY_PREFIX = "mnemonic:";
const SESSION_KEY_PREFIX = "mnemonic_session:";

function storageKeyFor(network: string): string {
  return `${STORAGE_KEY_PREFIX}${network}`;
}

function sessionKeyFor(network: string): string {
  return `${SESSION_KEY_PREFIX}${network}`;
}

const PIN_PREFIX = "pin-v3:";
const LEGACY_PREFIX = "pin-v2:";
const PBKDF2_ITERATIONS = 600_000;
const PBKDF2_SALT_BYTES = 16;
const AES_GCM_IV_BYTES = 12;
const AES_GCM_TAG_BITS = 128;

type PinEnvelope = {
  v: 2 | 3;
  alg: "PBKDF2-AES-GCM";
  hash: "SHA-256";
  it: number;
  ks: 256;
  s: string; // base64 salt
  iv: string; // base64 iv
  ct: string; // base64 ciphertext (includes GCM tag)
};

function storedBackup(network: string) {
  // Read only the first matching entry. A legacy backup or a wallet saved
  // in another storage area may belong to a different set of words.
  for (const [storage, key] of [
    [sessionStorage, sessionKeyFor(network)],
    [localStorage, storageKeyFor(network)],
    [sessionStorage, SESSION_KEY],
    [localStorage, STORAGE_KEY],
  ] as const) {
    const value = storage.getItem(key);
    if (value) return { storage, key, value };
  }
  return null;
}

export function getStoredMnemonicRaw(network: string) {
  const entry = storedBackup(network);
  return entry && { value: entry.value, location: entry.storage === localStorage ? "local" : "session" };
}

function getCryptoOrThrow(): Crypto {
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj || typeof cryptoObj.getRandomValues !== "function") {
    throw new Error("WebCrypto is required");
  }
  return cryptoObj;
}

function getSubtleOrThrow(): SubtleCrypto {
  const cryptoObj = getCryptoOrThrow();
  if (!cryptoObj.subtle) {
    throw new Error("WebCrypto is required");
  }
  return cryptoObj.subtle;
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(parts.join(""));
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  // Accept base64url as well.
  const normalized = base64
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "=");
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function utf8ToBase64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text));
}

function base64ToUtf8(base64: string): string {
  return new TextDecoder().decode(base64ToBytes(base64));
}

async function deriveAesKeyFromPin(pin: string, salt: Uint8Array) {
  const subtle = getSubtleOrThrow();
  const pinBytes = new TextEncoder().encode(pin.normalize("NFC"));
  let baseKey: CryptoKey;
  try {
    baseKey = await subtle.importKey("raw", pinBytes, "PBKDF2", false, ["deriveKey"]);
  } finally {
    pinBytes.fill(0);
  }

  return subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: new Uint8Array(salt),
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256",
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

// Authenticate the exact derivation (including the old mainnet wallet).
function binding(network: string) {
  return new TextEncoder().encode(PIN_PREFIX + network);
}

async function encryptBackup(value: string, pin: string, network: string): Promise<string> {
  const subtle = getSubtleOrThrow();
  const salt = crypto.getRandomValues(new Uint8Array(PBKDF2_SALT_BYTES));
  const iv = crypto.getRandomValues(new Uint8Array(AES_GCM_IV_BYTES));
  const key = await deriveAesKeyFromPin(pin, salt);
  const bytes = new TextEncoder().encode(value);
  try {
    const encrypted = await subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: binding(network), tagLength: AES_GCM_TAG_BITS }, key, bytes
    );
    const envelope: PinEnvelope = {
      v: 3, alg: "PBKDF2-AES-GCM", hash: "SHA-256", it: PBKDF2_ITERATIONS, ks: 256,
      s: bytesToBase64(salt), iv: bytesToBase64(iv), ct: bytesToBase64(new Uint8Array(encrypted)),
    };
    return PIN_PREFIX + utf8ToBase64(JSON.stringify(envelope));
  } finally {
    bytes.fill(0);
  }
}

export function isEncryptedBackup(raw: string): boolean {
  return raw.startsWith(PIN_PREFIX) || raw.startsWith(LEGACY_PREFIX);
}

export async function decryptBackup(raw: string, pin: string, network: string): Promise<string> {
  const subtle = getSubtleOrThrow();
  if (!isEncryptedBackup(raw)) return "";
  const legacy = raw.startsWith(LEGACY_PREFIX);
  try {
    const env = JSON.parse(base64ToUtf8(raw.slice(legacy ? LEGACY_PREFIX.length : PIN_PREFIX.length)));
    // Both wallet formats use one fixed KDF profile. Never take work factors from storage.
    if (env?.v !== (legacy ? 2 : 3) || env.alg !== "PBKDF2-AES-GCM" || env.hash !== "SHA-256" ||
        env.ks !== 256 || env.it !== PBKDF2_ITERATIONS || typeof env.s !== "string" ||
        typeof env.iv !== "string" || typeof env.ct !== "string") return "";
    const salt = base64ToBytes(env.s);
    const iv = base64ToBytes(env.iv);
    const ct = base64ToBytes(env.ct);
    if (salt.length !== PBKDF2_SALT_BYTES || iv.length !== AES_GCM_IV_BYTES ||
        ct.length <= AES_GCM_TAG_BITS / 8) return "";
    const key = await deriveAesKeyFromPin(pin, salt);
    const bytes = new Uint8Array(await subtle.decrypt({
      name: "AES-GCM", iv, tagLength: AES_GCM_TAG_BITS,
      ...(legacy ? {} : { additionalData: binding(network) }),
    }, key, ct));
    try {
      const value = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return legacy ? legacyValue(value) : value;
    } finally {
      bytes.fill(0);
    }
  } catch {
    return "";
  }
}

// Earlier wallets trimmed the whole input and used only the second field.
// Preserve the addresses they actually derived when opening an old backup.
function legacyValue(raw: string): string {
  return raw.trim().split(SEPARATOR, 2).join(SEPARATOR);
}

export function splitMnemonicAndPassphrase(value: string) {
  const i = value.indexOf(SEPARATOR);
  return i < 0
    ? { mnemonic: value.trim(), passphrase: "" }
    : { mnemonic: value.slice(0, i).trim(), passphrase: value.slice(i + SEPARATOR.length) };
}

export function storedPinMode(network: string) {
  const stored = getStoredMnemonicRaw(network);
  if (!stored) return null;
  // Unknown formats never enter plaintext migration.
  if (!isEncryptedBackup(stored.value) && key.isMnemonicValid(splitMnemonicAndPassphrase(stored.value).mnemonic)) {
    return "setup" as const;
  }
  return "unlock" as const;
}

export async function unlockBackup(pin: string, network: string, mode: "unlock" | "setup") {
  const stored = getStoredMnemonicRaw(network);
  if (!stored) throw new Error("No saved wallet on this network.");
  const value = mode === "unlock"
    ? await decryptBackup(stored.value, pin, network)
    : legacyValue(stored.value);
  const secret = splitMnemonicAndPassphrase(value);
  if (!key.isMnemonicValid(secret.mnemonic)) {
    throw new Error("Incorrect PIN or unreadable wallet backup. Check your PIN and network.");
  }
  if (getStoredMnemonicRaw(network)?.value !== stored.value) {
    throw new Error("The saved wallet changed. Reload before continuing.");
  }
  if (mode === "setup") {
    await setMnemonicWithPin(value, pin, { network, persist: stored.location === "local" });
  }
  return secret;
}

export async function setMnemonicWithPin(
  value: string, pin: string, options: { persist?: boolean; network: string }
) {
  const { network, persist = true } = options;
  if (!network || !key.isMnemonicValid(splitMnemonicAndPassphrase(value).mnemonic)) {
    throw new Error("Invalid wallet recovery words.");
  }
  if (pin.length < 6 || pin.length > 24) throw new Error("Choose a PIN of 6 to 24 characters.");
  const previous = storedBackup(network);
  if (previous && (isEncryptedBackup(previous.value) || legacyValue(previous.value) !== value)) {
    throw new Error("A wallet is already saved on this network. Reload to unlock it.");
  }
  const payload = await encryptBackup(value, pin, network);
  if (getStoredMnemonicRaw(network)?.value !== previous?.value) {
    throw new Error("The saved wallet changed. Reload before continuing.");
  }
  const storage = persist ? localStorage : sessionStorage;
  const destination = persist ? storageKeyFor(network) : sessionKeyFor(network);
  storage.setItem(destination, payload);
  // Drop only the exact legacy plaintext after a successful write.
  if (previous && previous.key !== destination && previous.storage.getItem(previous.key) === previous.value) {
    previous.storage.removeItem(previous.key);
  }
}

/**
 * Clear stored wallet secrets. With a network argument, only that network's
 * seed is removed (the user can still access other networks). Without it, all
 * stored seeds (network-specific + legacy) are removed.
 */
export function clearStoredWalletSecrets(network?: string) {
  // What the private wallet of these words keeps here (birth block, first reading of the pool) goes with them,
  // and so does the record of their silent payments.
  forgetPrivacyWallet(network);
  forgetSilentRecord(network);
  if (network) {
    const entry = storedBackup(network);
    entry?.storage.removeItem(entry.key);
    return;
  }

  // No network → wipe everything.
  const removeMatching = (storage: Storage, prefix: string, exact: string) => {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (!k) continue;
      if (k === exact || k.startsWith(prefix)) keys.push(k);
    }
    keys.forEach((k) => storage.removeItem(k));
  };
  removeMatching(localStorage, STORAGE_KEY_PREFIX, STORAGE_KEY);
  removeMatching(sessionStorage, SESSION_KEY_PREFIX, SESSION_KEY);
}

