import type { Wallet } from "@neuraiproject/neurai-jswallet";
import React from "react";
import { QRCameraContainer } from "./QRCameraContainer";
import { betterAlert, betterConfirm } from "./betterDialog";
import { isTestnetChain } from "./buildTarget";
import { Events, triggerEvent } from "./Events";
import { prepareSweep } from "./sweepReview";

export function Sweep({ wallet }: { wallet: Wallet }) {
  const [privateKey, setPrivateKey] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const pending = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => pending.current?.abort(), [wallet]);

  async function sweep(event: React.FormEvent) {
    event.preventDefault();
    if (pending.current || !privateKey.trim()) return;
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    setBusy(true);
    setPrivateKey("");
    let broadcasting = false;
    try {
      const draft = await prepareSweep(wallet, privateKey.trim(), signal);
      if (signal.aborted) return;
      const confirmed = await betterConfirm("Review sweep", draft.summary, {
        signal, confirmLabel: "Transfer funds",
        warning: isTestnetChain(wallet.network) ? undefined : {
          title: "MAINNET - REAL FUNDS", text: "This transfers the entire spendable balance and cannot be undone.",
        },
      });
      if (!confirmed || signal.aborted) return;
      broadcasting = true;
      const txid = await wallet.sendRawTransaction(draft.raw);
      if (!signal.aborted) {
        triggerEvent(Events.INFO__TRANSFER_IN_PROCESS);
        await betterAlert("Sweep submitted", "Transaction ID: " + txid);
      }
    } catch {
      if (!signal.aborted) await betterAlert("Sweep", broadcasting
        ? "Could not confirm submission. Check transaction history before retrying."
        : "Unable to verify this sweep. Check the key, available XNA for fees and the node’s transaction index.");
    } finally {
      pending.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <div className="neurai-card neurai-stack">
      <h5 className="neurai-card__title">Sweep (experimental)</h5>
      <p className="m-0 text-sm text-base-content/80">
        Transfer the entire balance of a private key to your wallet
      </p>
      {!busy && <QRCameraContainer onChange={setPrivateKey} />}
      <form onSubmit={sweep} autoComplete="off" className="flex flex-col gap-3">
        <label>
          <span className="neurai-label">Private Key (not address)</span>
          <input type="password" autoComplete="off" spellCheck={false} autoCapitalize="none"
            name="privateKey" className="neurai-input" disabled={busy}
            value={privateKey} onChange={event => setPrivateKey(event.target.value)} />
        </label>
        <button type="submit" className="neurai-btn--primary" disabled={busy || !privateKey.trim()}>
          {busy ? "Working…" : "Review sweep"}
        </button>
      </form>
    </div>
  );
}
