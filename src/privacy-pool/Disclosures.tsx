import React from "react";
import type { Wallet } from "@neuraiproject/neurai-jswallet";
import { PROFILE, TESTNET, isSeldonAddress, type PaymentProof } from "@neuraiproject/neurai-privacy";
import { amountFromInput, decimalToSatoshis, satoshisToDecimal } from "../exactAmounts";
import { verifyRecoveryPin } from "../utils/recoveryPin";
import { CopyButton } from "./CopyButton";
import type { SeldonCall } from "./client";

export async function verifyProof(
  wallet: Wallet, call: SeldonCall, json: string, address: string, amount: string,
) {
  const expected = decimalToSatoshis(amountFromInput(amount));
  let proof: PaymentProof;
  try { proof = JSON.parse(json); } catch { return false; }
  if (!isSeldonAddress(address) || proof?.genesis !== TESTNET || proof.profile !== PROFILE ||
      typeof proof.txid !== "string" || !/^[0-9a-f]{64}$/.test(proof.txid) ||
      !Number.isSafeInteger(proof.height) || proof.height < 10 || proof.destination !== address ||
      proof.amount !== String(expected) || typeof proof.proof !== "string" || !/^[0-9a-f]{64}$/.test(proof.proof) ||
      typeof proof.blockhash !== "string" || !/^[0-9a-f]{64}$/.test(proof.blockhash)) return false;
  return await call("verifyPayment", proof.txid, proof.height, address, expected, proof.proof)
    && await wallet.rpc("getblockhash", [proof.height]) === proof.blockhash;
}

type Props = {
  initialTxid: string;
  wallet: Wallet;
  call: SeldonCall;
  account: number;
  busy: boolean;
  run(label: string, job: (signal: AbortSignal) => Promise<void>): Promise<void>;
};

export function Disclosures({ initialTxid, wallet, call, account, busy, run }: Props) {
  const [txid, setTxid] = React.useState(initialTxid);
  const [json, setJson] = React.useState("");
  const [address, setAddress] = React.useState("");
  const [amount, setAmount] = React.useState("");
  const [result, setResult] = React.useState("");
  const [proof, setProof] = React.useState<PaymentProof | null>(null);
  const [secret, setSecret] = React.useState("");
  const [pin, setPin] = React.useState("");
  const generation = React.useRef(0);

  const hide = React.useCallback(() => {
    generation.current++;
    setSecret("");
    setPin("");
  }, []);
  React.useEffect(() => {
    const onVisibility = () => { if (document.hidden) hide(); };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      generation.current++;
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [hide]);
  React.useEffect(() => {
    if (!secret && !pin) return;
    const timer = setTimeout(hide, 60_000);
    return () => clearTimeout(timer);
  }, [secret, pin, hide]);

  function reveal(method: "exportViewKey" | "exportAuditKey") {
    const access = method === "exportViewKey" ? "incoming payments and change" : "incoming payments, change and spending";
    hide();
    if (!window.confirm("Anyone with this key can inspect past and future " + access +
      " for account " + account + ". Copies cannot be revoked. Reveal the key?")) return;
    const request = generation.current;
    void run("Verifying PIN", async signal => {
      await verifyRecoveryPin(pin, wallet.network, wallet._mnemonic, wallet._passphrase);
      signal.throwIfAborted();
      if (request !== generation.current) return;
      const key = await call(method, account);
      signal.throwIfAborted();
      if (request === generation.current) setSecret(key);
    });
  }

  return <section className="neurai-card neurai-stack min-w-0">
    <h3 className="neurai-card__title">Payment proofs and read access</h3>
    <details open={!!initialTxid}>
      <summary className="cursor-pointer">Prove a payment</summary>
      <div className="neurai-stack mt-3">
        <p className="neurai-hint">Share the first private output of a confirmed transfer from this account. The proof reveals the destination and amount to anyone with a copy.</p>
        <input aria-label="Payment transaction ID" className="neurai-input" placeholder="Transaction ID" value={txid}
          disabled={busy} onChange={e => { setTxid(e.target.value); setProof(null); }} />
        <button className="neurai-btn--secondary self-start" disabled={busy || !/^[0-9a-f]{64}$/.test(txid.trim())}
          onClick={() => run("Creating payment proof", async signal => {
            const value = await call("paymentProof", txid.trim(), account);
            signal.throwIfAborted();
            setProof(value);
          })}>Create proof</button>
        {proof && <>
          <span>Payment of {satoshisToDecimal(proof.amount)} XNA at block {proof.height}</span>
          <textarea aria-label="Payment proof" className="neurai-textarea font-mono text-xs" rows={4} readOnly
            onFocus={e => e.currentTarget.select()} value={JSON.stringify(proof)} />
          <CopyButton value={JSON.stringify(proof)} label="Copy proof" />
        </>}
      </div>
    </details>
    <details>
      <summary className="cursor-pointer">Verify a payment</summary>
      <fieldset disabled={busy} className="neurai-stack min-w-0 mt-3" onChange={() => setResult("")}>
        <p className="neurai-hint">Enter the destination and amount you expected independently of the proof. Verification is local and does not identify the sender.</p>
        <textarea className="neurai-textarea" aria-label="Proof JSON" placeholder="Proof JSON" value={json} onChange={e => setJson(e.target.value)} />
        <textarea className="neurai-textarea" aria-label="Expected SLA1 address" placeholder="Expected SLA1 address" value={address} onChange={e => setAddress(e.target.value)} />
        <input className="neurai-input" aria-label="Expected XNA" placeholder="Expected XNA" inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} />
        <button className="neurai-btn--secondary self-start" onClick={() => run("Verifying payment proof", async signal => {
          setResult("");
          const valid = await verifyProof(wallet, call, json, address.trim(), amount.replace(",", "."));
          signal.throwIfAborted();
          setResult(valid ? "Payment verified for the expected amount and destination." : "Proof does not match this payment or chain.");
        })}>Verify proof</button>
        {result && <p role="status">{result}</p>}
      </fieldset>
    </details>
    <details onToggle={e => { if (!e.currentTarget.open) hide(); }}>
      <summary className="cursor-pointer">Export a read key for account {account}</summary>
      <p className="neurai-hint">The view key shows incoming payments and change. The audit key also reveals spending. Share only with a trusted reviewer. Neither key can spend funds.</p>
      {secret ? <>
        <p className="neurai-hint">The key disappears after one minute or when you leave this tab.</p>
        <textarea readOnly spellCheck={false} aria-label="Sensitive read key" className="neurai-textarea font-mono text-xs"
          value={secret} onFocus={e => e.currentTarget.select()} />
        <button className="neurai-btn--secondary" onClick={hide}>Hide key</button>
      </> : <>
        <label className="block mt-3">
          <span className="neurai-label">Wallet PIN</span>
          <input type="password" className="neurai-input" autoComplete="off" maxLength={24} disabled={busy}
            value={pin} onChange={e => setPin(e.target.value)} />
        </label>
        <div className="flex flex-wrap gap-2 my-3">
          <button className="neurai-btn--secondary" disabled={busy || pin.length < 6} onClick={() => reveal("exportViewKey")}>Reveal view key</button>
          <button className="neurai-btn--secondary" disabled={busy || pin.length < 6} onClick={() => reveal("exportAuditKey")}>Reveal audit key</button>
        </div>
      </>}
    </details>
  </section>;
}
