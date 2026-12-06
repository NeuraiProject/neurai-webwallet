/**
 * Shared pieces of the silent payment tests: real keys and wallets of two
 * BIP39 test vectors, coins with real scripts, and the node's index messages
 * built byte for byte, so every payment a test builds is checked the way a
 * receiver and the node would read it.
 */
import NeuraiWallet, { type Wallet } from "@neuraiproject/neurai-jswallet";
import { computeTxid, encodeDestinationScript, parseTransaction } from "@neuraiproject/neurai-create-transaction";
import {
  bytesToHex,
  deriveKeysFromMnemonic,
  encodeIndexBlock,
  getContext,
  hexToBytes,
  type IndexBlock,
  type ScanTransaction,
} from "@neuraiproject/neurai-silent-payments";
import type { CoinUtxo } from "@/coinControlWallet";
import type { StorageLike } from "@/silent-payments/record";

export const SENDER_WORDS = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
export const RECEIVER_WORDS = "legal winner thank year wave sausage worth useful legal winner thank yellow";

let receiver: ReturnType<typeof deriveKeysFromMnemonic> | null = null;
/** NIP-047 keys of RECEIVER_WORDS on testnet (PBKDF2 runs once per test file). */
export function receiverKeys() {
  receiver ??= deriveKeysFromMnemonic(RECEIVER_WORDS, "", "test");
  return receiver;
}

export const scriptOf = (address: string) => bytesToHex(encodeDestinationScript(address));

/** A coin of `satoshis` at `address`, in a made-up transaction. */
export function coinAt(address: string, satoshis: number, txidByte = "11", outputIndex = 0): CoinUtxo {
  return {
    txid: txidByte.repeat(32),
    outputIndex,
    address,
    assetName: "XNA",
    script: scriptOf(address),
    satoshis,
    value: satoshis / 1e8,
    height: 100,
  } as CoinUtxo;
}

/** A node without a fee estimate: payments use jswallet's default rate, 0.05 XNA per 1,000 vbytes. */
export function nodeWithoutEstimate(extra: Record<string, (params: unknown[]) => unknown> = {}) {
  return jest.fn(async (method: string, params: unknown[] = []) => {
    if (method === "estimatesmartfee") return { errors: ["Insufficient data or no feerate found"], blocks: 20 };
    if (extra[method]) return extra[method](params);
    throw new Error(`unexpected RPC ${method}`);
  });
}

/**
 * A real jswallet instance of `words` (keys and addresses), offline, whose
 * coins are `coins(address)` at its first receive address.
 */
export async function walletWithCoins(
  words: string,
  network: Wallet["network"],
  coins: (address: string) => CoinUtxo[],
  rpc = nodeWithoutEstimate(),
): Promise<Wallet> {
  const wallet = await NeuraiWallet.createInstance({ mnemonic: words, network, offlineMode: true, minAmountOfAddresses: 1 });
  const own = coins(wallet.getAddresses()[0]);
  Object.assign(wallet, {
    rpc,
    getUTXOs: async () => own,
    getAssetUTXOs: async () => [],
    getMempool: async () => [],
    getUTXOsInMempool: async () => [],
  });
  return wallet;
}

/** What a receiver scans of a signed transaction: its inputs with their witnesses and the scripts they spend. */
export function scanTransactionOf(signedHex: string, spent: { script: string }[]): ScanTransaction {
  const tx = parseTransaction(signedHex);
  return {
    txid: computeTxid(signedHex),
    version: tx.version,
    inputs: tx.inputs.map((input, n) => ({
      txid: input.txid,
      vout: input.vout,
      witness: input.witness ?? [],
      prevoutScript: spent[n].script,
    })),
    outputs: tx.outputs.map((output) => ({ script: output.scriptPubKeyHex, valueSat: output.valueSats })),
  };
}

export const outputsOf = (signedHex: string) => parseTransaction(signedHex).outputs;

/** A block hash made of one repeated byte. */
export const hashOf = (byte: number) => byte.toString(16).padStart(2, "0").repeat(32);

/** An index block at `height` with `entries`, chained to the hash of the block below. */
export function indexBlock(height: number, entries: IndexBlock["entries"] = [], salt = 0): IndexBlock {
  return { height, hash: hashOf((height + salt) % 256), prev: hashOf((height - 1 + salt) % 256), entries, spent: [] };
}

const u32 = (n: number) => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, n, true);
  return bytes;
};
const RANGE_STATUS = ["more", "tip", "wait", "incomplete"] as const;

/**
 * getsilentpaymenttweaksrange in "hex": "NSPT" || format 1 || type 2 (range) ||
 * context of testnet || snapshot || synced and next heights || status ||
 * blocks, as the node writes it.
 */
export function rangeMessage(
  blocks: IndexBlock[],
  { syncedHeight, nextHeight, status }: { syncedHeight: number; nextHeight: number; status: (typeof RANGE_STATUS)[number] },
): string {
  const tip = blocks[blocks.length - 1] ?? indexBlock(syncedHeight);
  const parts = [
    Uint8Array.of(0x4e, 0x53, 0x50, 0x54, 1, 2),
    getContext({ network: "test" }),
    u32(tip.height),
    hexToBytes(tip.hash).reverse(),
    u32(syncedHeight),
    u32(nextHeight),
    Uint8Array.of(RANGE_STATUS.indexOf(status)),
    Uint8Array.of(blocks.length),
    ...blocks.map(encodeIndexBlock),
  ];
  const out = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return bytesToHex(out);
}

/** localStorage stand-in. */
export function memoryStorage(): StorageLike & { items: Map<string, string> } {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, String(value)),
    removeItem: (key) => void items.delete(key),
    key: (index) => [...items.keys()][index] ?? null,
    get length() {
      return items.size;
    },
  };
}
