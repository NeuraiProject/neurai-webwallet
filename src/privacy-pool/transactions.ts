import {
  assertSeldonDeposit, computeTxid, decodeAddress, encodeDestinationScript, isSeldonPoolScript, parseTransaction,
} from "@neuraiproject/neurai-create-transaction";
import bs58check from "bs58check";
import type { Wallet } from "@neuraiproject/neurai-jswallet";
import { isSeldonAddress } from "@neuraiproject/neurai-privacy";
import { sign } from "@neuraiproject/neurai-sign-transaction";
import { utxoId, type CoinUtxo } from "../coinControlWallet";
import { amountFromInput, decimalToSatoshis, satoshisToDecimal, toRawInteger } from "../exactAmounts";
import type { SeldonCall } from "./client";
import { depositNetwork, supportsSeldon } from "./walletNetwork";

export const FEES = ["0.1", "0.2", "0.4", "0.8", "1.6"];
export type Payment = {
  action: "deposit" | "send" | "withdraw";
  account: number;
  amount: string;
  fee: string;
  destination: string;
};

export type Draft = Payment & {
  funding: boolean;
  fundingVout?: number;
  // Only for the second approval of a two-transaction deposit.
  fundedBy?: string;
  networkFee: string;
  raw: string;
  txid: string;
};

export function terms({ amount, fee }: Pick<Payment, "amount" | "fee">) {
  const net = decimalToSatoshis(amountFromInput(amount));
  if (!FEES.includes(fee)) throw new Error("Choose a Seldon fee.");
  const price = decimalToSatoshis(fee);
  if (net + price > 2100000000000000000n) throw new Error("Amount plus fee exceeds the XNA limit.");
  return { net, price, total: net + price };
}

const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");

export function withdrawalScript(address: string) {
  let script: string;
  if (address.startsWith("2")) {
    const bytes = bs58check.decode(address);
    if (bytes.length !== 21 || bytes[0] !== 196) throw new Error("Invalid testnet P2SH address.");
    script = "a914" + hex(bytes.slice(1)) + "87";
  } else {
    if (!decodeAddress(address).network.endsWith("-test")) throw new Error("Expected a testnet address.");
    script = hex(encodeDestinationScript(address));
  }
  if (!isSeldonPoolScript(script)) throw new Error("Unsupported Seldon destination.");
  return script;
}

async function spendable(wallet: Wallet, coin: CoinUtxo) {
  const output = await wallet.rpc("gettxout", [coin.txid, coin.outputIndex, true]) as
    { confirmations: number; scriptPubKey: { hex: string } } | null;
  return !!output && Number.isSafeInteger(output.confirmations) && output.confirmations > 0 && output.scriptPubKey?.hex === coin.script;
}

async function previousTransaction(wallet: Wallet, coin: CoinUtxo) {
  const raw = await wallet.rpc("getrawtransaction", [coin.txid, false]);
  if (typeof raw !== "string" || computeTxid(raw) !== coin.txid) throw new Error("Incorrect funding transaction.");
  const output = parseTransaction(raw).outputs[coin.outputIndex];
  if (!output || output.valueSats !== toRawInteger(coin.satoshis) || output.scriptPubKeyHex !== coin.script) {
    throw new Error("The funding output does not match the wallet coin.");
  }
  return raw;
}

// When the exact coin is missing, prepare a separate, reviewed payment to the
// wallet. Only confirmed plain XNA may fund it. Check the actual fee and every
// output independently of the address index and the builder's debug totals.
async function prepareFunding(wallet: Wallet, coins: CoinUtxo[], total: bigint) {
  const addresses = wallet.getAddresses();
  const destination = addresses[0];
  const scoped: Wallet = Object.create(wallet);
  scoped.getUTXOs = async () => coins;
  scoped.getAssetUTXOs = scoped.getUTXOsInMempool = async () => [];
  scoped.rpc = (method, params) => {
    if (method === "testmempoolaccept" || method === "sendrawtransaction") {
      throw new Error("Cannot submit an unreviewed payment.");
    }
    return wallet.rpc(method, params);
  };
  const draft = await scoped.createTransaction({
    amount: satoshisToDecimal(total), toAddress: destination,
    // PQ uses only one derivation branch, so the first unused address can
    // also be the destination. Reserve a separate wallet address for change.
    forcedChangeAddressBaseCurrency: addresses[1],
  });
  const raw = draft.debug.signedTransaction;
  if (!raw) throw new Error("Could not sign the funding transaction.");
  const tx = parseTransaction(raw);
  const known = new Map(coins.map(coin => [utxoId(coin), coin]));
  let fee = 0n;
  for (const { txid, vout } of tx.inputs) {
    const id = txid + ":" + vout;
    const coin = known.get(id);
    if (!coin) throw new Error("Unexpected funding input.");
    known.delete(id);
    await previousTransaction(wallet, coin);
    fee += toRawInteger(coin.satoshis);
  }
  const scripts = new Set(addresses.map(withdrawalScript));
  for (const output of tx.outputs) {
    if (!scripts.has(output.scriptPubKeyHex)) throw new Error("Unexpected funding destination.");
    fee -= output.valueSats;
  }
  const fundingVout = tx.outputs.findIndex(o => o.valueSats === total && o.scriptPubKeyHex === withdrawalScript(destination));
  if (fee < 0n || fundingVout < 0) {
    throw new Error("Incorrect funding amount.");
  }
  return { funding: true, fundingVout, networkFee: satoshisToDecimal(fee), destination, raw };
}

async function signDeposit(wallet: Wallet, call: SeldonCall, payment: Payment, signal: AbortSignal,
  coin: CoinUtxo, previousTx: string, fundedBy?: string): Promise<Draft> {
  const signer = depositNetwork(wallet.network);
  if (!signer) throw new Error("Deposits require a testnet ECDSA or PQ wallet.");
  const { net, price, total } = terms(payment);
  signal.throwIfAborted();
  const vout = coin.outputIndex;
  const unsigned = await call("prepareDeposit", previousTx, vout, net, price, payment.account);
  signal.throwIfAborted();
  // Only a template from our local worker can establish private ownership.
  assertSeldonDeposit(unsigned, { previousTx, vout, amount: net, fee: price });
  const key = wallet.getPrivateKeyByAddress(coin.address);
  if (!key) throw new Error("Missing funding key.");
  const raw = sign(signer, unsigned, [{ ...coin, satoshis: total, value: satoshisToDecimal(total) }],
    { [coin.address]: key }, { debug: false });
  if (!raw) throw new Error("Could not sign the deposit.");
  return { ...payment, raw, txid: computeTxid(raw), funding: false, fundedBy, networkFee: payment.fee,
    destination: await call("address", payment.account) };
}

// The address index may lag or list several identical amounts. Resume only
// the output in the signed self-payment previously approved by the user.
export async function resumeDeposit(wallet: Wallet, call: SeldonCall, funding: Draft, signal: AbortSignal) {
  const { destination: address, txid, raw } = funding;
  if (!funding.funding || funding.action !== "deposit" || computeTxid(raw) !== txid ||
      !wallet.getAddresses().includes(address)) throw new Error("Unexpected funding transaction.");
  const { total } = terms(funding);
  const script = withdrawalScript(address);
  const outputIndex = funding.fundingVout;
  const output = outputIndex === undefined ? undefined : parseTransaction(raw).outputs[outputIndex];
  if (outputIndex === undefined || output?.valueSats !== total || output.scriptPubKeyHex !== script) {
    throw new Error("Incorrect funding amount.");
  }
  const coin = { address, assetName: "XNA", txid, outputIndex, satoshis: String(total), value: satoshisToDecimal(total), script };
  if (!await spendable(wallet, coin)) return null;
  return signDeposit(wallet, call, funding, signal, coin, raw, txid);
}

async function deposit(wallet: Wallet, call: SeldonCall, payment: Payment, signal: AbortSignal): Promise<Draft> {
  if (!depositNetwork(wallet.network)) throw new Error("Deposits require a testnet ECDSA or PQ wallet.");
  const { total } = terms(payment);
  const [unspent, pool] = await Promise.all([wallet.getUTXOs(), wallet.getMempool()]);
  const spent = new Set(pool.map(m => m.prevtxid + ":" + m.prevout));
  const owned = new Set(wallet.getAddresses());
  const coins = unspent.filter(c => c.assetName === "XNA" && owned.has(c.address)
    && Number.isSafeInteger(c.height) && c.height! > 0 && !spent.has(utxoId(c))
    && isSeldonPoolScript(c.script) && withdrawalScript(c.address) === c.script);
  signal.throwIfAborted();
  const coin = coins.find(c => toRawInteger(c.satoshis) === total);
  if (coin) {
    if (!await spendable(wallet, coin)) throw new Error("The funding coin is no longer available. Sync again.");
    return signDeposit(wallet, call, payment, signal, coin, await previousTransaction(wallet, coin));
  }
  const result = await prepareFunding(wallet, coins, total);
  return { ...payment, ...result, txid: computeTxid(result.raw) };
}

export async function preparePayment(wallet: Wallet, call: SeldonCall, payment: Payment, signal: AbortSignal): Promise<Draft> {
  if (!supportsSeldon(wallet.network)) throw new Error("Seldon requires testnet.");
  signal.throwIfAborted();
  const { net, price } = terms(payment);
  const { action, account } = payment;
  const destination = payment.destination.trim();
  if (action === "deposit") return deposit(wallet, call, payment, signal);
  if (action === "send" && !isSeldonAddress(destination)) throw new Error("Enter a valid testnet SLA1 address.");
  const raw = action === "send"
    ? await call("send", net, price, destination, account)
    : await call("withdraw", net, price, withdrawalScript(destination), account);
  return { ...payment, destination, raw, funding: false, networkFee: payment.fee, txid: computeTxid(raw) };
}

export async function transactionStatus(wallet: Wallet, txid: string, syncedHeight: number) {
  let tx;
  try {
    tx = await wallet.rpc("getrawtransaction", [txid, true]) as {
      txid: string; hex: string; confirmations?: number; height?: number; blockhash?: string;
    };
  } catch (error) {
    const e = error as { code?: number; details?: { node_code?: number }; error?: { code?: number } };
    if ((e?.details?.node_code ?? e?.error?.code ?? e?.code) === -5) return "missing";
    throw error;
  }
  if (tx?.txid !== txid || computeTxid(tx.hex) !== txid) throw new Error("Unexpected transaction ID.");
  if (!tx.blockhash) return "pending";
  const { height, confirmations } = tx;
  if (height && Number.isSafeInteger(height) && height > 0 && height <= syncedHeight &&
      confirmations && Number.isSafeInteger(confirmations) && confirmations > 0 &&
      await wallet.rpc("getblockhash", [height]) === tx.blockhash) return "confirmed";
  return "pending";
}
