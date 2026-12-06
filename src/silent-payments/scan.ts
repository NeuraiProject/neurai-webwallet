/**
 * Finding the payments to the wallet's code in the node's NIP-047 index, and
 * the coins they left. The node serves the same index to every wallet: what
 * the wallet asks for never says which payments are its own, except when it
 * asks for the coins of the addresses it found.
 */
import {
  bytesToHex,
  decodeIndexMessage,
  parseIndexResponse,
  scanTweaks,
  type NetworkName,
  type RangeStatus,
  type ScanKeys,
} from "@neuraiproject/neurai-silent-payments";
import type { CoinUtxo } from "../coinControlWallet";
import { satoshisToDecimal, toRawInteger } from "../exactAmounts";
import type { ReceivedSilentPayment, ScanPoint } from "./record";

/** Index blocks per request: the most the node serves at once. */
export const INDEX_PAGE = 1000;

export type Rpc = (method: string, params: unknown[]) => Promise<unknown>;

type IndexInfo = { enabled?: boolean; start_height?: number; synced_height?: number; synced_hash?: string };

export interface ScanProgress {
  scan: ScanPoint | null;
  payments: ReceivedSilentPayment[];
  /** Height of the index's tip when it last answered. */
  tipHeight: number | null;
  /** The node said it lacks part of the index: payments there may be missing. */
  incomplete: boolean;
}

export interface ScanStart {
  scan: ScanPoint | null;
  fromTip: boolean;
  payments: ReceivedSilentPayment[];
}

/**
 * Reads the index from the block after `start.scan` up to the node's tip and
 * adds the payments to `keys` found there. Before the first scan it starts at
 * the beginning of the index, or, with `fromTip`, only notes the tip: words
 * made here received nothing before. `onPage` gets the state after every
 * page, so a long first scan resumes where it stopped. A reorganisation drops
 * the payments above the fork and reads again from there. Resolves to null
 * when `isCurrent` turns false (the wallet changed meanwhile).
 */
export async function scanSilentPayments(
  rpc: Rpc,
  keys: ScanKeys,
  network: NetworkName,
  start: ScanStart,
  onPage: (progress: ScanProgress) => void | Promise<void> = () => {},
  isCurrent: () => boolean = () => true,
): Promise<{ changed: boolean; progress: ScanProgress } | null> {
  const chain = { network };
  const progress: ScanProgress = { scan: start.scan, payments: start.payments, tipHeight: null, incomplete: false };
  let next: number;
  let anchor = "";
  if (progress.scan) {
    next = progress.scan.height + 1;
    anchor = progress.scan.hash;
  } else {
    const info = (await rpc("getsilentpaymentindexinfo", [])) as IndexInfo | null;
    if (!isCurrent()) return null;
    if (!info?.enabled) throw new Error("This node does not serve the silent payment index.");
    if (!Number.isSafeInteger(info.start_height) || !Number.isSafeInteger(info.synced_height) || typeof info.synced_hash !== "string") {
      throw new Error("Unexpected silent payment index information.");
    }
    progress.tipHeight = info.synced_height!;
    if (start.fromTip) {
      progress.scan = { height: info.synced_height!, hash: info.synced_hash };
      await onPage({ ...progress });
      return { changed: false, progress };
    }
    next = info.start_height!;
  }

  let changed = false;
  for (;;) {
    const raw = await rpc("getsilentpaymenttweaksrange", [next, INDEX_PAGE, anchor, "hex"]);
    if (!isCurrent()) return null;
    // A reorganisation is answered in JSON even when hex was asked for.
    const page = typeof raw === "string" ? decodeIndexMessage(raw, chain) : parseIndexResponse(raw, chain);
    if (page.type === "reorg") {
      // Payments above the fork may be gone: forget them and read again from there.
      const kept = progress.payments.filter((p) => p.height <= page.forkHeight);
      changed = changed || kept.length !== progress.payments.length;
      progress.payments = kept;
      next = page.forkHeight + 1;
      anchor = "";
      continue;
    }
    if (page.type !== "range") throw new Error("Unexpected silent payment index answer.");
    progress.tipHeight = page.syncedHeight;
    for (const p of scanTweaks(page.blocks, keys, chain)) {
      if (progress.payments.some((q) => q.txid === p.txid && q.vout === p.vout)) continue;
      progress.payments = [
        ...progress.payments,
        { txid: p.txid, vout: p.vout, address: p.address, tweak: bytesToHex(p.tweak), height: p.height ?? 0 },
      ];
      changed = true;
    }
    const last = page.blocks[page.blocks.length - 1];
    if (last) {
      progress.scan = { height: last.height, hash: last.hash };
      anchor = last.hash;
    }
    next = page.nextHeight;
    progress.incomplete = isIncomplete(page.status);
    await onPage({ ...progress });
    if (page.status !== "more" || page.blocks.length === 0) break;
  }
  return { changed, progress };
}

const isIncomplete = (status: RangeStatus) => status === "incomplete";

type AddressUtxo = { address: string; assetName?: string; txid: string; outputIndex: number; script: string; satoshis: number | string; height?: number };
type AddressMempoolEntry = { prevtxid?: string; prevout?: number };

/**
 * Unspent XNA on the payment addresses, largest first, without the ones a
 * transaction in the mempool already spends. Confirmed coins only: a payment
 * is found once it is in a block.
 */
export async function loadSilentCoins(rpc: Rpc, payments: ReceivedSilentPayment[]): Promise<CoinUtxo[]> {
  const addresses = [...new Set(payments.map((p) => p.address))];
  if (addresses.length === 0) return [];
  const [utxos, mempool] = (await Promise.all([
    rpc("getaddressutxos", [{ addresses }]),
    rpc("getaddressmempool", [{ addresses }]),
  ])) as [AddressUtxo[] | null, AddressMempoolEntry[] | null];
  const spent = new Set((mempool ?? []).filter((m) => m.prevtxid).map((m) => `${m.prevtxid}:${m.prevout}`));
  const own = new Set(addresses);
  return (utxos ?? [])
    .filter((u) => own.has(u.address) && (!u.assetName || u.assetName === "XNA"))
    .filter((u) => toRawInteger(u.satoshis) > 0n && !spent.has(`${u.txid}:${u.outputIndex}`))
    .map((u) => ({ ...u, assetName: "XNA", value: satoshisToDecimal(toRawInteger(u.satoshis)) }) as CoinUtxo)
    .sort((a, b) => {
      const d = toRawInteger(b.satoshis) - toRawInteger(a.satoshis);
      return d > 0n ? 1 : d < 0n ? -1 : 0;
    });
}

/** The payment received at `address`: its tweak gives the address's private key. */
export function paymentFor(payments: ReceivedSilentPayment[], address: string): ReceivedSilentPayment | undefined {
  return payments.find((p) => p.address === address);
}
