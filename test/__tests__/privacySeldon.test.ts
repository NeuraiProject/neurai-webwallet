import { readFileSync } from "node:fs";
import NeuraiWallet from "@neuraiproject/neurai-jswallet";
import { computeTxid, createPaymentTransaction, parseTransaction } from "@neuraiproject/neurai-create-transaction";
import { createLocalWallet, isSeldonAddress, PROFILE, TESTNET } from "@neuraiproject/neurai-privacy";
import { preparePayment, transactionStatus, resumeDeposit, withdrawalScript } from "@/privacy-pool/transactions";
import type { SeldonCall } from "@/privacy-pool/client";
import { verifyProof } from "@/privacy-pool/Disclosures";

const mnemonic = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const wasm = readFileSync(require.resolve("@neuraiproject/neurai-privacy/seldon.wasm"));
const hash = (n: number) => n.toString(16).padStart(64, "0");
const signal = new AbortController().signal;
const deposit = { action: "deposit", account: 0, amount: "1", fee: "0.1", destination: "" } as const;

async function fixture(network: "xna-ecdsa-test" | "xna-pq-strict-test", valueSats = 110000000n) {
  const wallet = await NeuraiWallet.createInstance({ network, offlineMode: true, mnemonic, passphrase: " Exact " });
  const address = wallet.getAddresses()[0];
  const { rawTx } = createPaymentTransaction({
    version: 2, inputs: [{ txid: hash(500), vout: 0 }], payments: [{ address, valueSats }],
  });
  const coin = { address, assetName: "XNA", height: 10, outputIndex: 0, script: parseTransaction(rawTx).outputs[0].scriptPubKeyHex,
    txid: computeTxid(rawTx), satoshis: String(valueSats) };
  const chain: { hex: string; txid: string }[] = [];
  const rpc = jest.fn(async (method: string, args: unknown[]) => {
    const height = 10 + chain.length;
    const counters = { leaves: Math.min(chain.length, 2), spent: Math.max(0, chain.length - 1) };
    switch (method) {
      case "getblockchaininfo":
        return { chain: "test", seldon: { activation_height: 10, active_at_tip: true, active_for_next_block: true } };
      case "getseldonstate":
        return { protocol: "Seldon", version: 1, profile: PROFILE, active: true, height, blockhash: hash(height),
          updates_max_blocks: 4096, ...counters };
      case "getblockhash": return args[0] === 0 ? TESTNET : hash(Number(args[0]));
      case "getbestblockhash": return hash(height);
      case "getseldonupdates":
        return { format: "seldon-updates-v1", genesis: TESTNET, activation_height: 10, profile: PROFILE,
          startheight: 10, endheight: height, previousblockhash: hash(9), blockhash: hash(height), ...counters,
          blocks: chain.map((tx, i) => ({ height: 11 + i, hash: hash(11 + i), previousblockhash: hash(10 + i), tx: [tx] })) };
      case "getaddressutxos": return [coin];
      case "getaddressmempool": return [];
      case "gettxout": return { confirmations: 1, scriptPubKey: { hex: coin.script } };
      case "estimatesmartfee": return { feerate: 0.05 };
      case "getrawtransaction": {
        if (args[0] === coin.txid) return rawTx;
        const i = chain.findIndex(tx => tx.txid === args[0]);
        if (i < 0) throw Object.assign(new Error("Missing"), { code: -5 });
        return { ...chain[i], height: 11 + i, confirmations: 1, blockhash: hash(11 + i) };
      }
      default: throw new Error("Unexpected RPC " + method);
    }
  });
  wallet.rpc = rpc;
  const mine = (draft: { raw: string; txid: string }) => chain.push({ hex: draft.raw, txid: draft.txid });
  return { wallet, address, coin, mine, rpc };
}

it("signs a verified deposit, syncs compact pages, pays, proves and withdraws with the packaged WASM", async () => {
  const { wallet, address, mine, rpc } = await fixture("xna-ecdsa-test");
  const local = await wallet.openSeldon({ createLocalWallet }, { wasm });
  const call = (async (method: keyof typeof local, ...args: unknown[]) =>
    Reflect.apply(local[method], local, args)) as SeldonCall;
  try {
    await local.sync(rpc);
    const first = await preparePayment(wallet, call, deposit, signal);
    expect(isSeldonAddress(first.destination)).toBe(true);
    expect(parseTransaction(first.raw).inputs[0].witness?.length).toBeGreaterThan(0);
    expect(await transactionStatus(wallet, first.txid, 10)).toBe("missing");
    mine(first);
    expect(await transactionStatus(wallet, first.txid, 10)).toBe("pending");
    await local.sync(rpc);
    expect(await transactionStatus(wallet, first.txid, 11)).toBe("confirmed");
    expect(local.balance(0).confirmed).toBe("100000000");
    expect(rpc).toHaveBeenCalledWith("getseldonupdates", [10, 11]);
    const payment = await preparePayment(wallet, call, { ...deposit, action: "send", amount: "0.9", destination: first.destination }, signal);
    expect(parseTransaction(payment.raw).inputs).toEqual([]);
    expect(computeTxid(payment.raw)).toBe(payment.txid);
    mine(payment);
    await local.sync(rpc);
    const proof = await call("paymentProof", payment.txid, 0);
    const verify = (fields = {}, net = "0.9") => verifyProof(wallet, call, JSON.stringify({ ...proof, ...fields }), first.destination, net);
    expect(await verify()).toBe(true);
    expect(await verify({}, "0.90000001")).toBe(false);
    expect(await verify({ genesis: hash(1) })).toBe(false);
    expect(await verify({ profile: hash(2) })).toBe(false);
    expect(await verify({ blockhash: hash(3) })).toBe(false);
    expect(await verify({ proof: hash(4) })).toBe(false);
    const payout = await preparePayment(wallet, call, { ...deposit, action: "withdraw", amount: "0.8", destination: address }, signal);
    expect(parseTransaction(payout.raw).outputs[1].valueSats).toBe(80000000n);
    mine(payout);
    await local.sync(rpc);
    expect(local.balance(0).confirmed).toBe("0");
    expect(JSON.stringify(rpc.mock.calls)).not.toContain(first.destination);
  } finally { local.close(); }
}, 120000);

it.each(["xna-ecdsa-test", "xna-pq-strict-test"] as const)("prepares exact self funding with separate fee on %s", async network => {
  const { wallet, rpc, address } = await fixture(network, 500000000n);
  const call = jest.fn();
  const result = await preparePayment(wallet, call, deposit, signal);
  expect(result).toMatchObject({ funding: true, destination: address });
  const outputs = parseTransaction(result.raw).outputs;
  expect(outputs[0].valueSats).toBe(110000000n);
  expect(outputs[1].valueSats).toBeLessThan(390000000n);
  expect(call).not.toHaveBeenCalled();
  expect(rpc.mock.calls.map(([method]) => method)).not.toContain("sendrawtransaction");

  rpc.mockClear();
  rpc.mockResolvedValueOnce(null as never);
  expect(await resumeDeposit(wallet, call, result, signal)).toBeNull();
  expect(call).not.toHaveBeenCalled();
  expect(rpc.mock.calls).toEqual([["gettxout", [result.txid, 0, true]]]);
  await expect(resumeDeposit(wallet, call, { ...result, amount: "2" }, signal)).rejects.toThrow("funding amount");

  const local = await wallet.openSeldon({ createLocalWallet }, { wasm });
  try {
    await local.sync(rpc);
    const engine = (async (method: keyof typeof local, ...args: unknown[]) =>
      Reflect.apply(local[method], local, args)) as SeldonCall;
    const second = await resumeDeposit(wallet, engine, result, signal);
    expect(second).toMatchObject({ funding: false, fundedBy: result.txid, amount: "1", fee: "0.1" });
    expect(parseTransaction(second!.raw).inputs[0]).toMatchObject({ txid: result.txid, vout: 0 });
    expect(rpc.mock.calls.map(([method]) => method)).not.toContain("getaddressutxos");
  } finally { local.close(); }
}, 120000);

it("accepts testnet P2SH payout scripts and rejects damaged addresses", () => {
  expect(withdrawalScript("2N2JD6wb56AfK4tfmM6PwdVmoYk2dCKf4Br")).toMatch(/^a914[0-9a-f]{40}87$/);
  expect(() => withdrawalScript("2N2JD6wb56AfK4tfmM6PwdVmoYk2dCKf4Ba")).toThrow();
});

it("checks previous outputs and rejects a substituted template before accessing the PQ signing key", async () => {
  const { wallet, coin } = await fixture("xna-pq-strict-test");
  const access = jest.spyOn(wallet, "getPrivateKeyByAddress");
  const call = jest.fn().mockResolvedValue("00");
  await expect(preparePayment(wallet, call, deposit, signal)).rejects.toThrow();
  expect(call).toHaveBeenCalledWith("prepareDeposit", expect.any(String), 0, 100000000n, 10000000n, 0);
  call.mockClear();
  coin.script = "5320" + hash(3);
  await expect(preparePayment(wallet, call, deposit, signal)).rejects.toThrow();
  expect(call).not.toHaveBeenCalled();
  expect(access).not.toHaveBeenCalled();
});
