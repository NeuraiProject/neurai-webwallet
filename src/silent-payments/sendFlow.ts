/**
 * The send screen's path for silent payments: a payment to a code, and any
 * payment made with the coins received at the wallet's own code. Like the
 * plain path in Send.tsx it builds and signs first, asks the user to confirm
 * with the real amounts, and only then broadcasts.
 */
import type { Wallet } from "@neuraiproject/neurai-jswallet";
import { computeTxid } from "@neuraiproject/neurai-create-transaction";
import { betterAlert, betterConfirm } from "../betterDialog";
import type { CoinUtxo } from "../coinControlWallet";
import { satoshisToDecimal } from "../exactAmounts";
import type { SilentPaymentAccount } from "./account";
import { buildCodePayment, buildSilentCoinsPayment, type SilentPaymentDraft } from "./build";
import {
  ChainedSendClosedError,
  ChainedSendNotSavedError,
  closedSecondLegText,
  sendChainedPayment,
  type ChainedSend,
} from "./chainedSends";
import { looksLikeSilentPaymentCode } from "./network";

const xna = (sats: bigint) => satoshisToDecimal(sats);

/** The confirmation text: what reaches whom, how, and what it costs. */
export function confirmText(draft: SilentPaymentDraft, to: string, base: string, fromSilentCoins: boolean): string {
  const toCode = looksLikeSilentPaymentCode(to);
  const lines = [
    toCode
      ? `Do you want to send ${xna(draft.amountSats)} ${base} to the silent payment code\n${to.trim()}?`
      : `Do you want to send ${xna(draft.amountSats)} ${base} to\n${to.trim()}?`,
    "",
  ];
  if (draft.chainedHex && draft.bridge) {
    lines.push(
      "This wallet's coins cannot pay a code directly, so the payment takes two transactions, both signed now:",
      `1. To your own ECDSA address ${draft.bridge} (same recovery words).`,
      "2. From there to the code, at a new address that only the recipient can find.",
      "",
      `Transaction fees: ${xna(draft.feeSats)} ${base} in total`,
    );
    return lines.join("\n");
  }
  if (toCode) lines.push(`It arrives at a new address that only the recipient can find:\n${draft.paidAddress}`, "");
  if (fromSilentCoins) {
    lines.push(
      `Paid with ${draft.inputs} coin${draft.inputs === 1 ? "" : "s"} received at your silent payment code.` +
        (draft.changeSats > 0n
          ? ` The change, ${xna(draft.changeSats)} ${base}, returns to your code as a new silent payment; it shows once the transaction is in a block.`
          : ""),
      "",
    );
  }
  lines.push(`Transaction fee: ${xna(draft.feeSats)} ${base}`);
  return lines.join("\n");
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Builds, confirms and broadcasts a silent payment. `fromSilentCoins` spends
 * exactly `selected`, coins received at the wallet's code; otherwise `to` is a
 * payment code paid from the wallet's coins (`selected` when coin control is
 * on). `amount` null sends everything, fee deducted. Resolves to true when the
 * payment left (or, for two steps, is recorded to be finished later).
 */
export async function sendSilentPayment({
  wallet,
  account,
  to,
  amount,
  selected,
  fromSilentCoins,
  clearForm,
}: {
  wallet: Wallet;
  account: SilentPaymentAccount | null;
  to: string;
  amount: string | null;
  selected?: CoinUtxo[];
  fromSilentCoins: boolean;
  /** Empties the form; `success` false when the payment left but is not complete. */
  clearForm: (success?: boolean) => void;
}): Promise<boolean> {
  const base = wallet.baseCurrency;
  let draft: SilentPaymentDraft;
  try {
    if (fromSilentCoins) {
      if (!account) throw new Error("Silent payments are not available for this wallet.");
      draft = await buildSilentCoinsPayment(wallet, account.keys(), account.getState().payments, selected ?? [], to, amount);
    } else {
      draft = await buildCodePayment(wallet, to, amount, selected);
    }
  } catch (error) {
    betterAlert("Error", messageOf(error));
    return false;
  }

  const confirmed = await betterConfirm("About to send", confirmText(draft, to, base, fromSilentCoins), { confirmLabel: "Send" });
  if (!confirmed) return false;

  if (!draft.chainedHex) {
    try {
      await wallet.sendRawTransaction(draft.signedHex);
    } catch (error) {
      console.error(error);
      betterAlert("Error", messageOf(error));
      return false;
    }
    clearForm();
    if (fromSilentCoins) void account?.refreshCoins().catch(() => {});
    return true;
  }

  // Two steps: both transactions are recorded before anything is sent, so the
  // payment can be finished from the home page whatever happens next.
  if (!account || !draft.bridge) {
    betterAlert("Error", "The two-step payment cannot be recorded in this wallet. Nothing was sent.");
    return false;
  }
  const send: ChainedSend = {
    firstTxid: computeTxid(draft.signedHex),
    first: draft.signedHex,
    secondTxid: computeTxid(draft.chainedHex),
    second: draft.chainedHex,
    bridge: draft.bridge,
    to: to.trim(),
    amountSats: draft.amountSats.toString(),
    createdAt: Math.floor(Date.now() / 1000),
  };
  try {
    await sendChainedPayment(account, send);
  } catch (error) {
    if (error instanceof ChainedSendNotSavedError) {
      betterAlert("Error", "The payment was not sent: it could not be saved in this browser first, and nothing left the wallet. Try again.");
      return false;
    }
    if (error instanceof ChainedSendClosedError && error.leg === "first") {
      betterAlert("Error", error.message);
      return false;
    }
    clearForm(false);
    if (error instanceof ChainedSendClosedError) {
      betterAlert("Payment not completed", closedSecondLegText(error.message, send.bridge));
    } else {
      // It may have reached the node: the record stays, and the home page offers to finish it.
      betterAlert(
        "Payment not finished",
        `The payment to the code is not complete yet (${messageOf(error)}). Both transactions are saved in this browser: finish it from the home page.`,
      );
    }
    return false;
  }
  clearForm();
  return true;
}
