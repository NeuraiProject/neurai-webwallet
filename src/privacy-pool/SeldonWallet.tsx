import React from "react";
import qrcode from "qrcode-generator";
import { LuActivity, LuArrowLeftRight, LuFileCheck, LuQrCode, LuShieldCheck } from "react-icons/lu";
import type { Wallet } from "@neuraiproject/neurai-jswallet";
import type { Receipt } from "@neuraiproject/neurai-privacy";
import { satoshisToDecimal } from "../exactAmounts";
import { CopyButton } from "./CopyButton";
import { Disclosures } from "./Disclosures";
import { Operations } from "./Operations";
import { useSeldon } from "./useSeldon";

const tabs = { Operations: LuArrowLeftRight, Address: LuQrCode, Activity: LuActivity, Disclosures: LuFileCheck };
type Tab = keyof typeof tabs;

function Progress({ phase }: { phase: string }) {
  const [seconds, setSeconds] = React.useState(0);
  React.useEffect(() => {
    const start = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);
  return <div role="status" className="flex items-center gap-2 text-sm">
    <span className="loading loading-spinner loading-sm text-primary" /> {phase} · {seconds}s
  </div>;
}

// SLA1 needs almost the full byte capacity of a QR. Use square modules,
// low error correction and an unobstructed four-module quiet zone.
function PrivateQR({ address }: { address: string }) {
  const { size, path } = React.useMemo(() => {
    const qr = qrcode(0, "L");
    qr.addData(address, "Byte");
    qr.make();
    const n = qr.getModuleCount();
    let path = "";
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      if (qr.isDark(y, x)) path += "M" + (x + 4) + " " + (y + 4) + "h1v1h-1z";
    }
    return { size: n + 8, path };
  }, [address]);
  return <svg role="img" aria-label="Private address QR" className="mx-auto w-full max-w-xl" shapeRendering="crispEdges"
    viewBox={`0 0 ${size} ${size}`}>
    <rect width="100%" height="100%" fill="white" /><path fill="black" d={path} />
  </svg>;
}

function Receive({ address }: { address: string }) {
  const [show, setShow] = React.useState(false);
  return <section className="neurai-card neurai-stack min-w-0">
    <div>
      <h3 className="neurai-card__title">Private receiving address · SLA1</h3>
      <p className="neurai-hint">Only use this address for private Seldon payments on testnet. Share the entire address.</p>
    </div>
    <code className="break-all">{address.slice(0, 20)}…{address.slice(-16)}</code>
    <div className="flex gap-2 flex-wrap">
      <CopyButton label="Copy address" value={address} />
      <button className="neurai-btn--secondary btn-sm" aria-expanded={show} onClick={() => setShow(!show)}>{show ? "Hide QR" : "Show QR"}</button>
    </div>
    {show && <PrivateQR address={address} />}
    <details>
      <summary className="cursor-pointer">Full address</summary>
      <textarea id="seldon-address" aria-label="Full SLA1 address" className="neurai-textarea font-mono text-xs break-all mt-2"
        rows={5} readOnly spellCheck={false} value={address} onFocus={e => e.currentTarget.select()} />
    </details>
  </section>;
}

function Activity({ receipts, check }: { receipts: Receipt[]; check(txid: string): void }) {
  const [count, setCount] = React.useState(20);
  return <section className="neurai-card neurai-stack min-w-0">
    <h3 className="neurai-card__title">Private receipts</h3>
    {!receipts.length && <p className="neurai-hint">No receipts for this account yet.</p>}
    {receipts.slice(0, count).map((r, i) => <div key={r.txid + i} className="border-t border-base-300 pt-3">
      <div className="flex justify-between flex-wrap gap-1">
        <strong>{satoshisToDecimal(r.amount)} XNA</strong>
        <span className="text-sm">{r.status} · {r.confirmations} {r.confirmations === 1 ? "confirmation" : "confirmations"}</span>
      </div>
      <code className="text-xs break-all">{r.txid}</code>
      {r.spent_by && <p className="text-xs break-all">Spent by <code>{r.spent_by}</code></p>}
      <div className="flex flex-wrap gap-2 mt-2">
        <CopyButton label="Copy TXID" value={r.txid} />
        {r.spent_by && <button className="neurai-btn--secondary btn-sm" onClick={() => check(r.spent_by)}>Check spend</button>}
      </div>
    </div>)}
    {receipts.length > count && <button className="neurai-btn--secondary" onClick={() => setCount(count + 20)}>Show more</button>}
  </section>;
}

function Account({ wallet, state }: { wallet: Wallet; state: ReturnType<typeof useSeldon> }) {
  const [tab, setTab] = React.useState<Tab>("Operations");
  const [txid, setTxid] = React.useState("");
  const { session, snapshot, phase, draft } = state;
  React.useEffect(() => {
    if (draft || state.completed) setTab("Operations");
  }, [draft, state.completed]);
  if (!session) return null;
  return <>
    <nav aria-label="Privacy Pool" className="grid gap-2 grid-cols-2 sm:grid-cols-4">
      {(Object.keys(tabs) as Tab[]).map(name => {
        const Icon = tabs[name];
        return <button key={name} aria-pressed={name === tab} disabled={!!phase || !!draft}
          className={"neurai-btn--secondary " + (name === tab ? "border-primary bg-accent" : "bg-base-200")}
          onClick={() => { setTab(name); setTxid(""); }}><Icon aria-hidden />{name}</button>;
      })}
    </nav>
    {tab === "Operations" && <Operations wallet={wallet} state={state} />}
    {tab === "Address" && snapshot && <Receive address={snapshot.address} />}
    {tab === "Activity" && snapshot && <Activity receipts={snapshot.receipts} check={id => { setTxid(id); setTab("Disclosures"); }} />}
    {tab === "Disclosures" && <Disclosures initialTxid={txid} wallet={wallet} call={session.call}
      account={session.account} busy={!!phase || !snapshot} run={state.run} />}
  </>;
}

export default function SeldonWallet({ wallet }: { wallet: Wallet }) {
  const state = useSeldon(wallet);
  const { session, snapshot, phase, draft, pending, lock, refresh } = state;
  const [account, setAccount] = React.useState("0");
  return <div className="neurai-stack min-w-0 w-full max-w-4xl mx-auto">
    <section className="neurai-card neurai-stack min-w-0">
      <div className="flex justify-between items-center flex-wrap gap-3">
        <div>
          <p className="neurai-eyebrow">Experimental · Testnet only</p>
          <h2 className="neurai-card__title flex items-center gap-2"><LuShieldCheck className="text-primary" aria-hidden />
            Seldon v1 · {session ? "Account " + session.account : "Privacy Pool"}</h2>
        </div>
        <div className="flex gap-2 flex-wrap">
          {session && <button className="neurai-btn--secondary" disabled={!!phase || !!draft} onClick={refresh}>Sync</button>}
          {(session || phase) && <button className="neurai-btn--secondary" onClick={lock}>{phase ? "Cancel and lock" : "Lock"}</button>}
        </div>
      </div>
      {!session && <>
        <p className="text-sm">Use the same recovery words, passphrase and account number as in NeuraiWallet. Start with account 0. Your browser checks the pool history and builds proofs locally. Use test funds and only one device at a time.</p>
        <div className="flex gap-3 flex-wrap items-end">
          <label><span className="neurai-label">Account number (0–63)</span>
            <input type="number" min="0" max="63" className="neurai-input" disabled={!!phase} value={account} onChange={e => setAccount(e.target.value)} />
          </label>
          <button className="neurai-btn--primary" disabled={!!phase || !account} onClick={() => state.open(Number(account))}>Open private wallet</button>
        </div>
      </>}
      {phase && <Progress phase={phase} />}
      {state.error && <p role="alert" className="text-error break-words">{state.error}</p>}
      {snapshot && <div>
        <p className="neurai-eyebrow">Confirmed private balance</p>
        <strong className="text-3xl tabular-nums">{satoshisToDecimal(snapshot.balance.confirmed)} XNA</strong>
        <p className="neurai-hint">Verified through block {snapshot.tip.height}.{pending && !draft && " Pending transactions are not reflected yet."}</p>
      </div>}
    </section>
    {session && <Account wallet={wallet} state={state} />}
  </div>;
}
