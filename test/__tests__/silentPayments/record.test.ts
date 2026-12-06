import { deriveKeysFromMnemonic } from "@neuraiproject/neurai-silent-payments";
import {
  emptySilentRecord,
  forgetSilentRecord,
  hasSilentRecord,
  loadSilentRecord,
  recordKey,
  saveSilentRecord,
  type SilentRecord,
} from "@/silent-payments/record";
import { memoryStorage, receiverKeys, SENDER_WORDS } from "./fixtures";

const NETWORK = "xna-ecdsa-test";

function sampleRecord(code: string): SilentRecord {
  return {
    code,
    scan: { height: 87475, hash: "ab".repeat(32) },
    fromTip: false,
    payments: [{ txid: "cd".repeat(32), vout: 1, address: "tnq1rpayment", tweak: "ef".repeat(32), height: 87000 }],
    chained: [
      { firstTxid: "01".repeat(32), first: "0200", secondTxid: "02".repeat(32), second: "0201", bridge: "tnq1rbridge", to: code, amountSats: "150000000", createdAt: 1700000000 },
    ],
  };
}

describe("the local record of silent payments", () => {
  it("comes back as it was written, and is not readable as text", async () => {
    const storage = memoryStorage();
    const keys = receiverKeys();
    const key = await recordKey(keys.scanPrivateKey);
    const record = sampleRecord(keys.code);
    await saveSilentRecord(NETWORK, key, record, storage);
    expect(hasSilentRecord(NETWORK, storage)).toBe(true);
    expect(storage.items.get(`silent_payments:${NETWORK}`)).not.toContain("tnq1rpayment");
    expect(await loadSilentRecord(NETWORK, key, keys.code, storage)).toEqual(record);
  });

  it("of other words, of another network or damaged is taken as none", async () => {
    const storage = memoryStorage();
    const keys = receiverKeys();
    const key = await recordKey(keys.scanPrivateKey);
    await saveSilentRecord(NETWORK, key, sampleRecord(keys.code), storage);

    const other = deriveKeysFromMnemonic(SENDER_WORDS, "", "test");
    expect(await loadSilentRecord(NETWORK, await recordKey(other.scanPrivateKey), other.code, storage)).toBeNull();
    // Same key, but the code it was written for is compared again after decryption.
    expect(await loadSilentRecord(NETWORK, key, other.code, storage)).toBeNull();
    // The network is bound to the encryption: a copy under another network does not open.
    storage.setItem("silent_payments:xna-test", storage.getItem(`silent_payments:${NETWORK}`)!);
    expect(await loadSilentRecord("xna-test", key, keys.code, storage)).toBeNull();
    storage.setItem(`silent_payments:${NETWORK}`, "{not json");
    expect(await loadSilentRecord(NETWORK, key, keys.code, storage)).toBeNull();
    expect(await loadSilentRecord("xna-pq-strict-test", key, keys.code, storage)).toBeNull();
  });

  it("keeps only well-formed payments and two-step payments", async () => {
    const storage = memoryStorage();
    const keys = receiverKeys();
    const key = await recordKey(keys.scanPrivateKey);
    const record = sampleRecord(keys.code);
    const damaged = {
      ...record,
      payments: [...record.payments, { txid: "zz", vout: 0, address: "a", tweak: "ef".repeat(32), height: 1 }],
      chained: [...record.chained, { firstTxid: "x" }],
    } as unknown as SilentRecord;
    await saveSilentRecord(NETWORK, key, damaged, storage);
    expect(await loadSilentRecord(NETWORK, key, keys.code, storage)).toEqual(record);
  });

  it("is not written once the wallet that writes it was closed", async () => {
    const storage = memoryStorage();
    const keys = receiverKeys();
    const key = await recordKey(keys.scanPrivateKey);
    await expect(saveSilentRecord(NETWORK, key, emptySilentRecord(keys.code, true), storage, () => false)).rejects.toThrow("The wallet was closed.");
    expect(storage.items.size).toBe(0);
  });

  it("is dropped for one network or for all of them", async () => {
    const storage = memoryStorage();
    storage.setItem("silent_payments:xna-ecdsa-test", "1");
    storage.setItem("silent_payments:xna-test", "2");
    storage.setItem("wallet_network", "xna-test");
    forgetSilentRecord("xna-test", storage);
    expect([...storage.items.keys()]).toEqual(["silent_payments:xna-ecdsa-test", "wallet_network"]);
    forgetSilentRecord(undefined, storage);
    expect([...storage.items.keys()]).toEqual(["wallet_network"]);
  });
});
