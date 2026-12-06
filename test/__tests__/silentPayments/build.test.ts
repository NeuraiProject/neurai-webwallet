import NeuraiWallet, { type Wallet } from "@neuraiproject/neurai-jswallet";
import { computeTxid, createPaymentTransaction, parseTransaction } from "@neuraiproject/neurai-create-transaction";
import { bytesToHex, deriveKeysFromMnemonic, scanTransaction } from "@neuraiproject/neurai-silent-payments";
import {
  buildBridgeCodePayment,
  buildCodePayment,
  buildDirectCodePayment,
  buildSilentCoinsPayment,
  checkSilentPaymentCode,
  dustThresholdSats,
} from "@/silent-payments/build";
import type { CoinUtxo } from "@/coinControlWallet";
import type { ReceivedSilentPayment } from "@/silent-payments/record";
import {
  coinAt,
  nodeWithoutEstimate,
  outputsOf,
  RECEIVER_WORDS,
  receiverKeys,
  scanTransactionOf,
  scriptOf,
  SENDER_WORDS,
  walletWithCoins,
} from "./fixtures";

jest.setTimeout(30_000);

const TEST = { network: "test" as const };
const scanKeysOf = (keys: ReturnType<typeof receiverKeys>) => ({ scanPrivateKey: keys.scanPrivateKey, spendPublicKey: keys.spendPublicKey });
const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n);

describe("payment codes", () => {
  it("are refused where silent payments are not active, and on another network", () => {
    const code = receiverKeys().code;
    expect(() => checkSilentPaymentCode(code, "xna")).toThrow("Silent payments are not active on this network yet.");
    expect(() => checkSilentPaymentCode(code, "xna-ecdsa-test")).not.toThrow();
    const mainnetCode = deriveKeysFromMnemonic(RECEIVER_WORDS, "", "main").code;
    expect(() => checkSilentPaymentCode(mainnetCode, "xna-ecdsa-test")).toThrow("This payment code belongs to another network.");
    expect(() => checkSilentPaymentCode(`${code.slice(0, -1)}${code.endsWith("q") ? "p" : "q"}`, "xna-ecdsa-test")).toThrow(/Invalid silent payment code/);
  });
});

describe("an ECDSA wallet paying a code", () => {
  let sender: Wallet;
  beforeAll(async () => {
    sender = await walletWithCoins(SENDER_WORDS, "xna-ecdsa-test", (address) => [coinAt(address, 3_00000000, "11"), coinAt(address, 5_00000000, "22")]);
  });

  it("pays directly from its largest coin, with change, and the receiver finds the payment", async () => {
    const coins = await sender.getUTXOs();
    const draft = await buildDirectCodePayment(sender, receiverKeys().code, "1.5");
    expect(draft.chainedHex).toBeUndefined();
    expect(draft.amountSats).toBe(150000000n);
    expect(draft.inputs).toBe(1);

    const tx = parseTransaction(draft.signedHex);
    expect(tx.version).toBe(2);
    // The largest coin alone covers it.
    expect(tx.inputs.map((i) => i.txid)).toEqual(["22".repeat(32)]);
    const outputs = tx.outputs;
    expect(outputs[0]).toEqual({ valueSats: 150000000n, scriptPubKeyHex: scriptOf(draft.paidAddress) });
    expect(outputs[1].scriptPubKeyHex).toBe(scriptOf(await sender.getChangeAddress()));
    expect(outputs[1].valueSats).toBe(draft.changeSats);
    expect(5_00000000n - sum(outputs.map((o) => o.valueSats))).toBe(draft.feeSats);
    // jswallet's default rate: 0.05 XNA per 1,000 vbytes.
    expect(draft.feeSats > 0n && draft.feeSats < 2_000000n).toBe(true);

    const found = scanTransaction(scanTransactionOf(draft.signedHex, [coins[1]]), scanKeysOf(receiverKeys()), TEST);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ vout: 0, address: draft.paidAddress });
  });

  it("sends everything with the fee deducted, and only the coins picked with coin control", async () => {
    const coins = await sender.getUTXOs();
    const all = await buildDirectCodePayment(sender, receiverKeys().code, null);
    expect(all.inputs).toBe(2);
    expect(outputsOf(all.signedHex)).toHaveLength(1);
    expect(all.amountSats + all.feeSats).toBe(8_00000000n);

    const picked = await buildDirectCodePayment(sender, receiverKeys().code, "1", [coins[0]]);
    expect(parseTransaction(picked.signedHex).inputs.map((i) => i.txid)).toEqual(["11".repeat(32)]);
    expect(await buildCodePayment(sender, receiverKeys().code, "1", [coins[0]]).then((d) => d.amountSats)).toBe(100000000n);
  });

  it("refuses an amount it cannot cover and one below the dust limit", async () => {
    await expect(buildDirectCodePayment(sender, receiverKeys().code, "8")).rejects.toThrow("You do not have 8 XNA plus the network fee; you have 8.");
    await expect(buildDirectCodePayment(sender, receiverKeys().code, "0.000001")).rejects.toThrow("The amount is too low to cover the network fee.");
    expect(dustThresholdSats(await sender.getChangeAddress())).toBe(336n);
  });
});

describe("a Legacy wallet paying a code", () => {
  it("passes through its own ECDSA address, in two transactions signed before anything is sent", async () => {
    const legacyCoin = { txid: "33".repeat(32), outputIndex: 1 };
    // The first transaction is whatever the wallet builds to the bridge; the second is signed here from it.
    const createTransaction = jest.fn(async (options: { toAddress: string; amount?: string | number }) => {
      const { rawTx } = createPaymentTransaction({
        version: 2,
        inputs: [{ txid: legacyCoin.txid, vout: legacyCoin.outputIndex }],
        payments: [{ address: options.toAddress, valueSats: BigInt(Math.round(Number(options.amount) * 1e8)) }],
      });
      return { debug: { signedTransaction: rawTx, fee: "0.0113", xnaChangeAmount: "0.5" } };
    });
    const wallet = {
      network: "xna-legacy-test",
      baseCurrency: "XNA",
      _mnemonic: SENDER_WORDS,
      _passphrase: "",
      rpc: nodeWithoutEstimate(),
      createTransaction,
    } as unknown as Wallet;

    const draft = await buildCodePayment(wallet, receiverKeys().code, "2");
    const ecdsa = await NeuraiWallet.createInstance({ mnemonic: SENDER_WORDS, network: "xna-ecdsa-test", offlineMode: true, minAmountOfAddresses: 1 });
    // m/84'/1'/0'/1/0 of the same words: opening them as a Testnet ECDSA wallet shows the coins.
    expect(draft.bridge).toBe(await ecdsa.getChangeAddress());
    expect(draft.amountSats).toBe(200000000n);

    const first = parseTransaction(draft.signedHex);
    const bridgeOut = first.outputs.findIndex((o) => o.scriptPubKeyHex === scriptOf(draft.bridge!));
    const secondFee = first.outputs[bridgeOut].valueSats - 200000000n;
    expect(createTransaction.mock.calls[0][0]).toMatchObject({ toAddress: draft.bridge, assetName: "XNA" });
    expect(draft.feeSats).toBe(1130000n + secondFee);
    expect(draft.firstFeeSats).toBe(1130000n);
    expect(draft.changeSats).toBe(50000000n);

    const second = parseTransaction(draft.chainedHex!);
    expect(second.version).toBe(2);
    expect(second.inputs).toEqual([expect.objectContaining({ txid: computeTxid(draft.signedHex), vout: bridgeOut })]);
    expect(second.outputs).toEqual([{ valueSats: 200000000n, scriptPubKeyHex: scriptOf(draft.paidAddress) }]);

    const found = scanTransaction(scanTransactionOf(draft.chainedHex!, [{ script: scriptOf(draft.bridge!) }]), scanKeysOf(receiverKeys()), TEST);
    expect(found).toEqual([expect.objectContaining({ vout: 0, address: draft.paidAddress })]);
  });

  it("with Max, the first transaction sends everything and the second pays what reaches the bridge", async () => {
    const createTransaction = jest.fn(async (options: { toAddress: string; sendMax?: boolean }) => {
      expect(options.sendMax).toBe(true);
      const { rawTx } = createPaymentTransaction({
        version: 2,
        inputs: [{ txid: "44".repeat(32), vout: 0 }],
        payments: [{ address: options.toAddress, valueSats: 99_000000n }],
      });
      return { debug: { signedTransaction: rawTx, fee: "0.01" } };
    });
    const wallet = { network: "xna-pq-strict-test", baseCurrency: "XNA", _mnemonic: SENDER_WORDS, _passphrase: "", rpc: nodeWithoutEstimate(), createTransaction } as unknown as Wallet;
    const draft = await buildBridgeCodePayment(wallet, receiverKeys().code, null);
    const second = parseTransaction(draft.chainedHex!);
    expect(second.outputs[0].valueSats).toBe(draft.amountSats);
    expect(draft.amountSats).toBeLessThan(99_000000n);
    expect(draft.changeSats).toBe(0n);
  });
});

describe("coins received at the wallet's own code", () => {
  it("are spent apart, with their keys from the payments' tweaks, and the change returns to the code", async () => {
    // Someone pays the receiver's code...
    const payer = await walletWithCoins(SENDER_WORDS, "xna-ecdsa-test", (address) => [coinAt(address, 4_00000000, "55")]);
    const incoming = await buildDirectCodePayment(payer, receiverKeys().code, "3");
    const [found] = scanTransaction(scanTransactionOf(incoming.signedHex, await payer.getUTXOs()), scanKeysOf(receiverKeys()), TEST);
    const payment: ReceivedSilentPayment = {
      txid: found.txid,
      vout: found.vout,
      address: found.address,
      tweak: bytesToHex(found.tweak),
      height: 120,
    };
    const received = { ...coinAt(payment.address, 3_00000000), txid: payment.txid, outputIndex: payment.vout };

    // ...and the receiver spends that coin to a plain address.
    const receiver = { network: "xna-ecdsa-test", baseCurrency: "XNA", rpc: nodeWithoutEstimate() } as unknown as Wallet;
    const to = await payer.getChangeAddress();
    const draft = await buildSilentCoinsPayment(receiver, receiverKeys(), [payment], [received], to, "1");
    const outputs = outputsOf(draft.signedHex);
    expect(outputs[0]).toEqual({ valueSats: 100000000n, scriptPubKeyHex: scriptOf(to) });
    expect(draft.changeSats).toBe(outputs[1].valueSats);
    expect(draft.feeSats).toBe(3_00000000n - 100000000n - draft.changeSats);

    // The change is a new payment to the receiver's own code.
    const change = scanTransaction(scanTransactionOf(draft.signedHex, [received]), scanKeysOf(receiverKeys()), TEST);
    expect(change).toEqual([expect.objectContaining({ vout: 1 })]);
    expect(change[0].address).not.toBe(payment.address);
  });

  it("refuses a coin that is not one of the wallet's payments, and wallets without a code", async () => {
    const receiver = { network: "xna-ecdsa-test", baseCurrency: "XNA", rpc: nodeWithoutEstimate() } as unknown as Wallet;
    // Refused before its script is read.
    const stranger = { txid: "66".repeat(32), outputIndex: 0, address: "tnq1rstranger", assetName: "XNA", script: "", satoshis: 1_00000000, value: 1 } as CoinUtxo;
    await expect(buildSilentCoinsPayment(receiver, receiverKeys(), [], [stranger], receiverKeys().code, "0.5")).rejects.toThrow(
      "Not a silent payment of this wallet: tnq1rstranger",
    );
    const legacy = { ...receiver, network: "xna-legacy-test" } as unknown as Wallet;
    await expect(buildSilentCoinsPayment(legacy, receiverKeys(), [], [], "x", "1")).rejects.toThrow("This wallet does not receive silent payments.");
  });
});
