import React from "react";
import type { Wallet } from "@neuraiproject/neurai-jswallet";
import type { ITransaction } from "./history/History";

// Deduplicate concurrent lookups within one session. Neither RPC errors nor
// data from another wallet should survive as the answer to a later request.
const pending = new WeakMap<Wallet, Map<string, Promise<ITransaction>>>();

export function readTransaction(wallet: Wallet, id: string): Promise<ITransaction> {
  let requests = pending.get(wallet);
  if (!requests) {
    requests = new Map();
    pending.set(wallet, requests);
  }
  const existing = requests.get(id);
  if (existing) return existing;
  const request = (wallet.rpc("getrawtransaction", [id, true]) as Promise<ITransaction>)
    .finally(() => requests.delete(id));
  requests.set(id, request);
  return request;
}

export function useTransaction(wallet: Wallet, transactionId: string) {
  const [snapshot, setSnapshot] = React.useState<{
    wallet: Wallet; transactionId: string; value: ITransaction;
  } | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    readTransaction(wallet, transactionId).then(value => {
      if (!cancelled) setSnapshot({ wallet, transactionId, value });
    }).catch(() => { /* Keep the compact history row available. */ });
    return () => { cancelled = true; };
  }, [wallet, transactionId]);

  return snapshot?.wallet === wallet && snapshot.transactionId === transactionId ? snapshot.value : null;
}
