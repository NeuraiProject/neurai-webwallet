/**
 * What this browser keeps about the silent payments of the words of a
 * network: the payments found to their code (each with its tweak, which with
 * the spend key gives the payment's private key), how far the node's index
 * was read, and two-step payments that are not complete yet.
 *
 * The record is encrypted (AES-GCM) with a key derived from the scan private
 * key of the words, so storage read without the words reveals nothing, and
 * the record of other words is never taken for this one: it does not decrypt.
 * It sits beside the words and goes with them (clearStoredWalletSecrets).
 */
import { decryptRecord, deriveRecordKey, encryptRecord } from "../utils/encryptedRecord";
import { normalizeChainedSends, type ChainedSend } from "./chainedSends";

/** A payment to the wallet's code. `tweak` is secret: with the spend key it gives the private key of the output. */
export type ReceivedSilentPayment = { txid: string; vout: number; address: string; tweak: string; height: number };

/** An index block: the anchor of the next request. */
export type ScanPoint = { height: number; hash: string };

export interface SilentRecord {
  /** The wallet's own payment code, compared again after decryption. */
  code: string;
  /** Last index block read; null before the first scan. */
  scan: ScanPoint | null;
  /** Words made here: nothing paid their code before, so the first scan starts at the tip. */
  fromTip: boolean;
  payments: ReceivedSilentPayment[];
  chained: ChainedSend[];
}

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

const PREFIX = "silent_payments:";

const defaultStorage = (): StorageLike => globalThis.localStorage;

export function emptySilentRecord(code: string, fromTip: boolean): SilentRecord {
  return { code, scan: null, fromTip, payments: [], chained: [] };
}

export function recordKey(scanPrivateKey: Uint8Array): Promise<CryptoKey> {
  return deriveRecordKey(scanPrivateKey, "silent-payments/local-record/v1");
}

const isHash = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const isHeight = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

function normalizePayments(value: unknown): ReceivedSilentPayment[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (p) =>
        !!p &&
        isHash(p.txid) &&
        isHeight(p.vout) &&
        typeof p.address === "string" &&
        p.address.length > 0 &&
        isHash(p.tweak) &&
        isHeight(p.height),
    )
    .map((p) => ({ txid: p.txid, vout: p.vout, address: p.address, tweak: p.tweak, height: p.height }));
}

/** The record from its decrypted JSON, or null when it is not one of `code`. */
function readRecord(json: unknown, code: string): SilentRecord | null {
  if (!json || typeof json !== "object") return null;
  const value = json as Record<string, unknown>;
  if (value.code !== code) return null;
  const scan = value.scan as Record<string, unknown> | null;
  return {
    code,
    scan: scan && isHeight(scan.height) && isHash(scan.hash) ? { height: scan.height, hash: scan.hash } : null,
    fromTip: value.fromTip === true,
    payments: normalizePayments(value.payments),
    chained: normalizeChainedSends(value.chained),
  };
}

/** Whether a record is stored for `network`, without reading it. */
export function hasSilentRecord(network: string, storage: StorageLike = defaultStorage()): boolean {
  return !!storage.getItem(PREFIX + network);
}

/**
 * The record of `keys` for `network`, or null when there is none, when it
 * belongs to other words (it does not decrypt) or when it is damaged.
 */
export async function loadSilentRecord(
  network: string,
  key: CryptoKey,
  code: string,
  storage: StorageLike = defaultStorage(),
): Promise<SilentRecord | null> {
  const stored = storage.getItem(PREFIX + network);
  if (!stored) return null;
  try {
    return readRecord(await decryptRecord(key, PREFIX + network, stored), code);
  } catch {
    return null;
  }
}

/**
 * Writes the record of `network`, replacing whatever was there. Rejects when
 * the browser refuses the write, or when `wanted` turns false while the record
 * is encrypted: a wallet closed meanwhile has had its record dropped, and
 * writing it now would bring it back.
 */
export async function saveSilentRecord(
  network: string,
  key: CryptoKey,
  record: SilentRecord,
  storage: StorageLike = defaultStorage(),
  wanted: () => boolean = () => true,
): Promise<void> {
  const encrypted = await encryptRecord(key, PREFIX + network, record);
  if (!wanted()) throw new Error("The wallet was closed.");
  storage.setItem(PREFIX + network, encrypted);
}

/** Drops the record of a network, or of every network. */
export function forgetSilentRecord(network?: string, storage: StorageLike = defaultStorage()): void {
  if (network) {
    storage.removeItem(PREFIX + network);
    return;
  }
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(PREFIX)) keys.push(key);
  }
  keys.forEach((key) => storage.removeItem(key));
}
