import { computeTxid, parseTransaction } from "@neuraiproject/neurai-create-transaction";
import { decryptRecord, encryptRecord } from "../utils/encryptedRecord";
import type { Draft } from "./transactions";
import { SELDON_NETWORKS } from "./walletNetwork";

const PREFIX = "seldon_pending:";
const LEGACY_PREFIX = "privacy_wallet:";

export class PendingElsewhere extends Error {}

// A signed transaction survives a lost reply, lock or reload. Never replay it
// automatically. A second tab must not overwrite an unresolved transaction.
export function pendingStore(network: string, key: CryptoKey, signal: AbortSignal) {
  const name = PREFIX + network;
  let stored = localStorage.getItem(name);
  // All transparent families share a seed's private notes. Keep the record
  // with its original wallet for sign-out and funding key selection.
  const others = SELDON_NETWORKS.filter(n => n !== network).map(n => ({
    network: n, name: PREFIX + n, stored: localStorage.getItem(PREFIX + n),
  }));

  function check() {
    signal.throwIfAborted();
    if (stored !== localStorage.getItem(name) || others.some(r => r.stored !== localStorage.getItem(r.name))) {
      throw new Error("Pending payment changed. Reopen the private wallet.");
    }
  }

  async function read() {
    check();
    for (const other of others) {
      if (!other.stored) continue;
      try {
        await decryptRecord(key, other.name, other.stored);
      } catch {
        // This saved wallet uses unrelated recovery words or a different passphrase.
        continue;
      }
      throw new PendingElsewhere("Resolve the pending Seldon transaction in " + other.network + " first.");
    }
    check();
    if (stored === null) return null;
    const draft = await decryptRecord(key, name, stored) as Draft;
    check();
    if (computeTxid(draft.raw) !== draft.txid) throw new Error("Invalid pending payment.");
    return draft;
  }

  return {
    read,
    async save(draft: Draft) {
      if (computeTxid(draft.raw) !== draft.txid) throw new Error("Invalid pending payment.");
      const previous = await read();
      if (previous || draft.fundedBy) {
        const { inputs } = parseTransaction(draft.raw);
        if (!previous?.funding || previous.txid !== draft.fundedBy || draft.action !== "deposit" || draft.funding ||
            previous.account !== draft.account || previous.amount !== draft.amount || previous.fee !== draft.fee ||
            inputs.length !== 1 || inputs[0].txid !== previous.txid || inputs[0].vout !== previous.fundingVout) {
          throw new Error("Check the previous payment first.");
        }
      }
      const record = await encryptRecord(key, name, draft);
      const commit = () => {
        check();
        localStorage.setItem(name, record);
        stored = record;
      };
      if (navigator.locks) await navigator.locks.request("seldon-pending", commit);
      else commit();
    },
    check,
    clear() {
      check();
      localStorage.removeItem(name);
      stored = null;
    },
  };
}

export function forgetPrivacyWallet(network?: string) {
  for (const prefix of [PREFIX, LEGACY_PREFIX]) {
    if (network) localStorage.removeItem(prefix + network);
    else for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix)) localStorage.removeItem(key);
    }
  }
}
