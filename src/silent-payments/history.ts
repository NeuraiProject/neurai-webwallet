/**
 * The addresses that received silent payments are not among the wallet's own
 * (each one is derived from the payment's inputs), so the wallet's history
 * does not include them. These helpers add their movements, read the same way
 * jswallet reads the wallet's: one getaddressdeltas call.
 */
import type { Wallet } from "@neuraiproject/neurai-jswallet";
import type { ReceivedSilentPayment } from "./record";

/** Each address that received a payment, once. */
export function silentPaymentAddresses(payments: readonly ReceivedSilentPayment[] | null | undefined): string[] {
  return [...new Set((payments ?? []).map((p) => p.address))];
}

/**
 * The wallet's address deltas (`wallet.getHistory()`) with those of
 * `silentAddresses` added. A failure reading the latter leaves the wallet's
 * own history: the page shows what it can instead of nothing.
 */
export async function historyWithSilentPayments<T = unknown>(wallet: Wallet, silentAddresses: readonly string[]): Promise<T[]> {
  if (silentAddresses.length === 0) return ((await wallet.getHistory()) ?? []) as unknown as T[];
  const own = new Set(wallet.getAddresses());
  // Never ask twice for an address the wallet already reads: its deltas would count double.
  const addresses = silentAddresses.filter((address) => !own.has(address));
  const [history, silent] = await Promise.all([
    wallet.getHistory(),
    addresses.length === 0
      ? Promise.resolve([])
      : (wallet.rpc("getaddressdeltas", [{ addresses, assetName: "" }]) as Promise<unknown[] | null>).catch(() => []),
  ]);
  return [...((history ?? []) as unknown as T[]), ...((silent ?? []) as T[])];
}
