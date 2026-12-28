import React from "react";
import type { Wallet } from "@neuraiproject/neurai-jswallet";
import { isSeldonAddress } from "@neuraiproject/neurai-privacy";
import { decimalToSatoshis, satoshisToDecimal } from "../exactAmounts";
import { CopyButton } from "./CopyButton";
import { FEES, terms, withdrawalScript, type Draft, type Payment } from "./transactions";
import type { useSeldon } from "./useSeldon";
import { depositNetwork } from "./walletNetwork";

const actions = { deposit: "Deposit", send: "Private payment", withdraw: "Withdrawal" };
type State = ReturnType<typeof useSeldon>;

function PaymentForm({ wallet, state }: { wallet: Wallet; state: State }) {
  const canDeposit = !!depositNetwork(wallet.network);
  const [action, setAction] = React.useState<Payment["action"]>(canDeposit ? "deposit" : "send");
  const [input, setInput] = React.useState("");
  const [fee, setFee] = React.useState(FEES[0]);
  const [destination, setDestination] = React.useState("");
  const { session, snapshot, phase, prepare } = state;
  if (!session) return null;
  const amount = input.trim().replace(",", ".");
  let total: bigint | null = null;
  try { total = terms({ amount, fee }).total; } catch { /* still editing */ }
  let valid = action === "deposit";
  const address = destination.trim();
  try {
    if (action === "send") valid = isSeldonAddress(address);
    if (action === "withdraw") valid = !!withdrawalScript(address);
  } catch { /* Invalid or incomplete address */ }
  const insufficient = action !== "deposit" && total !== null && snapshot && BigInt(snapshot.balance.confirmed) < total;
  const ready = !!total && valid && !insufficient && !!snapshot && !phase;
  return <form className="neurai-card min-w-0" onSubmit={e => {
    e.preventDefault();
    if (ready) void prepare({ action, amount, fee, destination: address, account: session.account });
  }}>
    <fieldset className="neurai-stack min-w-0" disabled={!!phase || !snapshot}>
      <div className="flex flex-wrap gap-2">
        {(Object.keys(actions) as Payment["action"][]).map(name => (canDeposit || name !== "deposit") &&
          <button key={name} type="button" aria-pressed={name === action}
            className={name === action ? "neurai-btn--primary" : "neurai-btn--secondary"}
            onClick={() => { setDestination(""); setAction(name); }}>{actions[name]}</button>)}
      </div>
      {!canDeposit && <p className="neurai-hint">To deposit, open a testnet ECDSA or PQ wallet. Legacy coins cannot fund a Seldon deposit.</p>}
      <p className="text-sm">{action === "deposit"
        ? "Deposit into your private account. If you need an exact coin, you’ll first review a payment to your own transparent address with a separate network fee."
        : action === "withdraw" ? "One note must cover the exact total. The withdrawal amount and destination are public."
        : "Send privately to a Seldon address. The wallet can split a larger note or join two notes when possible."}</p>
      {action !== "deposit" && <div>
        <div className="flex justify-between items-center gap-2 mb-1">
          <label className="neurai-label" htmlFor="seldon-destination">{action === "send" ? "Recipient SLA1 address" : "Transparent testnet address"}</label>
          {action === "withdraw" && canDeposit && <button type="button" className="neurai-btn--secondary btn-sm"
            onClick={() => setDestination(wallet.getAddresses()[0])}>My address</button>}
        </div>
        <textarea required id="seldon-destination" className="neurai-textarea font-mono text-xs break-all" rows={3}
          spellCheck={false} autoComplete="off" placeholder={action === "send" ? "xsel534c4131…" : "tnq1…, tpq1…, tnc1… or 2…"}
          value={destination} onChange={e => setDestination(e.target.value)} />
        {address && !valid && <p className="text-error text-sm">Invalid {action === "send" ? "SLA1" : "testnet withdrawal"} address.</p>}
      </div>}
      <div className="grid gap-6 sm:grid-cols-2">
        <label><span className="neurai-label">Net amount (XNA)</span>
          <input required className="neurai-input" placeholder="0.00" inputMode="decimal" value={input} onChange={e => setInput(e.target.value)} />
          {input && !total && <span className="text-error text-sm">Enter a positive amount with up to 8 decimals.</span>}
        </label>
        <div>
          <label className="neurai-label" htmlFor="seldon-fee">Pool fee · {fee} XNA</label>
          <input type="range" id="seldon-fee" className="range range-primary range-sm w-full" min={0} max={FEES.length - 1}
            step={1} value={FEES.indexOf(fee)} aria-valuetext={fee + " XNA"} onChange={e => setFee(FEES[Number(e.target.value)])} />
          <div className="flex justify-between text-xs tabular-nums" aria-hidden>{FEES.map(value => <span key={value}>{value}</span>)}</div>
        </div>
      </div>
      <div className="border-t border-base-300 pt-4 flex flex-wrap gap-3 justify-between items-center">
        <div aria-live="polite">
          <p className="neurai-eyebrow">Amount plus pool fee</p>
          <strong>{total ? satoshisToDecimal(total) : "—"} XNA</strong>
          {insufficient && <p className="text-error text-sm">Insufficient confirmed private balance.</p>}
        </div>
        <button className="neurai-btn--primary" disabled={!ready}>Prepare for review</button>
      </div>
    </fieldset>
  </form>;
}

function DepositSteps({ tx, waiting }: { tx: Draft; waiting: boolean }) {
  const steps = ["Approve deposit", "Confirm deposit"];
  if (tx.funding || tx.fundedBy) steps.unshift("Approve funding", "Confirm funding");
  const current = (tx.fundedBy ? 2 : 0) + Number(waiting);
  return <ol className="grid gap-2 sm:grid-flow-col sm:auto-cols-fr" aria-label="Deposit progress">
    {steps.map((label, index) => <li key={label} aria-current={index === current ? "step" : undefined}
      className={"flex items-center gap-2 text-sm " + (index === current ? "font-bold" : "text-base-content/70")}>
      <span className={"rounded-full size-6 shrink-0 text-center leading-6 " +
        (index === current ? "bg-primary text-primary-content" : index < current ? "bg-success/20" : "bg-base-300")}>
        {index < current ? "✓" : index + 1}
      </span>{label}
    </li>)}
  </ol>;
}

function Review({ tx, state }: { tx: Draft; state: State }) {
  const busy = !!state.phase;
  const { net, total } = terms(tx);
  const amount = tx.funding ? total : net;
  const waiting = !state.draft;
  const retry = waiting && state.status === "missing";
  const canStop = tx.fundedBy && !waiting || tx.funding && ["unavailable", "failed"].includes(state.status);
  const messages = {
    missing: "The node cannot find this transaction. It may still confirm elsewhere.",
    pending: "Waiting for a confirmed block. This page checks automatically.",
    otherAccount: "Lock and reopen account " + tx.account + " to continue.",
    unavailable: "This funding output is no longer available. Check your transparent wallet.",
    failed: "Funding confirmed. Sync again to retry preparing the deposit.",
    unknown: "Check the status before making another payment.",
  };
  return <section className="neurai-card neurai-stack border-primary/40 min-w-0" aria-label="Transaction review">
    {tx.action === "deposit" && <DepositSteps tx={tx} waiting={waiting} />}
    <div>
      <p className="neurai-eyebrow">{waiting ? "Awaiting confirmation" : "Review before publishing"}</p>
      <h3 className="neurai-card__title">{tx.funding ? "Fund an exact coin in your wallet" : actions[tx.action]} · Account {tx.account}</h3>
      {tx.funding && <p className="text-sm mt-2">This self-payment funds a deposit of {tx.amount} XNA plus a {tx.fee} XNA pool fee. Once confirmed, the deposit needs a separate approval.</p>}
      {tx.fundedBy && !waiting && <p className="text-sm mt-2">Funding confirmed. Review the deposit into your private account.</p>}
    </div>
    <div className="grid gap-3 sm:grid-cols-3">
      <div><p className="neurai-eyebrow">Amount</p><strong>{satoshisToDecimal(amount)} XNA</strong></div>
      <div><p className="neurai-eyebrow">{tx.funding ? "Network" : "Pool"} fee</p><strong>{tx.networkFee} XNA</strong></div>
      <div><p className="neurai-eyebrow">Total</p><strong>{satoshisToDecimal(amount + decimalToSatoshis(tx.networkFee))} XNA</strong></div>
    </div>
    <label><span className="neurai-label">Destination</span>
      <textarea className="neurai-textarea font-mono text-xs break-all" readOnly rows={3} value={tx.destination} />
    </label>
    <div><p className="neurai-eyebrow">Transaction ID</p><code className="text-xs break-all">{tx.txid}</code></div>
    <div className="flex flex-wrap gap-2"><CopyButton label="Copy address" value={tx.destination} /><CopyButton label="Copy TXID" value={tx.txid} /></div>
    {waiting && <p role="status">{messages[state.status]}</p>}
    <div className="flex flex-wrap gap-2">
      {(!waiting || retry) && <button className="neurai-btn--primary" disabled={busy || !state.snapshot} onClick={state.publish}>
        {retry ? "Resubmit same transaction" : tx.funding ? "Approve funding" : tx.action === "deposit" ? "Approve deposit" : "Publish transaction"}
      </button>}
      {waiting && state.status !== "otherAccount" && <button className="neurai-btn--secondary" disabled={busy} onClick={state.refresh}>Check transaction status</button>}
      {(canStop || !waiting) && <button className="neurai-btn--secondary" disabled={busy} onClick={state.discard}>
        {canStop ? "Stop deposit" : tx.action === "deposit" ? "Discard draft" : "Discard and lock"}
      </button>}
      {retry && <button className="neurai-btn--secondary" disabled={busy} onClick={state.forgetMissing}>Forget and lock</button>}
    </div>
  </section>;
}

export function Operations({ wallet, state }: { wallet: Wallet; state: State }) {
  const tx = state.draft ?? state.pending;
  if (tx) return <Review state={state} tx={tx} />;
  const done = state.completed;
  if (!done) return <PaymentForm wallet={wallet} state={state} />;
  return <section className="neurai-card neurai-stack items-start min-w-0">
    <h3 role="status" className="neurai-card__title">{actions[done.action]} complete · {done.amount} XNA</h3>
    <code className="text-xs break-all">{done.txid}</code>
    <CopyButton label="Copy TXID" value={done.txid} />
    <button className="neurai-btn--primary" onClick={state.finish}>Done</button>
  </section>;
}
