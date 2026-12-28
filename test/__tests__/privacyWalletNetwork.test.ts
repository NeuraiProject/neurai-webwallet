import { networkFor } from "@/networkOptions";
import { depositNetwork, supportsSeldon } from "@/privacy-pool/walletNetwork";
import { terms, withdrawalScript } from "@/privacy-pool/transactions";

it.each([["ecdsa", "xna-test"], ["pq", "xna-pq-test"]] as const)(
  "translates the testnet %s picker for Seldon deposit signatures", (family, signer) => {
    const network = networkFor("testnet", family);
    expect(supportsSeldon(network)).toBe(true);
    expect(depositNetwork(network)).toBe(signer);
  });

it.each(["xna-test", "xna-legacy-test"])("opens private accounts but refuses Legacy deposits on %s", network => {
  expect(supportsSeldon(network)).toBe(true);
  expect(depositNetwork(network)).toBeNull();
});

it.each(["xna", "xna-legacy", "xna-ecdsa", "xna-pq-strict", "xna-pq-test", "xna-authscript-test", "unknown-test"])(
  "blocks the private wallet on %s", network => {
    expect(supportsSeldon(network)).toBe(false);
    expect(depositNetwork(network)).toBeNull();
  });

it("validates the payout chain, address checksum and script family locally", () => {
  expect(withdrawalScript("tnq1rpqlhk9qucn28drzp33ugu2unxqf7y7qq887ll2q644739m49ph0sluj0re")).toMatch(/^5320/);
  expect(withdrawalScript("tpq1zxu7utdtg4xxghu793rrpxd0whwfns2kaekgadnvk2l63f789a8ysrcg5fq")).toMatch(/^5220/);
  for (const address of ["tDjYjjNMUiEfSKxSWB5RhgNqFWHCzdGtf3", "tnq1rBAD", "tnzk1old",
    "nq1rut29h39kfgek5r4fz2y8c0sg66lpvmszt7l58qw47hhxehgq5xwqnwmrj8"]) {
    expect(() => withdrawalScript(address)).toThrow();
  }
});

it("keeps price and net amount in exact integer units and only accepts Seldon fee tiers", () => {
  expect(terms({ amount: "95000000.12345678", fee: "0.1" }).total).toBe(9500000022345678n);
  expect(terms({ amount: "0.00000001", fee: "1.6" }).total).toBe(160000001n);
  for (const amount of ["21000000000", "1.000000001", "-1", "0", "1e-8", ""]) {
    expect(() => terms({ amount, fee: "0.2" })).toThrow();
  }
  expect(() => terms({ amount: "1", fee: "0.3" })).toThrow();
});
