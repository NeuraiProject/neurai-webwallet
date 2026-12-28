import React from "react";
import type { Wallet } from "@neuraiproject/neurai-jswallet";
import type { Balance, Receipt, Tip } from "@neuraiproject/neurai-privacy";
import { openSeldon, type SeldonCall } from "./client";
import { PendingElsewhere, pendingStore } from "./privacyLocal";
import { preparePayment, resumeDeposit, terms, transactionStatus, type Draft, type Payment } from "./transactions";

type Snapshot = { tip: Tip; address: string; balance: Balance; receipts: Receipt[] };
type Session = {
  account: number;
  call: SeldonCall;
  store: ReturnType<typeof pendingStore>;
  signal: AbortSignal;
};
type Status = "unknown" | "pending" | "missing" | "otherAccount" | "unavailable" | "failed";

export function useSeldon(wallet: Wallet) {
  const controller = React.useRef<AbortController | null>(null);
  const running = React.useRef(false);
  const [session, setSession] = React.useState<Session | null>(null);
  const [snapshot, setSnapshot] = React.useState<Snapshot | null>(null);
  const [draft, setDraft] = React.useState<Draft | null>(null);
  const [pending, setPending] = React.useState<Draft | null>(null);
  const [completed, setCompleted] = React.useState<Draft | null>(null);
  const [status, setStatus] = React.useState<Status>("unknown");
  const [phase, setPhase] = React.useState("");
  const [error, setError] = React.useState("");

  const lock = React.useCallback(() => {
    controller.current?.abort();
    controller.current = null;
    running.current = false;
    setSession(null);
    setSnapshot(null);
    setDraft(null);
    setPending(null);
    setCompleted(null);
    setStatus("unknown");
    setPhase("");
    setError("");
  }, []);
  React.useEffect(() => {
    lock();
    window.addEventListener("pagehide", lock);
    return () => {
      controller.current?.abort();
      window.removeEventListener("pagehide", lock);
    };
  }, [wallet, lock]);

  async function run(label: string, job: (signal: AbortSignal) => Promise<void>) {
    if (running.current) return;
    running.current = true;
    const owner = controller.current ??= new AbortController();
    setError("");
    setPhase(label);
    try {
      await job(owner.signal);
    } catch (e) {
      if (!owner.signal.aborted) setError(e instanceof Error ? e.message : "Seldon operation failed.");
    } finally {
      if (!owner.signal.aborted) {
        running.current = false;
        setPhase("");
      }
    }
  }

  async function checkBranch(tip: Tip, signal: AbortSignal) {
    const hash = await wallet.rpc("getblockhash", [tip.height]);
    signal.throwIfAborted();
    if (hash !== tip.blockhash) throw new Error("The chain changed. Lock and reopen the private wallet.");
  }

  async function sync(current: Session, outstanding: Draft | null) {
    const { call, account, signal, store } = current;
    // The SDK invalidates the old tip when it starts a scan, even on failure.
    setSnapshot(null);
    setStatus("unknown");
    const tip = await call("sync");
    const balance = await call("balance", account);
    const address = await call("address", account);
    const receipts: Receipt[] = [];
    for (let skip = 0; ; skip += 100) {
      const page = await call("transactions", skip);
      signal.throwIfAborted();
      receipts.push(...page.filter(r => r.account === account));
      if (page.length < 100) break;
    }
    setSnapshot({ tip, address, balance, receipts });
    if (!outstanding) return;
    store.check();
    if (outstanding.account !== account) return setStatus("otherAccount");
    const state = await transactionStatus(wallet, outstanding.txid, tip.height);
    signal.throwIfAborted();
    if (state !== "confirmed") return setStatus(state);
    await checkBranch(tip, signal);
    if (outstanding.funding) {
      setPhase("Funding confirmed · Preparing the deposit");
      // Keep the self-payment recoverable until the user approves its
      // successor. The second transaction must never be auto-published.
      try {
        const next = await resumeDeposit(wallet, call, outstanding, signal);
        store.check();
        if (!next) return setStatus("unavailable");
        setDraft(next);
      } catch (e) {
        if (!signal.aborted) setStatus("failed");
        throw e;
      }
      return;
    }
    if (outstanding.action === "deposit" && !receipts.some(r =>
      r.txid === outstanding.txid && r.amount === String(terms(outstanding).net))) {
      throw new Error("Waiting for the matching private deposit receipt. Sync again.");
    }
    store.clear();
    setPending(null);
    setCompleted(outstanding);
  }

  function open(account: number) {
    return run("Opening Seldon", async signal => {
      if (!Number.isInteger(account) || account < 0 || account > 63) throw new Error("Choose an account from 0 to 63.");
      const { call, key } = await openSeldon(wallet, account + 1, signal, (height, target) =>
        setPhase("Verifying Seldon history · " + height + " / " + target));
      signal.throwIfAborted();
      let store;
      let saved;
      try {
        store = pendingStore(wallet.network, key, signal);
        saved = await store.read();
      } catch (e) {
        if (signal.aborted) return;
        lock();
        setError(e instanceof PendingElsewhere ? e.message :
          "Cannot read the encrypted pending payment. Check your wallet and transaction history.");
        return;
      }
      signal.throwIfAborted();
      const current = { call, account, store, signal };
      setSession(current);
      setPending(saved);
      setPhase("Verifying Seldon history");
      await sync(current, saved);
    });
  }

  function refresh() {
    if (!session || draft) return;
    return run("Verifying Seldon history", () => sync(session, pending));
  }

  // Check the cheap public tip before replaying history. A lost broadcast
  // reply can also be resolved without waiting for a new block.
  React.useEffect(() => {
    if (!session || !snapshot || phase || draft || status === "otherAccount") return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const hash = await wallet.rpc("getbestblockhash", []);
        if (cancelled) return;
        if (hash !== snapshot!.tip.blockhash) return void refresh();
        if (pending && ["pending", "unknown", "missing"].includes(status)) {
          const state = await transactionStatus(wallet, pending.txid, snapshot!.tip.height);
          if (cancelled) return;
          if (state === "confirmed") return void refresh();
          setStatus(state);
        }
      } catch { /* Retry on the next poll. */ }
      if (!cancelled) timer = setTimeout(poll, 15_000);
    }
    timer = setTimeout(poll, 15_000);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [session, snapshot, phase, draft, pending, status, wallet]);

  function prepare(payment: Payment) {
    if (!session || !snapshot || pending || draft || payment.account !== session.account) return;
    return run("Preparing transaction locally", async signal => {
      await checkBranch(snapshot.tip, signal);
      session.store.check();
      const result = await preparePayment(wallet, session.call, payment, signal);
      signal.throwIfAborted();
      setDraft(result);
    });
  }

  async function requireMissing(tx: Draft, signal: AbortSignal) {
    const state = await transactionStatus(wallet, tx.txid, snapshot!.tip.height);
    signal.throwIfAborted();
    if (state !== "missing") {
      setStatus("pending");
      throw new Error("The node already knows this transaction. Check its status.");
    }
  }

  function publish() {
    const tx = draft ?? pending;
    if (!session || !tx || !snapshot || (!draft && status !== "missing")) return;
    return run("Submitting the reviewed transaction", async signal => {
      await checkBranch(snapshot.tip, signal);
      if (!draft) await requireMissing(tx, signal);
      if (draft) await session.store.save(tx);
      session.store.check();
      setPending(tx);
      setDraft(null);
      setStatus("unknown");
      // Preflight also discloses a signed transaction. Only do this after
      // explicit approval and a successful encrypted write.
      const [result] = await wallet.rpc("testmempoolaccept", [[tx.raw]]) as { allowed: boolean | number; txid: string }[];
      session.store.check();
      if (result?.txid !== tx.txid || (result.allowed !== true && result.allowed !== 1)) {
        throw new Error("The node did not accept this transaction. Check its status.");
      }
      try {
        const id = await wallet.rpc("sendrawtransaction", [tx.raw]);
        signal.throwIfAborted();
        if (id !== tx.txid) throw new Error();
        setStatus("pending");
      } catch {
        throw new Error("Broadcast not confirmed. Check the transaction status before retrying.");
      }
    });
  }

  function discard() {
    if (draft?.fundedBy || (pending?.funding && ["unavailable", "failed"].includes(status))) {
      if (!window.confirm("Stop the deposit? The confirmed self-payment remains in your transparent wallet unless already spent.")) return;
      void run("Stopping deposit", async () => {
        session!.store.clear();
        setPending(null);
        setDraft(null);
        setStatus("unknown");
      });
    } else if (draft?.action === "deposit") setDraft(null);
    // Discarding an unpublished private spend must release reserved notes.
    else lock();
  }

  function forgetMissing() {
    if (session && snapshot && pending && status === "missing" && window.confirm(
      "Only forget this transaction if you have independently checked it was dropped. It could still confirm. Forget it and lock Seldon?"
    )) {
      void run("Removing pending payment", async signal => {
        await checkBranch(snapshot.tip, signal);
        await requireMissing(pending, signal);
        session.store.clear();
        lock();
      });
    }
  }

  return { session, snapshot, draft, pending, completed, status, phase, error, open, lock, run,
    refresh, prepare, publish, discard, forgetMissing, finish: () => setCompleted(null) };
}
