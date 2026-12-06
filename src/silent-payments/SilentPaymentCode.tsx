import React from "react";
import { AddressQR } from "../AddressQR";
import { formatNumberWith8Decimals } from "../formatNumberWith8Decimals";
import type { SilentPaymentAccount, SilentPaymentsState } from "./account";
import { useSilentPayments } from "./useSilentPayments";

/** What the search for payments to the code is doing, in one line. */
export function scanStatus(state: SilentPaymentsState, baseCurrency: string): string {
  if (state.scanning && state.scannedHeight === null) return "Looking for payments to this code…";
  if (state.scanning && state.tipHeight !== null && state.scannedHeight !== null && state.scannedHeight < state.tipHeight) {
    return `Looking for payments… block ${state.scannedHeight.toLocaleString("en-US")} of ${state.tipHeight.toLocaleString("en-US")}`;
  }
  const count = state.payments.length;
  const received = count === 0 ? "No payments received yet" : `${count} payment${count === 1 ? "" : "s"} received`;
  const available = count === 0 ? "" : ` · ${formatNumberWith8Decimals(state.balance)} ${baseCurrency} available`;
  const upTo = state.scannedHeight === null ? "" : ` · checked up to block ${state.scannedHeight.toLocaleString("en-US")}`;
  return `${received}${available}${upTo}`;
}

/**
 * The wallet's NIP-047 payment code, to receive without giving out an
 * address. Every payment to it arrives at a new address that only this
 * wallet finds, by reading the node's index of candidate transactions.
 */
export function SilentPaymentCodeCard({ account, baseCurrency }: { account: SilentPaymentAccount; baseCurrency: string }) {
  const state = useSilentPayments(account);
  // The code needs the keys (PBKDF2), which the first refresh derives; ask for them here if that failed.
  const [fallback, setFallback] = React.useState<{ code: string | null; error: string | null }>({ code: null, error: null });
  const code = state?.code ?? fallback.code;
  React.useEffect(() => {
    if (state?.code || state?.scanning) return;
    try {
      setFallback({ code: account.keys().code, error: null });
    } catch (error) {
      setFallback({ code: null, error: error instanceof Error ? error.message : String(error) });
    }
  }, [account, state?.code, state?.scanning]);

  const [copied, setCopied] = React.useState(false);
  const [copyError, setCopyError] = React.useState("");
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  React.useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const titleId = React.useId();

  async function copy() {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setCopyError("");
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
      setCopyError("Could not copy. Select the code and copy it manually.");
    }
  }

  if (!state) return null;
  return (
    <section className="neurai-card min-w-0 flex flex-col gap-3" aria-labelledby={titleId}>
      <h2 id={titleId} className="m-0 text-sm font-bold">Silent payment code</h2>
      <p className="neurai-hint m-0">
        Share this code instead of an address. Every payment to it arrives at a new address that only this wallet can
        find, so nobody can link the payments to each other or to you.
      </p>
      {code ? (
        <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-4 items-center">
          <div className="relative min-w-0">
            <button
              type="button"
              onClick={copy}
              aria-label="Copy silent payment code"
              title="Copy code"
              className="w-full font-mono text-xs break-all text-left cursor-pointer hover:text-primary rounded focus-visible:outline-2 focus-visible:outline-primary"
            >
              {code}
            </button>
            <span role="status" aria-live="polite" className="absolute -bottom-5 left-0 text-xs text-success pointer-events-none">
              {copied ? "Copied" : ""}
            </span>
          </div>
          <div className="w-28 sm:w-40">
            <AddressQR address={code} label="Silent payment code QR" />
          </div>
        </div>
      ) : (
        <p role={fallback.error ? "alert" : "status"} className={`text-sm m-0 ${fallback.error ? "text-error" : "opacity-60"}`}>
          {fallback.error ?? "Preparing the code…"}
        </p>
      )}
      {copyError && <p role="alert" className="text-sm text-error m-0">{copyError}</p>}
      <p className="neurai-hint m-0" role="status" aria-live="polite">{scanStatus(state, baseCurrency)}</p>
      {state.incomplete && (
        <p className="neurai-hint--warn m-0">The node's index of silent payments is incomplete: some payments may not show yet.</p>
      )}
      {state.error && <p role="alert" className="text-sm text-error m-0">Could not look for payments: {state.error}</p>}
    </section>
  );
}
