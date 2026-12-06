/**
 * NIP-047 silent payments: which wallets take part, and how a payment code is
 * recognised. The protocol itself is `@neuraiproject/neurai-silent-payments`.
 */
import type { Wallet } from "@neuraiproject/neurai-jswallet";
import type { NetworkName } from "@neuraiproject/neurai-silent-payments";

type ChainType = Wallet["network"];

/**
 * Wallets that can pay a payment code. A payment is a strict ECDSA witness v3
 * output, which only testnet enforces for now: on mainnet anyone could spend
 * it until the unified fork activates the family. An ECDSA wallet pays from
 * its own coins; Legacy and PQ wallets pass through an ECDSA address of the
 * same words (see build.ts).
 */
const PAYERS: readonly string[] = ["xna-test", "xna-legacy-test", "xna-ecdsa-test", "xna-pq-strict-test"];

/** Like the node, only strict ECDSA wallets have a silent payment identity. */
const RECEIVERS: readonly string[] = ["xna-ecdsa-test"];

/** jswallet network of the ECDSA coins that pay a code from a Legacy or PQ testnet wallet. */
export const BRIDGE_NETWORK: ChainType = "xna-ecdsa-test";

/** neurai-sign-transaction label of ECDSA witness v3 coins on testnet (the chain and WIF version it signs for). */
export const BRIDGE_SIGNER_NETWORK = "xna-test";

export function canPaySilentPayments(network: string): boolean {
  return PAYERS.includes(network);
}

export function canReceiveSilentPayments(network: string): boolean {
  return RECEIVERS.includes(network);
}

/** Network of the payment codes a wallet uses (`tnsp1…`); null where silent payments are not active. */
export function silentPaymentNetworkFor(network: string): NetworkName | null {
  return canPaySilentPayments(network) ? "test" : null;
}

/** True for text shaped like a payment code. The checksum and the network are checked when it is used. */
export function looksLikeSilentPaymentCode(text: string): boolean {
  return /^t?nsp1/i.test(text.trim());
}
