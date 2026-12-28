import type { Wallet } from "@neuraiproject/neurai-jswallet";
import { computeIndexEntry, type IndexEntry } from "@neuraiproject/neurai-silent-payments";
import { satoshisToDecimal } from "@/exactAmounts";
import { SilentPaymentAccount } from "@/silent-payments/account";
import { buildDirectCodePayment } from "@/silent-payments/build";
import type { ReceivedSilentPayment } from "@/silent-payments/record";
import { INDEX_PAGE, loadSilentCoins, scanSilentPayments, type ScanStart } from "@/silent-payments/scan";
import {
  coinAt,
  hashOf,
  indexBlock,
  memoryStorage,
  RECEIVER_WORDS,
  rangeMessage,
  receiverKeys,
  scanTransactionOf,
  SENDER_WORDS,
  walletWithCoins,
} from "./fixtures";

jest.setTimeout(30_000);

/** The index entry of a real 2.5 XNA payment to the receiver's code, and where it went. */
let entry: IndexEntry;
let paid: { txid: string; address: string };
beforeAll(async () => {
  const payer = await walletWithCoins(SENDER_WORDS, "xna-ecdsa-test", (address) => [coinAt(address, 4_00000000, "77")]);
  const draft = await buildDirectCodePayment(payer, receiverKeys().code, "2.5");
  const tx = scanTransactionOf(draft.signedHex, await payer.getUTXOs());
  entry = computeIndexEntry(tx, { network: "test" })!;
  paid = { txid: tx.txid, address: draft.paidAddress };
});

const INFO = { enabled: true, start_height: 10, synced_height: 12, synced_hash: hashOf(12) };

/** A node serving `pages`, keyed by "from:anchor" of getsilentpaymenttweaksrange. */
function indexNode(pages: Record<string, unknown>, info: unknown = INFO, extra: Record<string, (params: unknown[]) => unknown> = {}) {
  return jest.fn(async (method: string, params: unknown[] = []) => {
    if (method === "getsilentpaymentindexinfo") return info;
    if (method === "getsilentpaymenttweaksrange") {
      const [from, count, anchor, format] = params;
      expect([count, format]).toEqual([INDEX_PAGE, "hex"]);
      const page = pages[`${from}:${anchor}`];
      if (page === undefined) throw new Error(`no page ${from}:${anchor}`);
      return page;
    }
    if (extra[method]) return extra[method](params);
    throw new Error(`unexpected RPC ${method}`);
  });
}

const fresh: ScanStart = { scan: null, fromTip: false, payments: [] };
const tipRange = (blocks: ReturnType<typeof indexBlock>[]) => rangeMessage(blocks, { syncedHeight: 12, nextHeight: 13, status: "tip" });

describe("scanning the index", () => {
  it("reads it from its start and finds the payment, with its tweak and block", async () => {
    const rpc = indexNode({ "10:": tipRange([indexBlock(10), indexBlock(11, [entry]), indexBlock(12)]) });
    const onPage = jest.fn();
    const result = await scanSilentPayments(rpc, receiverKeys(), "test", fresh, onPage);
    expect(result?.changed).toBe(true);
    expect(result?.progress).toEqual({
      scan: { height: 12, hash: hashOf(12) },
      payments: [{ txid: paid.txid, vout: 0, address: paid.address, tweak: expect.stringMatching(/^[0-9a-f]{64}$/), height: 11 }],
      tipHeight: 12,
      incomplete: false,
    });
    expect(onPage).toHaveBeenCalledTimes(1);
  });

  it("follows the pages, anchored to the last block read, and saves after each", async () => {
    const rpc = indexNode({
      "10:": rangeMessage([indexBlock(10), indexBlock(11, [entry])], { syncedHeight: 12, nextHeight: 12, status: "more" }),
      [`12:${hashOf(11)}`]: tipRange([indexBlock(12)]),
    });
    const onPage = jest.fn();
    const result = await scanSilentPayments(rpc, receiverKeys(), "test", fresh, onPage);
    expect(onPage).toHaveBeenCalledTimes(2);
    expect(onPage.mock.calls[0][0]).toMatchObject({ scan: { height: 11 }, payments: [expect.objectContaining({ height: 11 })] });
    expect(result?.progress.scan).toEqual({ height: 12, hash: hashOf(12) });
  });

  it("resumes from the last block read without asking where the index starts", async () => {
    const found: ReceivedSilentPayment = { txid: "aa".repeat(32), vout: 0, address: paid.address, tweak: "bb".repeat(32), height: 11 };
    const rpc = indexNode({ [`13:${hashOf(12)}`]: tipRange([]) });
    const result = await scanSilentPayments(rpc, receiverKeys(), "test", { scan: { height: 12, hash: hashOf(12) }, fromTip: false, payments: [found] });
    expect(rpc.mock.calls.map(([method]) => method)).toEqual(["getsilentpaymenttweaksrange"]);
    expect(result).toEqual({ changed: false, progress: { scan: { height: 12, hash: hashOf(12) }, payments: [found], tipHeight: 12, incomplete: false } });
  });

  it("after a reorganisation, forgets the payments above the fork and reads again from there", async () => {
    const found: ReceivedSilentPayment = { txid: paid.txid, vout: 0, address: paid.address, tweak: "bb".repeat(32), height: 11 };
    const rpc = indexNode({
      [`13:${hashOf(12)}`]: { reorg: true, fork_height: 10 },
      "11:": tipRange([indexBlock(11, [], 100), indexBlock(12, [], 100)]),
    });
    const result = await scanSilentPayments(rpc, receiverKeys(), "test", { scan: { height: 12, hash: hashOf(12) }, fromTip: false, payments: [found] });
    expect(result?.changed).toBe(true);
    expect(result?.progress.payments).toEqual([]);
    expect(result?.progress.scan).toEqual({ height: 12, hash: hashOf(112) });
  });

  it("for words made here, only notes the tip", async () => {
    const rpc = indexNode({});
    const result = await scanSilentPayments(rpc, receiverKeys(), "test", { scan: null, fromTip: true, payments: [] });
    expect(result).toEqual({ changed: false, progress: { scan: { height: 12, hash: hashOf(12) }, payments: [], tipHeight: 12, incomplete: false } });
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("says when the node lacks the index or part of it, and stops when the wallet changes", async () => {
    await expect(scanSilentPayments(indexNode({}, { enabled: false }), receiverKeys(), "test", fresh)).rejects.toThrow(
      "This node does not serve the silent payment index.",
    );
    const partial = indexNode({ "10:": rangeMessage([indexBlock(10)], { syncedHeight: 12, nextHeight: 11, status: "incomplete" }) });
    expect((await scanSilentPayments(partial, receiverKeys(), "test", fresh))?.progress.incomplete).toBe(true);
    expect(await scanSilentPayments(indexNode({}), receiverKeys(), "test", fresh, undefined, () => false)).toBeNull();
  });
});

describe("the coins of the payments", () => {
  it("are the unspent XNA at their addresses, largest first, without those the mempool spends", async () => {
    const payments = [
      { txid: "01".repeat(32), vout: 0, address: "tnq1ra", tweak: "", height: 1 },
      { txid: "02".repeat(32), vout: 0, address: "tnq1ra", tweak: "", height: 1 },
      { txid: "03".repeat(32), vout: 1, address: "tnq1rb", tweak: "", height: 2 },
    ];
    const utxo = (txid: string, address: string, satoshis: number, assetName?: string) => ({ txid, outputIndex: 0, address, script: "", satoshis, height: 5, assetName });
    const rpc = jest.fn(async (method: string, params: unknown[]) => {
      expect(params).toEqual([{ addresses: ["tnq1ra", "tnq1rb"] }]);
      if (method === "getaddressutxos") {
        return [
          utxo("01".repeat(32), "tnq1ra", 1_00000000),
          utxo("02".repeat(32), "tnq1ra", 3_00000000),
          utxo("03".repeat(32), "tnq1rb", 2_00000000, "XNA"),
          utxo("04".repeat(32), "tnq1ra", 5, "TOKEN"),
          utxo("05".repeat(32), "tnq1rc", 9_00000000),
        ];
      }
      return [{ prevtxid: "02".repeat(32), prevout: 0 }];
    });
    const coins = await loadSilentCoins(rpc, payments);
    expect(coins.map((c) => [c.txid.slice(0, 2), c.assetName, c.value])).toEqual([
      ["03", "XNA", satoshisToDecimal(2_00000000n)],
      ["01", "XNA", satoshisToDecimal(1_00000000n)],
    ]);
    expect(await loadSilentCoins(jest.fn(), [])).toEqual([]);
  });
});

describe("the account of a wallet", () => {
  const ecdsaWallet = (rpc: jest.Mock) =>
    ({ network: "xna-ecdsa-test", baseCurrency: "XNA", _mnemonic: RECEIVER_WORDS, _passphrase: "", rpc, sendRawTransaction: jest.fn() }) as unknown as Wallet;
  const coinNode = () => ({
    getaddressutxos: () => [{ txid: paid.txid, outputIndex: 0, address: paid.address, script: "", satoshis: 2_50000000, height: 11 }],
    getaddressmempool: () => [],
  });

  it("finds the payments and their coins, and keeps them encrypted for the next visit", async () => {
    const storage = memoryStorage();
    const pages = {
      "10:": tipRange([indexBlock(10), indexBlock(11, [entry]), indexBlock(12)]),
      [`13:${hashOf(12)}`]: tipRange([]),
    };
    const rpc = indexNode(pages, INFO, coinNode());
    const account = new SilentPaymentAccount(ecdsaWallet(rpc), { storage });
    await account.refresh();
    expect(account.getState()).toMatchObject({
      canReceive: true,
      code: receiverKeys().code,
      payments: [expect.objectContaining({ txid: paid.txid, height: 11 })],
      coins: [expect.objectContaining({ txid: paid.txid, assetName: "XNA" })],
      balance: satoshisToDecimal(2_50000000n),
      scannedHeight: 12,
      tipHeight: 12,
      scanning: false,
      error: null,
    });
    const stored = storage.items.get("silent_payments:xna-ecdsa-test")!;
    expect(stored).toBeDefined();
    expect(stored).not.toContain(paid.address);

    // The next visit starts from the record: nothing is read twice.
    const again = indexNode(pages, INFO, coinNode());
    const next = new SilentPaymentAccount(ecdsaWallet(again), { storage });
    await next.refresh();
    expect(again.mock.calls.filter(([m]) => m === "getsilentpaymenttweaksrange").map(([, p]) => p?.[0])).toEqual([13]);
    expect(again.mock.calls.some(([m]) => m === "getsilentpaymentindexinfo")).toBe(false);
    expect(next.getState().payments).toHaveLength(1);
  });

  it("starts at the tip for words made here, and keeps a failure for the next try without rejecting", async () => {
    const tip = new SilentPaymentAccount(ecdsaWallet(indexNode({}, INFO, coinNode())), { storage: memoryStorage(), startAtTip: true });
    await tip.refresh();
    expect(tip.getState()).toMatchObject({ scannedHeight: 12, payments: [] });

    const down = jest.fn(async () => {
      throw new Error("connect ECONNREFUSED");
    });
    const failing = new SilentPaymentAccount(ecdsaWallet(down), { storage: memoryStorage() });
    await expect(failing.refresh()).resolves.toBeUndefined();
    expect(failing.getState()).toMatchObject({ scanning: false, error: expect.any(String) });
  });

  it("of a Legacy wallet has no code, and asks the node nothing until a payment is recorded", async () => {
    const rpc = jest.fn();
    const storage = memoryStorage();
    const wallet = { network: "xna-legacy-test", baseCurrency: "XNA", _mnemonic: RECEIVER_WORDS, _passphrase: "", rpc } as unknown as Wallet;
    const account = new SilentPaymentAccount(wallet, { storage });
    await account.refresh();
    expect(rpc).not.toHaveBeenCalled();
    expect(account.getState()).toMatchObject({ canReceive: false, code: null });

    const send = { firstTxid: "f1".repeat(32), first: "00", secondTxid: "f2".repeat(32), second: "00", bridge: "tnq1rbridge", to: receiverKeys().code, amountSats: "150000000", createdAt: 1 };
    await account.recordChainedSend(send);
    expect(account.getState().chained).toEqual([send]);
    // The network shows the second transaction at the bridge: the payment is complete and leaves the record.
    rpc.mockImplementation(async (method: string) => (method === "getaddressdeltas" ? [{ txid: send.firstTxid }, { txid: send.secondTxid }] : []));
    await account.refresh();
    expect(account.getState().chained).toEqual([]);
  });

  it("once disposed, writes nothing more", async () => {
    const storage = memoryStorage();
    const wallet = { network: "xna-legacy-test", baseCurrency: "XNA", _mnemonic: RECEIVER_WORDS, _passphrase: "", rpc: jest.fn() } as unknown as Wallet;
    const account = new SilentPaymentAccount(wallet, { storage });
    account.dispose();
    const send = { firstTxid: "f1".repeat(32), first: "00", secondTxid: "f2".repeat(32), second: "00", bridge: "b", to: "c", amountSats: "1", createdAt: 1 };
    await expect(account.recordChainedSend(send)).rejects.toThrow("The wallet was closed.");
    expect(storage.items.size).toBe(0);
  });
});
