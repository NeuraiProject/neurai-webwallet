/** @jest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { webcrypto } from "node:crypto";
import type { Wallet } from "@neuraiproject/neurai-jswallet";
import { computeTxid, createPaymentTransaction } from "@neuraiproject/neurai-create-transaction";
import { PrivacyPanel } from "@/PrivacyPool";
import SeldonWallet from "@/privacy-pool/SeldonWallet";
import { openSeldon } from "@/privacy-pool/client";
import { preparePayment, resumeDeposit } from "@/privacy-pool/transactions";
import { verifyRecoveryPin } from "@/utils/recoveryPin";
import { deriveRecordKey } from "@/utils/encryptedRecord";

jest.mock("@/utils/recoveryPin", () => ({ verifyRecoveryPin: jest.fn() }));
jest.mock("@/privacy-pool/client", () => ({ openSeldon: jest.fn() }));
jest.mock("@/privacy-pool/transactions", () => ({
  ...jest.requireActual("@/privacy-pool/transactions"), preparePayment: jest.fn(), resumeDeposit: jest.fn(),
}));

Object.defineProperty(globalThis, "crypto", { value: webcrypto });
const address = "tnq1rpqlhk9qucn28drzp33ugu2unxqf7y7qq887ll2q644739m49ph0sluj0re";
const { rawTx: raw } = createPaymentTransaction({
  version: 2, inputs: [{ txid: "bb".repeat(32), vout: 2 }], payments: [{ address, valueSats: 110000000n }],
});
const txid = computeTxid(raw);
const { rawTx: depositRaw } = createPaymentTransaction({
  version: 2, inputs: [{ txid, vout: 0 }], payments: [{ address, valueSats: 100000000n }],
});
const depositId = computeTxid(depositRaw);
const mockCall = jest.fn();
const rpc = jest.fn();
const wallet = { network: "xna-ecdsa-test", getAddresses: () => [address], rpc } as unknown as Wallet;
let root: Root;
let host: HTMLDivElement;
const click = async (label: string) => {
  const button = Array.from(host.querySelectorAll("button")).find(b => b.textContent === label);
  if (!button) throw new Error("Missing " + label);
  await act(async () => { button.click(); });
};
async function waitFor(text: string) {
  for (let i = 0; i < 80 && !host.textContent?.includes(text); i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  }
  expect(host.textContent).toContain(text);
}

beforeEach(async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  jest.resetAllMocks();
  localStorage.clear();
  rpc.mockResolvedValue("ab".repeat(32));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const key = await deriveRecordKey(new Uint8Array(64), "seldon/pending/v1");
  jest.mocked(openSeldon).mockResolvedValue({ key, call: mockCall });
  mockCall.mockImplementation(async (method: string) => ({
    sync: { height: 23, blockhash: "ab".repeat(32) }, balance: { confirmed: "234567890" },
    address: "private address", transactions: [],
  })[method]);
  jest.mocked(resumeDeposit).mockResolvedValue({
    raw: depositRaw, txid: depositId, account: 0, action: "deposit", amount: "1", fee: "0.1",
    networkFee: "0.1", destination: "private address", funding: false, fundedBy: txid,
  });
  jest.mocked(preparePayment).mockResolvedValue({
    raw, txid, account: 0, action: "deposit", amount: "1", fee: "0.1", networkFee: "0.05", destination: address, funding: true, fundingVout: 0,
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it("never loads a mainnet session and only opens after an explicit click", async () => {
  await act(async () => root.render(<PrivacyPanel wallet={{ ...wallet, network: "xna" } as Wallet} active />));
  expect(host.textContent).toContain("testnet only");
  await act(async () => root.render(<SeldonWallet wallet={wallet} />));
  await waitFor("Open private wallet");
  expect(openSeldon).not.toHaveBeenCalled();
  await click("Open private wallet");
  expect(host.textContent).toContain("2.3456789 XNA");
  const signal = jest.mocked(openSeldon).mock.calls[0][2];
  await act(async () => root.render(<PrivacyPanel wallet={wallet} active={false} />));
  expect(signal.aborted).toBe(true);
  await act(async () => root.render(<SeldonWallet wallet={{ ...wallet, getAddresses: () => ["new"] } as Wallet} />));
  expect(host.textContent).not.toContain("2.3456789");
});

it("invalidates the displayed balance on failed sync and never applies a late scan after lock", async () => {
  await act(async () => root.render(<SeldonWallet wallet={wallet} />));
  await click("Open private wallet");
  mockCall.mockRejectedValueOnce(new Error("Wrong verifier"));
  await click("Sync");
  expect(host.textContent).toContain("Wrong verifier");
  expect(host.textContent).not.toContain("2.3456789");
  let finish!: () => void;
  mockCall.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  await click("Sync");
  await click("Cancel and lock");
  await act(async () => finish());
  expect(host.textContent).toContain("Open private wallet");
  expect(host.textContent).not.toContain("2.3456789");
});

it("saves before broadcast and checks a lost reply across lock without resubmitting", async () => {
  await act(async () => root.render(<SeldonWallet wallet={wallet} />));
  await click("Open private wallet");
  const input = host.querySelector('input[inputmode="decimal"]') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "1");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Prepare for review");
  await waitFor(txid);
  expect(rpc.mock.calls).toEqual([["getblockhash", [23]]]);
  let recorded = false;
  rpc.mockImplementation(async (method, params) => {
    if (method === "testmempoolaccept") return [{ txid: computeTxid(params[0][0]), allowed: true }];
    if (method === "sendrawtransaction") {
      if (params[0] === depositRaw) return depositId;
      recorded = !!localStorage.getItem("seldon_pending:" + wallet.network);
      throw new Error("Lost response");
    }
    if (method === "getrawtransaction") return { txid: params[0], hex: params[0] === txid ? raw : depositRaw,
      confirmations: 1, height: 23, blockhash: "ab".repeat(32) };
    return "ab".repeat(32);
  });
  await click("Approve funding");
  await waitFor("Broadcast not confirmed");
  expect(recorded).toBe(true);
  await click("Lock");
  await click("Open private wallet");
  await waitFor(depositId);
  expect(host.textContent).toContain("Funding confirmed");
  expect(rpc.mock.calls.filter(([method]) => method === "sendrawtransaction")).toEqual([["sendrawtransaction", [raw]]]);
  expect(localStorage.length).toBe(1);
  await click("Approve deposit");
  await waitFor("Waiting for a confirmed block");
  await click("Check transaction status");
  await waitFor("matching private deposit receipt");
  expect(localStorage.length).toBe(1);
  mockCall.mockImplementation(async (method: string) => ({
    sync: { height: 23, blockhash: "ab".repeat(32) }, balance: { confirmed: "100000000" },
    address: "private address", transactions: [
      { txid: depositId, account: 0, amount: "100000000", confirmations: 1, status: "confirmed" },
      { txid, account: 1, amount: "500000000", confirmations: 2, status: "confirmed" },
    ],
  })[method]);
  await click("Check transaction status");
  await waitFor("Deposit complete");
  expect(localStorage.length).toBe(0);
  expect(rpc.mock.calls.filter(([method]) => method === "sendrawtransaction")).toEqual([
    ["sendrawtransaction", [raw]], ["sendrawtransaction", [depositRaw]],
  ]);
  await click("Done");
  await click("Activity");
  expect(host.textContent).toContain(depositId);
  expect(host.textContent).not.toContain(txid);
});

it("validates the recipient and lets a wallet withdraw to its own address", async () => {
  await act(async () => root.render(<SeldonWallet wallet={wallet} />));
  await click("Open private wallet");
  await click("Withdrawal");
  await click("My address");
  expect(host.querySelector<HTMLTextAreaElement>("#seldon-destination")?.value).toBe(address);
  await click("Private payment");
  expect(host.querySelector<HTMLTextAreaElement>("#seldon-destination")?.value).toBe("");
  await click("Prepare for review");
  expect(preparePayment).not.toHaveBeenCalled();
});

it("checks the PIN before exporting a read key and hides it on tab changes", async () => {
  const confirm = jest.spyOn(window, "confirm").mockReturnValue(true);
  try {
    await act(async () => root.render(<SeldonWallet wallet={wallet} />));
    await click("Open private wallet");
    await click("Disclosures");
    const enter = async () => {
      const pin = host.querySelector('input[type="password"]') as HTMLInputElement;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(pin, "123456");
        pin.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    jest.mocked(verifyRecoveryPin).mockRejectedValueOnce(new Error("Wrong PIN"));
    await enter();
    await click("Reveal audit key");
    expect(host.textContent).toContain("Wrong PIN");
    expect(mockCall).not.toHaveBeenCalledWith("exportAuditKey", 0);
    jest.mocked(verifyRecoveryPin).mockResolvedValueOnce("words");
    mockCall.mockResolvedValueOnce("private audit data");
    await enter();
    await click("Reveal audit key");
    expect(mockCall).toHaveBeenCalledWith("exportAuditKey", 0);
    expect(host.textContent).toContain("private audit data");
    const hidden = jest.spyOn(document, "hidden", "get").mockReturnValue(true);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    hidden.mockRestore();
    expect(host.textContent).not.toContain("private audit data");
  } finally { confirm.mockRestore(); }
});
