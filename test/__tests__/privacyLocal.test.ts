/** @jest-environment jsdom */
import { webcrypto } from "node:crypto";
import { computeTxid, createPaymentTransaction } from "@neuraiproject/neurai-create-transaction";
import { pendingStore } from "@/privacy-pool/privacyLocal";
import { deriveRecordKey } from "@/utils/encryptedRecord";
import { clearStoredWalletSecrets } from "@/utils/walletSecrets";

Object.defineProperty(globalThis, "crypto", { value: webcrypto });
const network = "xna-ecdsa-test";
const destination = "tnq1rpqlhk9qucn28drzp33ugu2unxqf7y7qq887ll2q644739m49ph0sluj0re";
const { rawTx: raw } = createPaymentTransaction({
  version: 2, inputs: [{ txid: "bb".repeat(32), vout: 2 }], payments: [{ address: destination, valueSats: 110000000n }],
});
const draft = { action: "deposit", amount: "1", fee: "0.1", account: 0, destination,
  networkFee: "0.01", funding: true, fundingVout: 0, raw, txid: computeTxid(raw) } as const;
const key = (n = 1) => deriveRecordKey(new Uint8Array(64).fill(n), "seldon/pending/v1");
const signal = new AbortController().signal;

beforeEach(() => localStorage.clear());

it("restores only the matching wallet's encrypted pending transaction and blocks stale tabs", async () => {
  const store = pendingStore(network, await key(), signal);
  const second = pendingStore(network, await key(), signal);
  expect(await store.read()).toBeNull();
  await store.save(draft);
  expect(localStorage.getItem("seldon_pending:" + network)).not.toContain(draft.txid);
  expect(localStorage.getItem("seldon_pending:" + network)).not.toContain(raw);
  expect(await pendingStore(network, await key(), signal).read()).toEqual(draft);
  await expect(pendingStore(network, await key(2), signal).read()).rejects.toThrow();
  await expect(second.save(draft)).rejects.toThrow(/changed/);
  await expect(store.save(draft)).rejects.toThrow(/previous/);
  store.clear();
  expect(await store.read()).toBeNull();
});

it("does not recreate a pending payment after locking mid-write", async () => {
  const controller = new AbortController();
  const store = pendingStore(network, await key(), controller.signal);
  const saving = store.save(draft);
  controller.abort();
  await expect(saving).rejects.toThrow();
  expect(localStorage.length).toBe(0);
});

it("clears Seldon and retired C7 metadata with the selected wallet", async () => {
  for (const name of [network, "xna-pq-strict-test"]) {
    await pendingStore(name, await key(name === network ? 1 : 2), signal).save(draft);
    localStorage.setItem("privacy_wallet:" + name, "{}");
  }
  clearStoredWalletSecrets(network);
  expect(localStorage.length).toBe(2);
  expect(await pendingStore(network, await key(), signal).read()).toBeNull();
  clearStoredWalletSecrets();
  expect(localStorage.length).toBe(0);
});

it("blocks another family sharing the seed while allowing unrelated wallets", async () => {
  await pendingStore(network, await key(), signal).save(draft);
  const other = pendingStore("xna-pq-strict-test", await key(), signal);
  await expect(other.read()).rejects.toThrow(network);
  await expect(other.save(draft)).rejects.toThrow(network);
  expect(await pendingStore("xna-pq-strict-test", await key(2), signal).read()).toBeNull();
});

it("only replaces funding with the exact approved outpoint", async () => {
  const store = pendingStore(network, await key(), signal);
  await store.save(draft);
  const { rawTx } = createPaymentTransaction({
    version: 2, inputs: [{ txid: draft.txid, vout: 1 }], payments: [{ address: destination, valueSats: 100000000n }],
  });
  await expect(store.save({ ...draft, funding: false, fundedBy: draft.txid,
    raw: rawTx, txid: computeTxid(rawTx) })).rejects.toThrow("previous");
  expect(await store.read()).toEqual(draft);
});
