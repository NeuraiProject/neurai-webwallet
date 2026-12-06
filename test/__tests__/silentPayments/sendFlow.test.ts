jest.mock("@/betterDialog", () => ({ betterAlert: jest.fn(), betterConfirm: jest.fn(async () => true), betterToast: jest.fn() }));
jest.mock("@/silent-payments/build", () => ({ buildCodePayment: jest.fn(), buildSilentCoinsPayment: jest.fn() }));

import type { Wallet } from "@neuraiproject/neurai-jswallet";
import { computeTxid, createPaymentTransaction } from "@neuraiproject/neurai-create-transaction";
import { paymentAddress } from "@neuraiproject/neurai-silent-payments";
import { betterAlert, betterConfirm } from "@/betterDialog";
import type { SilentPaymentAccount } from "@/silent-payments/account";
import { buildCodePayment, buildSilentCoinsPayment, type SilentPaymentDraft } from "@/silent-payments/build";
import {
  chainedSendState,
  closedSecondLegText,
  finishChainedSend,
  isAlreadyKnown,
  isPermanentRejection,
  normalizeChainedSends,
  sendChainedPayment,
  ChainedSendClosedError,
  ChainedSendNotSavedError,
  type ChainedSend,
  type ChainedSendWallet,
} from "@/silent-payments/chainedSends";
import { confirmText, sendSilentPayment } from "@/silent-payments/sendFlow";
import { receiverKeys } from "./fixtures";

const ADDRESS = paymentAddress(receiverKeys().spendPublicKey, "test");
/** A transaction of its own for each `byte`, so each has its own txid. */
const txHex = (byte: string) =>
  createPaymentTransaction({ version: 2, inputs: [{ txid: byte.repeat(32), vout: 0 }], payments: [{ address: ADDRESS, valueSats: 1000n }] }).rawTx;

function chainedSend(): ChainedSend {
  const first = txHex("a1");
  const second = txHex("a2");
  return { firstTxid: computeTxid(first), first, secondTxid: computeTxid(second), second, bridge: "tnq1rbridge", to: receiverKeys().code, amountSats: "150000000", createdAt: 1 };
}

/** A wallet whose node answers each broadcast with the next of `answers` (an Error rejects). */
function chainWallet(answers: (string | Error)[] = [], recordError?: Error) {
  const calls: string[] = [];
  const wallet: ChainedSendWallet & { calls: string[] } = {
    calls,
    recordChainedSend: jest.fn(async () => {
      calls.push("record");
      if (recordError) throw recordError;
    }),
    forgetChainedSend: jest.fn(async () => void calls.push("forget")),
    broadcast: jest.fn(async (hex: string) => {
      calls.push(`broadcast ${hex === txHex("a1") ? "first" : "second"}`);
      const answer = answers.shift();
      if (answer instanceof Error) throw answer;
      return answer ?? "txid";
    }),
  };
  return wallet;
}

describe("two-step payments", () => {
  it("are recorded before anything is sent, and leave the record once both are accepted", async () => {
    const wallet = chainWallet();
    const send = chainedSend();
    await expect(sendChainedPayment(wallet, send)).resolves.toBe(send.secondTxid);
    expect(wallet.calls).toEqual(["record", "broadcast first", "broadcast second", "forget"]);
  });

  it("send nothing when the record cannot be written", async () => {
    const wallet = chainWallet([], new Error("QuotaExceededError"));
    await expect(sendChainedPayment(wallet, chainedSend())).rejects.toBeInstanceOf(ChainedSendNotSavedError);
    expect(wallet.calls).toEqual(["record"]);
  });

  it("are closed when the node refuses a transaction for good, and kept when it does not answer", async () => {
    const refusedFirst = chainWallet([new Error("bad-txns-inputs-missingorspent")]);
    await expect(sendChainedPayment(refusedFirst, chainedSend())).rejects.toMatchObject({ name: "ChainedSendClosedError", leg: "first" });
    expect(refusedFirst.calls).toEqual(["record", "broadcast first", "forget"]);

    const refusedSecond = chainWallet(["ok", new Error("min relay fee not met")]);
    const error = await sendChainedPayment(refusedSecond, chainedSend()).catch((e) => e);
    expect(error).toBeInstanceOf(ChainedSendClosedError);
    expect(error.leg).toBe("second");
    expect(refusedSecond.calls).toEqual(["record", "broadcast first", "broadcast second", "forget"]);

    const silent = chainWallet([new Error("timeout of 10000ms exceeded")]);
    await expect(sendChainedPayment(silent, chainedSend())).rejects.toThrow(/timeout/);
    expect(silent.calls).toEqual(["record", "broadcast first"]);
  });

  it("are finished from the home page without sending again what the node has", async () => {
    const wallet = chainWallet([new Error("txn-already-in-mempool")]);
    const send = chainedSend();
    await expect(finishChainedSend(wallet, send, false)).resolves.toBe(send.secondTxid);
    expect(wallet.calls).toEqual(["broadcast second", "forget"]);

    const again = chainWallet([new Error("transaction already in block chain"), "ok"]);
    await finishChainedSend(again, send, true);
    expect(again.calls).toEqual(["broadcast first", "broadcast second", "forget"]);
  });

  it("are read from the bridge address and from the record defensively", () => {
    const send = chainedSend();
    expect(chainedSendState(send, new Set([send.firstTxid, send.secondTxid]))).toBe("done");
    expect(chainedSendState(send, new Set([send.firstTxid]))).toBe("first-seen");
    expect(chainedSendState(send, new Set())).toBe("not-seen");
    expect(normalizeChainedSends([send, { ...send, amountSats: "1.5" }, { ...send, createdAt: "1" }, null, "x"])).toEqual([send]);
    expect(normalizeChainedSends({})).toEqual([]);
    expect(isAlreadyKnown("txn-already-known")).toBe(true);
    expect(isAlreadyKnown("bad-txns-inputs-missingorspent")).toBe(false);
    expect(isPermanentRejection("txn-mempool-conflict")).toBe(true);
    expect(isPermanentRejection("Request failed with status code 502")).toBe(false);
  });
});

const draft = (over: Partial<SilentPaymentDraft> = {}): SilentPaymentDraft => ({
  signedHex: txHex("b1"),
  amountSats: 150000000n,
  feeSats: 22600n,
  changeSats: 0n,
  paidAddress: ADDRESS,
  inputs: 1,
  ...over,
});

describe("the confirmation", () => {
  const code = receiverKeys().code;

  it("names the code, the new address the payment reaches and the fee", () => {
    const text = confirmText(draft(), ` ${code} `, "XNA", false);
    expect(text).toContain(`Do you want to send 1.5 XNA to the silent payment code\n${code}?`);
    expect(text).toContain(`It arrives at a new address that only the recipient can find:\n${ADDRESS}`);
    expect(text).toContain("Transaction fee: 0.000226 XNA");
  });

  it("lists both transactions of a two-step payment and their fees together", () => {
    const text = confirmText(draft({ chainedHex: txHex("b2"), bridge: "tnq1rbridge", feeSats: 1152600n }), code, "XNA", false);
    expect(text).toContain("1. To your own ECDSA address tnq1rbridge (same recovery words).");
    expect(text).toContain("2. From there to the code, at a new address that only the recipient can find.");
    expect(text).toContain("Transaction fees: 0.011526 XNA in total");
  });

  it("says where the change of coins received at the code goes", () => {
    const text = confirmText(draft({ inputs: 2, changeSats: 50000000n }), ADDRESS, "XNA", true);
    expect(text).toContain(`Do you want to send 1.5 XNA to\n${ADDRESS}?`);
    expect(text).toContain("Paid with 2 coins received at your silent payment code. The change, 0.5 XNA, returns to your code");
  });
});

describe("sending from the send screen", () => {
  const code = receiverKeys().code;
  const sendRawTransaction = jest.fn(async () => "txid");
  const wallet = { baseCurrency: "XNA", network: "xna-legacy-test", sendRawTransaction } as unknown as Wallet;

  function account(answers: (string | Error)[] = [], recordError?: Error) {
    const chain = chainWallet(answers, recordError);
    return Object.assign(chain, {
      keys: () => receiverKeys(),
      getState: () => ({ payments: [] }),
      refreshCoins: jest.fn(async () => []),
    }) as unknown as SilentPaymentAccount & { calls: string[] };
  }

  beforeEach(() => {
    jest.mocked(betterAlert).mockClear();
    jest.mocked(betterConfirm).mockClear().mockResolvedValue(true);
    sendRawTransaction.mockClear();
  });

  it("broadcasts a payment to a code once confirmed, and clears the form", async () => {
    jest.mocked(buildCodePayment).mockResolvedValueOnce(draft());
    const clearForm = jest.fn();
    expect(await sendSilentPayment({ wallet, account: null, to: code, amount: "1.5", fromSilentCoins: false, clearForm })).toBe(true);
    expect(buildCodePayment).toHaveBeenLastCalledWith(wallet, code, "1.5", undefined);
    expect(sendRawTransaction).toHaveBeenCalledWith(draft().signedHex);
    expect(clearForm).toHaveBeenCalledWith();
  });

  it("sends nothing when the user cancels or the payment cannot be built", async () => {
    jest.mocked(buildCodePayment).mockResolvedValueOnce(draft());
    jest.mocked(betterConfirm).mockResolvedValueOnce(false);
    const clearForm = jest.fn();
    expect(await sendSilentPayment({ wallet, account: null, to: code, amount: "1", fromSilentCoins: false, clearForm })).toBe(false);
    jest.mocked(buildCodePayment).mockRejectedValueOnce(new Error("This payment code belongs to another network."));
    expect(await sendSilentPayment({ wallet, account: null, to: code, amount: "1", fromSilentCoins: false, clearForm })).toBe(false);
    expect(betterAlert).toHaveBeenCalledWith("Error", "This payment code belongs to another network.");
    expect(sendRawTransaction).not.toHaveBeenCalled();
    expect(clearForm).not.toHaveBeenCalled();
  });

  it("records a two-step payment before sending it, and sends nothing if it cannot", async () => {
    const twoSteps = draft({ chainedHex: txHex("a2"), bridge: "tnq1rbridge", signedHex: txHex("a1") });
    jest.mocked(buildCodePayment).mockResolvedValueOnce(twoSteps);
    const ok = account();
    const clearForm = jest.fn();
    expect(await sendSilentPayment({ wallet, account: ok, to: code, amount: "1.5", fromSilentCoins: false, clearForm })).toBe(true);
    expect(ok.calls).toEqual(["record", "broadcast first", "broadcast second", "forget"]);
    expect(clearForm).toHaveBeenCalledWith();

    jest.mocked(buildCodePayment).mockResolvedValueOnce(twoSteps);
    const full = account([], new Error("QuotaExceededError"));
    expect(await sendSilentPayment({ wallet, account: full, to: code, amount: "1.5", fromSilentCoins: false, clearForm: jest.fn() })).toBe(false);
    expect(full.calls).toEqual(["record"]);
    expect(jest.mocked(betterAlert).mock.calls.at(-1)?.[1]).toMatch(/^The payment was not sent: it could not be saved in this browser first/);
  });

  it("says where the coins are when the second transaction fails, and keeps what can still be finished", async () => {
    const twoSteps = draft({ chainedHex: txHex("a2"), bridge: "tnq1rbridge", signedHex: txHex("a1") });
    jest.mocked(buildCodePayment).mockResolvedValueOnce(twoSteps);
    const clearForm = jest.fn();
    await sendSilentPayment({ wallet, account: account(["ok", new Error("dust")]), to: code, amount: "1.5", fromSilentCoins: false, clearForm });
    expect(clearForm).toHaveBeenCalledWith(false);
    expect(betterAlert).toHaveBeenLastCalledWith("Payment not completed", closedSecondLegText("dust", "tnq1rbridge"));

    jest.mocked(buildCodePayment).mockResolvedValueOnce(twoSteps);
    const pending = account(["ok", new Error("Network Error")]);
    await sendSilentPayment({ wallet, account: pending, to: code, amount: "1.5", fromSilentCoins: false, clearForm: jest.fn() });
    expect(pending.calls).not.toContain("forget");
    expect(jest.mocked(betterAlert).mock.calls.at(-1)?.[0]).toBe("Payment not finished");
    expect(jest.mocked(betterAlert).mock.calls.at(-1)?.[1]).toContain("finish it from the home page");
  });

  it("spends the coins received at the code with their own keys, then reads them again", async () => {
    jest.mocked(buildSilentCoinsPayment).mockResolvedValueOnce(draft({ changeSats: 100n }));
    const own = account();
    const selected = [{ txid: "c1".repeat(32), outputIndex: 0 }] as never;
    expect(await sendSilentPayment({ wallet, account: own, to: ADDRESS, amount: "1.5", selected, fromSilentCoins: true, clearForm: jest.fn() })).toBe(true);
    expect(buildSilentCoinsPayment).toHaveBeenCalledWith(wallet, receiverKeys(), [], selected, ADDRESS, "1.5");
    expect(own.refreshCoins).toHaveBeenCalled();
  });
});
