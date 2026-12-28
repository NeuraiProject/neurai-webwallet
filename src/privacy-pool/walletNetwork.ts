// These are jswallet identifiers. The signer calls the same strict witness
// families xna-test (ECDSA) and xna-pq-test (PQ).
export function depositNetwork(network: string) {
  if (network === "xna-ecdsa-test") return "xna-test";
  if (network === "xna-pq-strict-test") return "xna-pq-test";
  return null;
}

export const SELDON_NETWORKS = ["xna-ecdsa-test", "xna-pq-strict-test", "xna-legacy-test", "xna-test"];

export function supportsSeldon(network: string) {
  return SELDON_NETWORKS.includes(network);
}
