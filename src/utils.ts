import { displayRaw, toRawInteger } from "./exactAmounts";
import { Wallet } from "@neuraiproject/neurai-jswallet";
import { IAsset } from "./Types";
import { forgetPrivacyWallet } from "./privacy-pool/privacyLocal";
import { forgetSilentRecord } from "./silent-payments/record";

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

const PIN_PREFIX = "pin-v2:";
const PBKDF2_ITERATIONS = 600_000;
const PBKDF2_SALT_BYTES = 16;
const AES_GCM_IV_BYTES = 12;
const AES_GCM_TAG_BITS = 128;

type PinV2Envelope = {
  v: 2;
  alg: "PBKDF2-AES-GCM";
  hash: "SHA-256";
  it: number;
  ks: 256;
  s: string; // base64 salt
  iv: string; // base64 iv
  ct: string; // base64 ciphertext (includes GCM tag)
};

export type StoredSecretLocation = "local" | "session";

export type MempoolAsset = {
  assetName?: string;
  satoshis?: number | string | bigint;
};

export function normalizeAssetName(value?: string | null): string {
  return (value ?? "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .trim()
    .toUpperCase();
}

export function isBaseAssetName(assetName?: string | null, baseCurrency?: string | null): boolean {
  const normalizedAsset = normalizeAssetName(assetName);
  if (!normalizedAsset) {
    return false;
  }
  const normalizedBase = normalizeAssetName(baseCurrency);
  if (!normalizedBase) {
    return normalizedAsset === "XNA";
  }
  return normalizedAsset === normalizedBase;
}

export function getStoredMnemonicRaw(
  network?: string
): { location: StoredSecretLocation; value: string } | null {
  // Prefer network-specific keys; fall back to legacy unsuffixed keys so
  // existing users don't lose access until they re-save under the new scheme.
  const networkSession = network ? sessionStorage.getItem(sessionKeyFor(network)) : null;
  if (networkSession && networkSession.length > 0) {
    return { location: "session", value: networkSession };
  }

  const networkLocal = network ? localStorage.getItem(storageKeyFor(network)) : null;
  if (networkLocal && networkLocal.length > 0) {
    return { location: "local", value: networkLocal };
  }

  const sessionRaw = sessionStorage.getItem(SESSION_KEY);
  if (sessionRaw && sessionRaw.length > 0) {
    return { location: "session", value: sessionRaw };
  }

  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw && raw.length > 0) {
    return { location: "local", value: raw };
  }

  return null;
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

async function deriveAesKeyFromPin(pin: string, salt: Uint8Array, iterations: number) {
  const subtle = getSubtleOrThrow();
  const pinBytes = new TextEncoder().encode(pin.normalize("NFC"));
  const baseKey = await subtle.importKey("raw", pinBytes, { name: "PBKDF2" }, false, ["deriveKey"]);

  return subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: new Uint8Array(salt),
      iterations,
      hash: "SHA-256",
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export async function encryptPinV2(plaintext: string, pin: string): Promise<string> {
  const subtle = getSubtleOrThrow();
  const cryptoObj = getCryptoOrThrow();
  const salt = cryptoObj.getRandomValues(new Uint8Array(PBKDF2_SALT_BYTES));
  const iv = cryptoObj.getRandomValues(new Uint8Array(AES_GCM_IV_BYTES));

  const key = await deriveAesKeyFromPin(pin, salt, PBKDF2_ITERATIONS);
  const ptBytes = new TextEncoder().encode(plaintext);

  const ct = await subtle.encrypt(
    { name: "AES-GCM", iv, tagLength: AES_GCM_TAG_BITS },
    key,
    ptBytes
  );

  const env: PinV2Envelope = {
    v: 2,
    alg: "PBKDF2-AES-GCM",
    hash: "SHA-256",
    it: PBKDF2_ITERATIONS,
    ks: 256,
    s: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(ct)),
  };

  return `${PIN_PREFIX}${utf8ToBase64(JSON.stringify(env))}`;
}

export async function decryptPinV2(payload: string, pin: string): Promise<string> {
  const subtle = getSubtleOrThrow();
  const b64 = payload.startsWith(PIN_PREFIX) ? payload.slice(PIN_PREFIX.length) : payload;
  const json = base64ToUtf8(b64);
  const env = JSON.parse(json) as Partial<PinV2Envelope>;

  if (env.v !== 2 || env.alg !== "PBKDF2-AES-GCM" || env.hash !== "SHA-256" || env.ks !== 256) {
    return "";
  }
  if (typeof env.it !== "number" || env.it <= 0) return "";
  if (typeof env.s !== "string" || typeof env.iv !== "string" || typeof env.ct !== "string") return "";

  const salt = base64ToBytes(env.s);
  const iv = base64ToBytes(env.iv);
  const ct = base64ToBytes(env.ct);

  try {
    const key = await deriveAesKeyFromPin(pin, salt, env.it);
    const pt = await subtle.decrypt({ name: "AES-GCM", iv, tagLength: AES_GCM_TAG_BITS }, key, ct);
    return new TextDecoder().decode(new Uint8Array(pt));
  } catch {
    return "";
  }
}

export function splitMnemonicAndPassphrase(fullData: string): { mnemonic: string; passphrase: string } {
  const trimmed = (fullData || "").trim();
  if (!trimmed) return { mnemonic: "", passphrase: "" };
  if (trimmed.includes(SEPARATOR)) {
    const [mnemonic, passphrase] = trimmed.split(SEPARATOR);
    return { mnemonic: mnemonic || "", passphrase: passphrase || "" };
  }
  return { mnemonic: trimmed, passphrase: "" };
}

export function hasStoredMnemonic(network: string): boolean {
  return !!getStoredMnemonicRaw(network);
}

export function isStoredMnemonicPinProtected(network: string): boolean {
  const found = getStoredMnemonicRaw(network);
  return !!found?.value?.startsWith(PIN_PREFIX);
}

export async function decryptStoredMnemonicDataWithPin(
  pin: string,
  network: string
): Promise<string> {
  const found = getStoredMnemonicRaw(network);
  if (!found) return "";

  const raw = found.value;

  if (raw.startsWith(PIN_PREFIX)) {
    return decryptPinV2(raw, pin);
  }

  return raw;
}

export async function setMnemonicWithPin(
  mnemonicData: string,
  pin: string,
  options: { persist?: boolean; network: string }
) {
  const value = (mnemonicData || "").trim();
  const persist = options.persist ?? true;
  const storage = persist ? localStorage : sessionStorage;
  const key = persist ? storageKeyFor(options.network) : sessionKeyFor(options.network);
  const otherStorage = persist ? sessionStorage : localStorage;
  const otherKey = persist ? sessionKeyFor(options.network) : storageKeyFor(options.network);

  if (!value) {
    storage.removeItem(key);
    otherStorage.removeItem(otherKey);
    return;
  }

  const payload = await encryptPinV2(value, pin);
  storage.setItem(key, payload);
  otherStorage.removeItem(otherKey);

  // The legacy unsuffixed key is no longer the source of truth for this
  // network; remove it to avoid stale fallback reads.
  localStorage.removeItem(STORAGE_KEY);
  sessionStorage.removeItem(SESSION_KEY);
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
    localStorage.removeItem(storageKeyFor(network));
    sessionStorage.removeItem(sessionKeyFor(network));
    // Legacy keys acted as a fallback for this network — drop them so they
    // don't reappear after a sign-out.
    localStorage.removeItem(STORAGE_KEY);
    sessionStorage.removeItem(SESSION_KEY);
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

// Legacy exports kept to avoid breaking older imports (use the PIN-based helpers above).
export function getMnemonic(): string {
  const found = getStoredMnemonicRaw();
  if (!found) return "";
  return found.value;
}

export function getMnemonicAndPassphrase(): { mnemonic: string; passphrase: string } {
  const raw = getMnemonic();
  if (raw.startsWith(PIN_PREFIX)) {
    return { mnemonic: "", passphrase: "" };
  }
  return splitMnemonicAndPassphrase(raw);
}

export function setMnemonic(_value: string, options?: { persist?: boolean }) {
  const value = (_value || "").trim();
  const persist = options?.persist ?? true;
  const storage = persist ? localStorage : sessionStorage;
  const key = persist ? STORAGE_KEY : SESSION_KEY;
  const otherStorage = persist ? sessionStorage : localStorage;
  const otherKey = persist ? SESSION_KEY : STORAGE_KEY;

  if (!value) {
    storage.removeItem(key);
    otherStorage.removeItem(otherKey);
    return;
  }

  storage.setItem(key, value);
  otherStorage.removeItem(otherKey);
}
export function getAssetBalanceIncludingMempool(
  wallet: Wallet,
  assets: IAsset[],
  mempool: MempoolAsset[] | null
) {
  const raw: Record<string, bigint> = Object.create(null);
  for (const asset of assets) {
    if (asset?.assetName && !isBaseAssetName(asset.assetName, wallet.baseCurrency)) {
      raw[asset.assetName] = toRawInteger(asset.balance);
    }
  }
  for (const item of mempool ?? []) {
    if (item.assetName && !isBaseAssetName(item.assetName, wallet.baseCurrency) &&
        item.satoshis !== undefined) {
      raw[item.assetName] = (raw[item.assetName] ?? 0n) + toRawInteger(item.satoshis);
    }
  }
  return Object.fromEntries(
    Object.entries(raw).map(([name, value]) => [name, displayRaw(value)])
  );
}

export function getAssetBalanceFromMempool(assetName: string, mempool: MempoolAsset[] | null) {
  let pending = 0n;
  for (const item of mempool ?? []) {
    if (item.assetName === assetName && item.satoshis !== undefined) {
      pending += toRawInteger(item.satoshis);
    }
  }
  return displayRaw(pending);
}

export const WALLET_ADDRESS = "- Wallet address (first address in wallet)";
