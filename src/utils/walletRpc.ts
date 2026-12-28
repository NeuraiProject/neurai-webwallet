import { computeTxid } from "@neuraiproject/neurai-create-transaction";
import type { Wallet } from "@neuraiproject/neurai-jswallet";
import { assertRpcGenesis, getRPC, MAINNET_GENESIS_HASH, TESTNET_GENESIS_HASH } from "@neuraiproject/neurai-rpc";
import { isTestnetChain } from "../buildTarget";
import type { RpcConfig } from "./rpcConfig";

type Rpc = Wallet["rpc"];

export async function checkChain(rpc: Rpc, network: string) {
  await assertRpcGenesis(rpc, isTestnetChain(network) ? TESTNET_GENESIS_HASH : MAINNET_GENESIS_HASH);
}

// jswallet already checks the testnet genesis before scanning addresses.
export async function preflightMainnet(config: RpcConfig) {
  const rpc = getRPC(config.username || "anonymous", config.password || "anonymous", config.url);
  await assertRpcGenesis(rpc, MAINNET_GENESIS_HASH);
}

// All publishers, including sweep, Seldon and silent payments, use wallet.rpc.
// Check the chain again before each broadcast and verify the node's receipt.
export function guardWalletRpc(rpc: Rpc, network: string, active: () => boolean): Rpc {
  function requireActive() {
    if (!active()) throw new Error("This wallet session has ended.");
  }
  return async (method, params) => {
    requireActive();
    // A mempool preflight also gives the node a fully signed transaction.
    if (method === "testmempoolaccept") {
      await checkChain(rpc, network);
      requireActive();
    }
    if (method !== "sendrawtransaction") return rpc(method, params);
    const raw = params[0];
    if (typeof raw !== "string" || !raw) throw new Error("Missing signed transaction.");
    const expected = computeTxid(raw);
    await checkChain(rpc, network);
    requireActive();
    const result = await rpc(method, [raw, ...params.slice(1)]);
    if (typeof result !== "string" || result.toLowerCase() !== expected) {
      throw new Error(`The RPC server did not confirm the expected transaction ID. Check ${expected} before retrying.`);
    }
    return expected;
  };
}
