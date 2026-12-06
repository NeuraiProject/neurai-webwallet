/**
 * A two-step silent payment that did not finish: the transactions the user
 * approved are recorded in this browser, and this card finishes them (or
 * drops the notice). It looks at the bridge address first, so it never sends
 * again what the network already has and never drops a payment without
 * saying where the coins are.
 */
import React from "react";
import { betterAlert, betterConfirm, betterToast } from "../betterDialog";
import { Events, triggerEvent } from "../Events";
import type { SilentPaymentAccount } from "./account";
import {
  chainedSendAmount,
  ChainedSendClosedError,
  closedSecondLegText,
  finishChainedSend,
  type ChainedSend,
  type ChainedSendState,
} from "./chainedSends";
import { useSilentPayments } from "./useSilentPayments";

/** A payment code is long: its start and end are enough to recognise it. */
const shortCode = (code: string) => (code.length > 24 ? `${code.slice(0, 12)}…${code.slice(-8)}` : code);

export function PendingSilentPayments({ account, baseCurrency }: { account: SilentPaymentAccount; baseCurrency: string }) {
  const state = useSilentPayments(account);
  const [busy, setBusy] = React.useState<string | null>(null);

  /** What the network has seen of `send`; unknown (null) when the node cannot be asked. */
  const stateOf = React.useCallback(
    async (send: ChainedSend): Promise<ChainedSendState | null> => {
      try {
        return (await account.chainedSendStates()).get(send.firstTxid) ?? null;
      } catch {
        return null;
      }
    },
    [account],
  );

  const finish = async (send: ChainedSend) => {
    setBusy(send.firstTxid);
    try {
      const seen = await stateOf(send);
      if (seen === "done") {
        await account.forgetChainedSend(send.firstTxid);
      } else {
        // Unknown or nothing seen: send the first again too (a node that has it answers "already known").
        await finishChainedSend(account, send, seen !== "first-seen");
      }
      betterToast("✓ Payment completed");
      triggerEvent(Events.INFO__TRANSFER_IN_PROCESS);
    } catch (error) {
      if (error instanceof ChainedSendClosedError && error.leg === "second") {
        betterAlert("Payment not completed", closedSecondLegText(error.message, send.bridge));
      } else {
        betterAlert("Error", error instanceof Error ? error.message : String(error));
      }
    } finally {
      setBusy(null);
    }
  };

  const discard = async (send: ChainedSend) => {
    setBusy(send.firstTxid);
    const seen = await stateOf(send);
    setBusy(null);
    // Unless the network shows nothing was sent, say where the coins may be.
    const text =
      seen === "not-seen"
        ? "Nothing of this payment was sent. Discard it?"
        : `The coins may already be at your ECDSA address ${send.bridge}. Discarding only removes this notice; to use them, open your recovery words as a Testnet ECDSA wallet. Discard it?`;
    if (!(await betterConfirm("Payment not finished", text, { confirmLabel: "Discard" }))) return;
    await account.forgetChainedSend(send.firstTxid).catch((error) => betterAlert("Error", error instanceof Error ? error.message : String(error)));
  };

  if (!state || state.chained.length === 0) return null;
  return (
    <div className="flex flex-col gap-3">
      {state.chained.map((send) => (
        <section key={send.firstTxid} className="neurai-card flex flex-col gap-3 border border-warning/60" aria-label="Payment not finished">
          <h2 className="m-0 text-sm font-bold">Payment not finished</h2>
          <p className="text-sm m-0">
            A silent payment of {chainedSendAmount(send)} {baseCurrency} to {shortCode(send.to)} is not complete. The
            transactions you approved are saved in this browser; finish it to pay the recipient.
          </p>
          <div className="flex gap-2 flex-wrap">
            <button type="button" className="neurai-btn--primary" disabled={busy !== null} aria-busy={busy === send.firstTxid} onClick={() => void finish(send)}>
              Finish payment
            </button>
            <button type="button" className="neurai-btn--secondary" disabled={busy !== null} onClick={() => void discard(send)}>
              Discard
            </button>
          </div>
        </section>
      ))}
    </div>
  );
}
