import type { Wallet } from "@neuraiproject/neurai-jswallet";
import {
  computeTxid, encodeAssetTransferScript, encodeDestinationScript, parseTransaction,
} from "@neuraiproject/neurai-create-transaction";
import { decimalToSatoshis, satoshisToDecimal, toRawInteger } from "./exactAmounts";
import { utxoId } from "./coinControlWallet";

function hex(bytes: Uint8Array) {
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

export async function prepareSweep(wallet: Wallet, wif: string, signal: AbortSignal) {
  // Keep the signed bytes local until confirmation, including on SDK paths
  // that would normally request an early mempool admission check.
  const scoped: Wallet = Object.create(wallet);
  scoped.rpc = async (method, params) => {
    if (signal.aborted || !["getaddressutxos", "estimatesmartfee", "getblockchaininfo", "getrawtransaction"].includes(method)) {
      throw new Error("Cannot prepare sweep.");
    }
    return wallet.rpc(method, params);
  };
  const draft = await scoped.sweep(wif, false);
  if (draft.errorDescription || !draft.UTXOs?.length || !draft.outputs || !draft.rawTransaction) {
    throw new Error("No spendable funds.");
  }

  const raw = draft.rawTransaction;
  const tx = parseTransaction(raw);
  const coins = new Map(draft.UTXOs.map(u => [utxoId(u), u]));
  if (coins.size !== draft.UTXOs.length || tx.inputs.length !== coins.size) throw new Error("Invalid inputs.");
  // The Legacy signature does not commit to the amount. Compute the fee
  // using the funding transactions, independently of the address index.
  let fee = 0n;
  const funding = new Map<string, ReturnType<typeof parseTransaction>>();
  for (const { txid, vout } of tx.inputs) {
    const id = txid + ":" + vout;
    const coin = coins.get(id);
    if (!coin) throw new Error("Unexpected input.");
    coins.delete(id);
    let previous = funding.get(txid);
    if (!previous) {
      const data = await scoped.rpc("getrawtransaction", [txid, false]);
      if (typeof data !== "string" || computeTxid(data) !== txid) throw new Error("Invalid funding transaction.");
      previous = parseTransaction(data);
      funding.set(txid, previous);
    }
    const output = previous.outputs[vout];
    if (!output || output.scriptPubKeyHex !== coin.script ||
        output.valueSats !== (coin.assetName === wallet.baseCurrency ? toRawInteger(coin.satoshis) : 0n)) {
      throw new Error("Invalid funding output.");
    }
    fee += output.valueSats;
  }

  const owned = new Set(wallet.getAddresses());
  const remaining = [...tx.outputs];
  const lines: string[] = [];
  for (const [address, value] of Object.entries(draft.outputs)) {
    if (!owned.has(address)) throw new Error("Unknown destination.");
    let asset = wallet.baseCurrency;
    let amount: bigint;
    let script: string;
    if (typeof value === "number" || typeof value === "string") {
      amount = decimalToSatoshis(value);
      script = hex(encodeDestinationScript(address));
    } else {
      const transfer = (value as { transfer: Record<string, string | number> }).transfer;
      const names = Object.keys(transfer);
      if (names.length !== 1 || names[0] === wallet.baseCurrency) throw new Error("Invalid asset transfer.");
      asset = names[0];
      amount = decimalToSatoshis(transfer[asset]);
      script = hex(encodeAssetTransferScript(address, asset, amount, undefined, undefined,
        { assetMarker: await scoped.resolveAssetMarker() }));
    }
    const sats = asset === wallet.baseCurrency ? amount : 0n;
    const index = remaining.findIndex(o => o.scriptPubKeyHex === script && o.valueSats === sats);
    if (amount <= 0n || index < 0) throw new Error("Invalid sweep destination or amount.");
    remaining.splice(index, 1);
    fee -= sats;
    lines.push(satoshisToDecimal(amount) + " " + asset + " → " + address);
  }
  if (!lines.length || remaining.length || fee < 0n) throw new Error("Invalid sweep totals.");
  lines.push("Network fee: " + satoshisToDecimal(fee) + " XNA");
  return { raw, summary: lines.join("\n\n") };
}
