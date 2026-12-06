/** @jest-environment jsdom */
jest.mock("@yudiel/react-qr-scanner", () => ({ Scanner: () => null }));
jest.mock("@/betterDialog", () => ({ betterAlert: jest.fn(), betterConfirm: jest.fn(async () => true), betterToast: jest.fn() }));
// The builder is loaded on demand by the send screen; here only what it is asked to do matters.
jest.mock("@/silent-payments/sendFlow", () => ({ sendSilentPayment: jest.fn(async () => true) }));
jest.mock("@/silent-payments/chainedSends", () => ({
  ...jest.requireActual("@/silent-payments/chainedSends"),
  finishChainedSend: jest.fn(async () => "txid"),
}));

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Wallet } from "@neuraiproject/neurai-jswallet";
import { Balance } from "@/Balance";
import { betterAlert, betterConfirm, betterToast } from "@/betterDialog";
import type { CoinUtxo } from "@/coinControlWallet";
import { satoshisToDecimal } from "@/exactAmounts";
import { formatNumberWith8Decimals } from "@/formatNumberWith8Decimals";
import { formatSummaryAmount } from "@/formatSummaryAmount";
import { HomePanel } from "@/home/Home";
import { Send } from "@/Send";
import type { SilentPaymentAccount, SilentPaymentsState } from "@/silent-payments/account";
import { finishChainedSend, type ChainedSend } from "@/silent-payments/chainedSends";
import { PendingSilentPayments } from "@/silent-payments/PendingSilentPayments";
import { SilentPaymentCodeCard } from "@/silent-payments/SilentPaymentCode";
import { sendSilentPayment } from "@/silent-payments/sendFlow";
import { SilentPaymentAccount as RealAccount } from "@/silent-payments/account";
import { useSilentPaymentAccount } from "@/silent-payments/useSilentPaymentAccount";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const CODE = `tnsp1${"q".repeat(110)}`;
const coin = { txid: "c1".repeat(32), outputIndex: 0, address: "tnq1rcoin", assetName: "XNA", script: "", satoshis: 2_00000000, value: "2", height: 50 } as unknown as CoinUtxo;

/** An account whose state the test sets, as the real one publishes it. */
function fakeAccount(over: Partial<SilentPaymentsState> = {}) {
  let state: SilentPaymentsState = {
    canReceive: true,
    code: CODE,
    payments: [],
    coins: [],
    balance: "0",
    chained: [],
    scannedHeight: null,
    tipHeight: null,
    scanning: false,
    incomplete: false,
    error: null,
    ...over,
  };
  const listeners = new Set<() => void>();
  const publish = (next: Partial<SilentPaymentsState>) => {
    state = { ...state, ...next };
    listeners.forEach((listener) => listener());
  };
  const account = {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    refreshCoins: jest.fn(async () => state.coins),
    keys: () => ({ code: state.code }),
    chainedSendStates: jest.fn(async () => new Map()),
    forgetChainedSend: jest.fn(async (firstTxid: string) => publish({ chained: state.chained.filter((s) => s.firstTxid !== firstTxid) })),
  };
  return account as unknown as SilentPaymentAccount & typeof account;
}

function sendWallet(network = "xna-ecdsa-test") {
  return {
    network,
    baseCurrency: "XNA",
    getAddresses: () => ["mine"],
    rpc: jest.fn(async (method: string) => (method === "validateaddress" ? { isvalid: true } : null)),
    getUTXOs: async () => [],
    getAssetUTXOs: async () => [],
    getMempool: async () => [],
    getUTXOsInMempool: async () => [],
  } as unknown as Wallet & { rpc: jest.Mock };
}

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  jest.mocked(sendSilentPayment).mockClear();
  jest.mocked(betterAlert).mockClear();
  jest.mocked(betterConfirm).mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const render = (element: React.ReactElement) => act(async () => root.render(element));
const $ = <T extends Element = HTMLElement>(selector: string) => container.querySelector<T>(selector);
const button = (text: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === text);
/** Lets the async work a click started run to its end. */
const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  });

function typeInto(selector: string, value: string) {
  const input = $<HTMLInputElement | HTMLSelectElement>(selector)!;
  const prototype = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
}
const submit = async () => {
  await act(async () => void $("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  await settle();
};

describe("the send screen", () => {
  it("spends coins received at the code apart, XNA only, through the silent payment flow", async () => {
    const wallet = sendWallet();
    const account = fakeAccount({ coins: [coin], balance: "2" });
    await render(<Send wallet={wallet} assets={[]} balance="5" mempool={[]} silent={account} />);

    const toggle = $<HTMLButtonElement>('button[aria-controls="silent-coins-panel"]')!;
    expect(toggle.textContent).toBe("Silent payments");
    await act(async () => toggle.click());
    await settle();
    const panel = $("#silent-coins-panel")!;
    expect(panel.querySelector("h5")?.textContent).toBe("Silent payments");
    expect(panel.textContent).toContain("Coins received at your silent payment code.");
    expect(account.refreshCoins).toHaveBeenCalled();
    expect($<HTMLSelectElement>("#send-asset")!.disabled).toBe(true);
    expect($<HTMLSelectElement>("#send-asset")!.value).toBe("XNA");
    // Coin Control's panel is not open at the same time.
    expect($("#coin-control-panel")).toBeNull();

    await act(async () => panel.querySelector<HTMLInputElement>("input[type=checkbox]")!.click());
    await act(async () => [...container.querySelectorAll("a")].find((a) => a.textContent === "Max")!.click());
    expect($<HTMLInputElement>("#send-amount")!.value).toBe(satoshisToDecimal(2_00000000n));
    await act(async () => typeInto("#send-to", "tnq1rdestination"));
    await submit();

    expect(wallet.rpc).toHaveBeenCalledWith("validateaddress", ["tnq1rdestination"]);
    expect(sendSilentPayment).toHaveBeenCalledWith(
      expect.objectContaining({ to: "tnq1rdestination", amount: null, selected: [coin], fromSilentCoins: true, account }),
    );
  });

  it("recognises a code: says how it is paid, asks the node nothing about it, and sends XNA only", async () => {
    const wallet = sendWallet();
    const account = fakeAccount();
    await render(<Send wallet={wallet} assets={[{ assetName: "ALPHA", balance: "100000000" } as never]} balance="5" mempool={[]} silent={account} />);
    // Nothing received at the code yet: no coins to pick.
    expect($('button[aria-controls="silent-coins-panel"]')).toBeNull();

    await act(async () => typeInto("#send-asset", "XNA"));
    await act(async () => typeInto("#send-amount", "1"));
    await act(async () => typeInto("#send-to", `  ${CODE} `));
    expect($("#send-to-code-hint")!.textContent).toContain("the payment arrives at a new address that only the recipient can find");
    expect($("#send-to")!.getAttribute("aria-describedby")).toBe("send-to-code-hint");
    await submit();
    expect(wallet.rpc).not.toHaveBeenCalledWith("validateaddress", expect.anything());
    expect(sendSilentPayment).toHaveBeenCalledWith(
      expect.objectContaining({ to: CODE, amount: "1", selected: undefined, fromSilentCoins: false }),
    );

    jest.mocked(sendSilentPayment).mockClear();
    await act(async () => typeInto("#send-asset", "ALPHA"));
    await act(async () => typeInto("#send-to", CODE));
    await submit();
    expect(betterAlert).toHaveBeenCalledWith("Error", "Only XNA can be sent to a silent payment code, not assets.");
    expect(sendSilentPayment).not.toHaveBeenCalled();
  });

  it("tells Legacy wallets the payment takes two steps, and mainnet wallets it is not active", async () => {
    await render(<Send wallet={sendWallet("xna-legacy-test")} assets={[]} balance="5" mempool={[]} silent={fakeAccount({ canReceive: false, code: null })} />);
    await act(async () => typeInto("#send-to", CODE));
    expect($("#send-to-code-hint")!.textContent).toContain("two transactions, through your own ECDSA address");
    expect($('button[aria-controls="silent-coins-panel"]')).toBeNull();

    await render(<Send key="mainnet" wallet={sendWallet("xna")} assets={[]} balance="5" mempool={[]} />);
    await act(async () => typeInto("#send-to", "nsp1qqqq"));
    expect($("#send-to-code-hint")!.textContent).toContain("silent payments are not active on this network yet");
  });
});

describe("the code card", () => {
  it("shows the code to share and how far the search went", async () => {
    const account = fakeAccount({
      payments: [{ txid: "a".repeat(64), vout: 0, address: "x", tweak: "", height: 1 }, { txid: "b".repeat(64), vout: 0, address: "y", tweak: "", height: 2 }],
      balance: "3",
      scannedHeight: 1234,
      tipHeight: 1234,
      incomplete: true,
    });
    await render(<SilentPaymentCodeCard account={account} baseCurrency="XNA" />);
    expect($('button[aria-label="Copy silent payment code"]')!.textContent).toBe(CODE);
    expect($('svg[aria-label="Silent payment code QR"]')).not.toBeNull();
    expect(container.textContent).toContain(`2 payments received · ${formatNumberWith8Decimals("3")} XNA available · checked up to block 1,234`);
    expect(container.textContent).toContain("The node's index of silent payments is incomplete");

    await render(<SilentPaymentCodeCard account={fakeAccount({ scanning: true })} baseCurrency="XNA" />);
    expect(container.textContent).toContain("Looking for payments to this code…");
  });
});

const pendingSend: ChainedSend = {
  firstTxid: "f1".repeat(32),
  first: "00",
  secondTxid: "f2".repeat(32),
  second: "00",
  bridge: "tnq1rbridge",
  to: CODE,
  amountSats: "150000000",
  createdAt: 1,
};

describe("a two-step payment not finished", () => {
  it("is offered to be finished, sending again whatever the network does not show", async () => {
    const account = fakeAccount({ canReceive: false, chained: [pendingSend] });
    await render(<PendingSilentPayments account={account} baseCurrency="XNA" />);
    expect(container.textContent).toContain(`A silent payment of ${satoshisToDecimal(150000000n)} XNA to ${CODE.slice(0, 12)}…${CODE.slice(-8)} is not complete.`);
    await act(async () => button("Finish payment")!.click());
    await settle();
    expect(finishChainedSend).toHaveBeenCalledWith(account, pendingSend, true);
    expect(betterToast).toHaveBeenCalledWith("✓ Payment completed");
  });

  it("is discarded only after saying where the coins may be", async () => {
    const account = fakeAccount({ canReceive: false, chained: [pendingSend] });
    account.chainedSendStates.mockResolvedValue(new Map([[pendingSend.firstTxid, "first-seen"]]));
    jest.mocked(betterConfirm).mockResolvedValueOnce(true);
    await render(<PendingSilentPayments account={account} baseCurrency="XNA" />);
    await act(async () => button("Discard")!.click());
    await settle();
    expect(jest.mocked(betterConfirm).mock.calls[0][1]).toContain("The coins may already be at your ECDSA address tnq1rbridge");
    expect(account.forgetChainedSend).toHaveBeenCalledWith(pendingSend.firstTxid);
    expect(container.textContent).not.toContain("Payment not finished");
  });
});

describe("balances", () => {
  it("count the coins received at the code, and the home page reads their history too", async () => {
    const address = "tDjYjjNMUiEfSKxSWB5RhgNqFWHCzdGtf3";
    const silentDelta = { assetName: "XNA", satoshis: 2_50000000, txid: "b".repeat(64), index: 0, blockindex: 0, height: 3000, address: "tnq1rsilent" };
    const rpc = jest.fn(async (method: string) => (method === "getaddressdeltas" ? [silentDelta] : null));
    const wallet = {
      network: "xna-ecdsa-test",
      baseCurrency: "XNA",
      rpc,
      getHistory: jest.fn(async () => []),
      getAddressObjects: () => [{ address, path: "m/84'/1'/0'/0/0" }],
      getAddresses: () => [address],
    } as unknown as Wallet;
    const account = fakeAccount({
      balance: "2.5",
      payments: [{ txid: "b".repeat(64), vout: 0, address: "tnq1rsilent", tweak: "", height: 3000 }],
      chained: [pendingSend],
    });
    await render(
      <HomePanel active wallet={wallet} assets={[]} mempool={[]} balance="12.34" blockCount={1} setRoute={() => undefined} receiveAddress={address} silent={account} />,
    );
    await settle();
    expect(container.textContent).toContain(`Includes ${formatSummaryAmount("2.5")} XNA received with silent payments`);
    expect(container.textContent).toContain("Payment not finished");
    expect(rpc).toHaveBeenCalledWith("getaddressdeltas", [{ addresses: ["tnq1rsilent"], assetName: "" }]);
    expect(container.textContent).toContain("Received");

    await render(<Balance wallet={wallet} balance="1" mempool={[]} silentBalance="2" />);
    expect(container.textContent).toContain("* includes silent payments");
    expect(container.textContent).toContain(`${formatSummaryAmount("3")} XNA`);
  });
});

describe("the account of the open wallet", () => {
  function Probe({ wallet, block, seen }: { wallet: Wallet | null; block: number; seen: (account: SilentPaymentAccount | null) => void }) {
    seen(useSilentPaymentAccount(wallet, block, false));
    return null;
  }

  it("is one per testnet wallet, refreshed on every block and stopped when the wallet changes", async () => {
    const refresh = jest.spyOn(RealAccount.prototype, "refresh").mockResolvedValue(undefined);
    const dispose = jest.spyOn(RealAccount.prototype, "dispose");
    try {
      const seen: (SilentPaymentAccount | null)[] = [];
      const first = { network: "xna-legacy-test", rpc: jest.fn() } as unknown as Wallet;
      const second = { network: "xna-pq-strict-test", rpc: jest.fn() } as unknown as Wallet;
      await render(<Probe wallet={first} block={1} seen={(a) => seen.push(a)} />);
      const account = seen.at(-1)!;
      expect(account?.wallet).toBe(first);
      expect(refresh).toHaveBeenCalledTimes(1);

      await render(<Probe wallet={first} block={2} seen={(a) => seen.push(a)} />);
      expect(seen.at(-1)).toBe(account);
      expect(refresh).toHaveBeenCalledTimes(2);

      seen.length = 0;
      await render(<Probe wallet={second} block={2} seen={(a) => seen.push(a)} />);
      // The previous wallet's account is never handed out with the new wallet.
      expect(seen.every((a) => a === null || a.wallet === second)).toBe(true);
      expect(seen.at(-1)?.wallet).toBe(second);
      expect(dispose).toHaveBeenCalledTimes(1);

      await render(<Probe wallet={{ network: "xna", rpc: jest.fn() } as unknown as Wallet} block={3} seen={(a) => seen.push(a)} />);
      expect(seen.at(-1)).toBeNull();
      expect(dispose).toHaveBeenCalledTimes(2);
    } finally {
      refresh.mockRestore();
      dispose.mockRestore();
    }
  });
});
