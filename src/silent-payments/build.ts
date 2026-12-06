/**
 * Building and signing NIP-047 payments.
 *
 * The output that pays a code is derived from the inputs that pay it, so the
 * inputs are chosen first and never change afterwards. Receivers only find a
 * payment whose inputs are all strict ECDSA v3 coins spent with the default
 * template, in a version 2 transaction:
 *
 * - an ECDSA wallet pays from its own coins (buildDirectCodePayment);
 * - Legacy and PQ wallets make two transactions (buildBridgeCodePayment): the
 *   first moves the amount to the first ECDSA change address of the same
 *   words, the second pays the code from there;
 * - the coins received at the wallet's own code are spent apart from the rest,
 *   and their change goes back to the code (buildSilentCoinsPayment).
 */
import NeuraiWallet, { type Wallet } from "@neuraiproject/neurai-jswallet";
import {
  computeTxid,
  createPaymentTransaction,
  encodeDestinationScript,
  parseTransaction,
} from "@neuraiproject/neurai-create-transaction";
import { estimateVirtualSize, getAddressKind, sign } from "@neuraiproject/neurai-sign-transaction";
import {
  bytesToHex,
  checkCode,
  createOutputs,
  decodeWIF,
  paymentPrivateKeyWIF,
  type DerivedOutput,
  type SilentPaymentKeys,
} from "@neuraiproject/neurai-silent-payments";
import { createCoinControlledTransaction, loadCoinUtxos, type CoinUtxo } from "../coinControlWallet";
import { decimalToSatoshis, satoshisToDecimal, toRawInteger } from "../exactAmounts";
import {
  BRIDGE_NETWORK,
  BRIDGE_SIGNER_NETWORK,
  canReceiveSilentPayments,
  looksLikeSilentPaymentCode,
  silentPaymentNetworkFor,
} from "./network";
import type { ReceivedSilentPayment } from "./record";
import { paymentFor, type Rpc } from "./scan";

/** Where an output goes: a payment code, whose address the inputs derive, or a plain address. */
export type Destination = { code: string } | { address: string };
type PaymentOutput = Destination & { valueSats: bigint };

export interface SilentPaymentDraft {
  /** Signed transaction to broadcast; the first one of a two-step payment. */
  signedHex: string;
  /** Second transaction of a two-step payment, signed as well. */
  chainedHex?: string;
  /** ECDSA address a two-step payment passes through. */
  bridge?: string;
  /** What the recipient gets, in satoshis. */
  amountSats: bigint;
  /** Network fee of every transaction together, in satoshis. */
  feeSats: bigint;
  /** Network fee of the first transaction of a two-step payment. */
  firstFeeSats?: bigint;
  /** Change returned to the wallet (or to its code), in satoshis. */
  changeSats: bigint;
  /** Address of the recipient's output; derived from the inputs when it pays a code. */
  paidAddress: string;
  /** Inputs of the (first) transaction. */
  inputs: number;
}

/** What jswallet pays when the node has no estimate: 0.05 XNA per 1,000 virtual bytes. */
const DEFAULT_FEE_RATE = "0.05";

/** Fee rate in satoshis per 1,000 virtual bytes, the way jswallet asks for it: the node's estimate for 20 blocks. */
export async function feeRateSatsPerKvB(rpc: Rpc): Promise<bigint> {
  try {
    const answer = (await rpc("estimatesmartfee", [20])) as { feerate?: unknown; errors?: unknown } | null;
    if (answer && !answer.errors && (typeof answer.feerate === "number" || typeof answer.feerate === "string")) {
      const rate = decimalToSatoshis(answer.feerate);
      if (rate > 0n) return rate;
    }
  } catch {
    // No estimate: the default below.
  }
  return decimalToSatoshis(DEFAULT_FEE_RATE);
}

/** Rounded up, like jswallet: at most one satoshi above the node's integer truncation. */
const feeFor = (vbytes: number, rate: bigint) => (BigInt(vbytes) * rate + 999n) / 1000n;

/** Virtual size of a version 2 transaction spending `inputs` to outputs of these addresses, signatures included. */
function estimateVbytes(inputs: CoinUtxo[], outputAddresses: string[]): number {
  const { rawTx } = createPaymentTransaction({
    version: 2,
    inputs: inputs.map((u) => ({ txid: u.txid, vout: u.outputIndex })),
    payments: outputAddresses.map((address) => ({ address, valueSats: 0n })),
  });
  return estimateVirtualSize(BRIDGE_SIGNER_NETWORK, rawTx, inputs);
}

const DUST_SATS: Record<string, bigint> = { p2pkh: 546n, ecdsa: 336n, pq: 3060n, authscript: 3060n };

/** The node's dust limit of an output to `address` (3,000 sat/kvB relay dust fee); below it the transaction is refused. */
export function dustThresholdSats(address: string): bigint {
  return DUST_SATS[getAddressKind(address)] ?? 546n;
}

const sumSats = (coins: CoinUtxo[]) => coins.reduce((sum, c) => sum + toRawInteger(c.satoshis), 0n);
const largestFirst = (coins: CoinUtxo[]) =>
  [...coins].sort((a, b) => {
    const d = toRawInteger(b.satoshis) - toRawInteger(a.satoshis);
    return d > 0n ? 1 : d < 0n ? -1 : 0;
  });

/** Throws unless `code` is a payment code a wallet on `network` can pay. */
export function checkSilentPaymentCode(code: string, network: string): void {
  const codeNetwork = silentPaymentNetworkFor(network);
  if (!codeNetwork) throw new Error("Silent payments are not active on this network yet.");
  const check = checkCode(code.trim(), codeNetwork);
  if (check.valid) return;
  if (check.reason === "network") throw new Error("This payment code belongs to another network.");
  throw new Error(`Invalid silent payment code (${check.reason}).`);
}

/**
 * Signs the version 2 transaction spending all of `inputs` to `outputs`, in
 * that order. An output with a `code` pays a new address derived from the
 * inputs (strict v3 coins with WIF keys), returned in `derived` in the same
 * order. The decoded private keys are wiped once the addresses are derived.
 */
export function signPayment(
  inputs: CoinUtxo[],
  keys: Record<string, string>,
  outputs: PaymentOutput[],
): { signedHex: string; derived: DerivedOutput[] } {
  const recipients = outputs.flatMap((o) => ("code" in o ? [{ code: o.code }] : []));
  let derived: DerivedOutput[] = [];
  if (recipients.length > 0) {
    const senderInputs: { txid: string; vout: number; privateKey: Uint8Array; script: string }[] = [];
    try {
      for (const u of inputs) {
        const wif = keys[u.address];
        if (typeof wif !== "string") throw new Error(`No ECDSA key for ${u.address}`);
        // `script` makes the library refuse any input a receiver would not accept.
        senderInputs.push({ txid: u.txid, vout: u.outputIndex, privateKey: decodeWIF(wif, "test"), script: u.script });
      }
      derived = createOutputs(senderInputs, recipients, { network: "test" });
    } finally {
      for (const input of senderInputs) input.privateKey.fill(0);
    }
  }
  let next = 0;
  const payments = outputs.map((o) => ({ address: "code" in o ? derived[next++].address : o.address, valueSats: o.valueSats }));
  const { rawTx } = createPaymentTransaction({
    version: 2,
    inputs: inputs.map((u) => ({ txid: u.txid, vout: u.outputIndex })),
    payments,
  });
  // The signer traces every step to the console unless told not to: the addresses of silent payments stay out of it.
  const signedHex = sign(BRIDGE_SIGNER_NETWORK, rawTx, inputs, keys, { debug: false });
  if (!signedHex) throw new Error("The transaction could not be signed.");
  return { signedHex, derived };
}

/**
 * Spends exactly `coins` to `to`, an address or a payment code, with the
 * change to `change`. `amount` null sends everything, fee deducted, without
 * change. A sub-dust change goes to the fee rather than into an output the
 * node would refuse.
 */
async function buildFromCoins(
  rpc: Rpc,
  network: string,
  coins: CoinUtxo[],
  keys: Record<string, string>,
  to: string,
  amount: string | null,
  change: Destination,
): Promise<SilentPaymentDraft> {
  if (coins.length === 0) throw new Error("Select the coins to spend.");
  const recipient: Destination = looksLikeSilentPaymentCode(to) ? { code: to.trim() } : { address: to.trim() };
  if ("code" in recipient) checkSilentPaymentCode(recipient.code, network);
  // An output to a code is strict v3, like the coins that pay it.
  const sizingAddress = (d: Destination) => ("code" in d ? coins[0].address : d.address);
  const recipientAddress = sizingAddress(recipient);
  const changeAddress = sizingAddress(change);
  const rate = await feeRateSatsPerKvB(rpc);
  const feeOf = (withChange: boolean) =>
    feeFor(estimateVbytes(coins, withChange ? [recipientAddress, changeAddress] : [recipientAddress]), rate);
  const total = sumSats(coins);
  let amountSats: bigint;
  let feeSats: bigint;
  let changeSats = 0n;
  if (amount === null) {
    feeSats = feeOf(false);
    amountSats = total - feeSats;
  } else {
    amountSats = decimalToSatoshis(amount);
    feeSats = feeOf(true);
    changeSats = total - amountSats - feeSats;
    if (changeSats < 0n) throw new Error("The selected coins do not cover the amount and the network fee.");
    if (changeSats < dustThresholdSats(changeAddress)) {
      feeSats += changeSats;
      changeSats = 0n;
    }
  }
  if (amountSats < dustThresholdSats(recipientAddress)) throw new Error("The amount is too low to cover the network fee.");

  const outputs: PaymentOutput[] = [{ ...recipient, valueSats: amountSats }];
  if (changeSats > 0n) outputs.push({ ...change, valueSats: changeSats });
  const { signedHex, derived } = signPayment(coins, keys, outputs);
  return {
    signedHex,
    amountSats,
    feeSats,
    changeSats,
    paidAddress: "code" in recipient ? derived[0].address : recipient.address,
    inputs: coins.length,
  };
}

/** WIF of every coin, from the wallet that holds it. */
function walletKeys(wallet: Wallet, coins: CoinUtxo[]): Record<string, string> {
  const keys: Record<string, string> = {};
  for (const coin of coins) {
    const material = wallet.getPrivateKeyByAddress(coin.address);
    if (typeof material !== "string") throw new Error(`No ECDSA key for ${coin.address}`);
    keys[coin.address] = material;
  }
  return keys;
}

/**
 * Payment to `code` from an ECDSA wallet's own coins: exactly `selected`
 * (coin control) or, without it, the largest coins until they cover the
 * amount and the fee. `amount` null spends every coin with the fee deducted.
 */
export async function buildDirectCodePayment(
  wallet: Wallet,
  code: string,
  amount: string | null,
  selected?: CoinUtxo[],
): Promise<SilentPaymentDraft> {
  checkSilentPaymentCode(code, wallet.network);
  const base = wallet.baseCurrency;
  if (selected?.some((u) => u.assetName !== base)) throw new Error(`A silent payment carries ${base} only: select ${base} coins.`);
  const changeAddress = await wallet.getChangeAddress();
  if (selected) return buildFromCoins(wallet.rpc, wallet.network, selected, walletKeys(wallet, selected), code, amount, { address: changeAddress });

  const coins = largestFirst((await loadCoinUtxos(wallet)).filter((u) => u.assetName === base));
  if (coins.length === 0) throw new Error(`No spendable ${base} to send.`);
  if (amount === null) return buildFromCoins(wallet.rpc, wallet.network, coins, walletKeys(wallet, coins), code, null, { address: changeAddress });

  const rate = await feeRateSatsPerKvB(wallet.rpc);
  const amountSats = decimalToSatoshis(amount);
  // The payment is a strict v3 output like the change, so the change address sizes it.
  const needed = (inputs: CoinUtxo[]) => amountSats + feeFor(estimateVbytes(inputs, [changeAddress, changeAddress]), rate);
  const inputs: CoinUtxo[] = [];
  for (const coin of coins) {
    if (inputs.length > 0 && sumSats(inputs) >= needed(inputs)) break;
    inputs.push(coin);
  }
  if (sumSats(inputs) < needed(inputs)) {
    throw new Error(`You do not have ${amount} ${base} plus the network fee; you have ${satoshisToDecimal(sumSats(coins))}.`);
  }
  return buildFromCoins(wallet.rpc, wallet.network, inputs, walletKeys(wallet, inputs), code, amount, { address: changeAddress });
}

/**
 * Payment to `code` from Legacy or PQ coins, which no receiver scans: two
 * transactions. The first pays the amount plus the second's fee to the first
 * ECDSA change address of the same words and passphrase (`m/84'/1'/0'/1/0`);
 * the second spends that coin alone to the code. Both are signed before
 * anything is broadcast. If the second never makes it the coins are not lost:
 * the same words opened as an ECDSA wallet hold them. With `selected`, the
 * first spends exactly those coins (coin control).
 */
export async function buildBridgeCodePayment(
  wallet: Wallet,
  code: string,
  amount: string | null,
  selected?: CoinUtxo[],
): Promise<SilentPaymentDraft> {
  checkSilentPaymentCode(code, wallet.network);
  if (!wallet._mnemonic) throw new Error("Silent payments need a wallet with recovery words.");
  const bridgeWallet = await NeuraiWallet.createInstance({
    mnemonic: wallet._mnemonic,
    passphrase: wallet._passphrase || undefined,
    network: BRIDGE_NETWORK,
    offlineMode: true,
    minAmountOfAddresses: 1,
  });
  // Offline, jswallet answers its first change address without asking the node.
  const bridge = await bridgeWallet.getChangeAddress();
  const bridgeWif = bridgeWallet.getPrivateKeyByAddress(bridge);
  if (typeof bridgeWif !== "string") throw new Error(`No ECDSA key for ${bridge}`);
  const bridgeScript = bytesToHex(encodeDestinationScript(bridge));
  const rate = await feeRateSatsPerKvB(wallet.rpc);
  const placeholder: CoinUtxo = { txid: "00".repeat(32), outputIndex: 0, address: bridge, assetName: "XNA", script: bridgeScript, satoshis: 0, value: 0 };
  // The payment is a strict v3 output like the bridge, so the bridge address sizes it.
  const secondFeeSats = feeFor(estimateVbytes([placeholder], [bridge]), rate);

  const base = wallet.baseCurrency;
  const options = amount === null
    ? { toAddress: bridge, assetName: base, sendMax: true }
    : { toAddress: bridge, assetName: base, amount: satoshisToDecimal(decimalToSatoshis(amount) + secondFeeSats) };
  const first = selected
    ? await createCoinControlledTransaction(wallet, options, selected)
    : await wallet.createTransaction(options);
  const firstHex = first.debug.signedTransaction;
  if (!firstHex) throw new Error("The transfer to your ECDSA address could not be signed.");
  const firstTx = parseTransaction(firstHex);
  const vout = firstTx.outputs.findIndex((o) => o.scriptPubKeyHex === bridgeScript);
  if (vout < 0) throw new Error("The transfer does not pay your ECDSA address.");
  const bridgeSats = firstTx.outputs[vout].valueSats;
  const bridgeCoin: CoinUtxo = {
    txid: computeTxid(firstHex),
    outputIndex: vout,
    satoshis: bridgeSats,
    address: bridge,
    assetName: "XNA",
    script: bridgeScript,
    value: satoshisToDecimal(bridgeSats),
  };
  const amountSats = bridgeSats - secondFeeSats;
  if (amountSats < dustThresholdSats(bridge)) throw new Error("The amount is too low to cover the network fees.");
  const second = signPayment([bridgeCoin], { [bridge]: bridgeWif }, [{ code: code.trim(), valueSats: amountSats }]);
  const firstFeeSats = decimalToSatoshis(first.debug.fee);
  return {
    signedHex: firstHex,
    chainedHex: second.signedHex,
    bridge,
    amountSats,
    feeSats: firstFeeSats + secondFeeSats,
    firstFeeSats,
    changeSats: decimalToSatoshis(first.debug.xnaChangeAmount ?? 0),
    paidAddress: second.derived[0].address,
    inputs: firstTx.inputs.length,
  };
}

/** Payment to `code` from any wallet that can pay one: directly from ECDSA coins, through the bridge otherwise. */
export function buildCodePayment(wallet: Wallet, code: string, amount: string | null, selected?: CoinUtxo[]): Promise<SilentPaymentDraft> {
  return wallet.network === BRIDGE_NETWORK
    ? buildDirectCodePayment(wallet, code, amount, selected)
    : buildBridgeCodePayment(wallet, code, amount, selected);
}

/**
 * Spends exactly `coins`, received at the wallet's own code, to `to` (an
 * address or a payment code). They never mix with the wallet's other coins,
 * and the change goes back to the wallet's code as a new silent payment, so
 * nothing on chain ties them to the rest of the wallet.
 */
export async function buildSilentCoinsPayment(
  wallet: Wallet,
  keys: SilentPaymentKeys,
  payments: ReceivedSilentPayment[],
  coins: CoinUtxo[],
  to: string,
  amount: string | null,
): Promise<SilentPaymentDraft> {
  if (!canReceiveSilentPayments(wallet.network)) throw new Error("This wallet does not receive silent payments.");
  const wifs: Record<string, string> = {};
  for (const coin of coins) {
    const payment = paymentFor(payments, coin.address);
    if (!payment) throw new Error(`Not a silent payment of this wallet: ${coin.address}`);
    wifs[coin.address] = paymentPrivateKeyWIF(keys.spendPrivateKey, payment.tweak, "test");
  }
  return buildFromCoins(wallet.rpc, wallet.network, coins, wifs, to, amount, { code: keys.code });
}
