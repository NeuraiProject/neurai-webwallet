import React from "react";
import type { Wallet } from "@neuraiproject/neurai-jswallet";
import { supportsSeldon } from "./privacy-pool/walletNetwork";

const SeldonWallet = React.lazy(() => import("./privacy-pool/SeldonWallet"));

// Leaving the pool closes its worker. Reopening recovers an approved
// transaction from encrypted storage, never an unapproved draft.
export function PrivacyPanel({ active, wallet }: { active: boolean; wallet: Wallet }) {
  if (!active) return null;
  if (!supportsSeldon(wallet.network)) {
    return <section className="neurai-card" role="status">Seldon is available on testnet only.</section>;
  }
  return <React.Suspense fallback={<p role="status">Loading Seldon…</p>}>
    <SeldonWallet key={wallet.network + ":" + wallet.getAddresses()[0]} wallet={wallet} />
  </React.Suspense>;
}
