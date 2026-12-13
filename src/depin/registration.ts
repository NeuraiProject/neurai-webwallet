import { buildNkemScript, type ReceiveCapability } from '@neuraiproject/neurai-depin-msg';
import { computeTxid, createUnsignedTransaction, encodeDestinationScript, parseTransaction } from '@neuraiproject/neurai-create-transaction';
import { estimateVirtualSize, sign } from '@neuraiproject/neurai-sign-transaction';
import { satoshisToDecimal, toRawInteger } from '../exactAmounts';
import type { UTXOResponse } from '../types/rpc';
import type { DepinChatIdentity } from '../utils/depinChatIdentity';
import type { WalletRpc } from './rpc';

type PublicKey = Pick<ReceiveCapability, 'kemKeyId' | 'kemPublicKey'>;

export function registrationState(response: unknown, key: PublicKey) {
  const keys = (response as { kem_keys?: unknown } | null)?.kem_keys;
  if (!Array.isArray(keys)) throw new Error('The node did not report the DePIN reception key index.');
  if (keys.length === 0) return 'missing';
  const [entry] = keys;
  return keys.length === 1 && entry?.suite === 'ML-KEM-768' &&
    entry.key_id === key.kemKeyId && entry.pubkey === key.kemPublicKey ? 'confirmed' : 'mismatch';
}

// One plain coin of the holder, change to exactly the same script, then
// the zero-value NKEM output. No automatic funding from the rest of the wallet.
export async function buildRegistration(rpc: WalletRpc, identity: DepinChatIdentity, key: PublicKey) {
  const { address, wif, pqSeed, publicKey } = identity;
  if (!address.startsWith('t') || (!wif && !pqSeed)) throw new Error('Testnet chat key required.');
  const script = Array.from(encodeDestinationScript(address), b => b.toString(16).padStart(2, '0')).join('');
  const data = buildNkemScript(key.kemPublicKey);
  const rows = await rpc('getaddressutxos', [{ addresses: [address] }]);
  if (!Array.isArray(rows)) throw new Error('Unable to read the DePIN address coins.');
  for (const row of rows as UTXOResponse[]) {
    const outputIndex = row.outputIndex ?? row.vout;
    if ((row.script ?? row.scriptPubKey) !== script || (row.assetName && row.assetName !== 'XNA') ||
        !row.txid || !/^[a-f0-9]{64}$/.test(row.txid) || outputIndex == null ||
        !Number.isSafeInteger(outputIndex) || outputIndex < 0 || !row.height || row.height < 1 ||
        row.satoshis == null) continue;
    const txid = row.txid;
    const satoshis = toRawInteger(row.satoshis);
    const utxo = { txid, outputIndex, address, script, satoshis, value: satoshisToDecimal(satoshis), assetName: 'XNA' };
    const unsigned = (change: bigint) => createUnsignedTransaction({
      version: 2, inputs: [{ txid, vout: outputIndex }],
      outputs: [{ valueSats: change, scriptPubKeyHex: script }, { valueSats: 0n, scriptPubKeyHex: data }],
    });
    // The wallet's fallback rate, 0.05 XNA/kVB. No node-provided fee.
    const fee = BigInt(estimateVirtualSize('xna-test', unsigned(0n), [utxo])) * 5000n;
    if (satoshis < fee + 3060n) continue;

    // A Legacy signature does not commit to the input amount. Verify it
    // against the actual transaction to prevent a false balance inflating the fee.
    const raw = await rpc('getrawtransaction', [txid, false]);
    if (typeof raw !== 'string' || computeTxid(raw) !== txid) throw new Error('Invalid funding transaction.');
    const prev = parseTransaction(raw).outputs[outputIndex];
    if (prev?.scriptPubKeyHex !== script || prev.valueSats !== satoshis) {
      throw new Error('The funding coin does not match the transaction.');
    }
    const signed = sign('xna-test', unsigned(satoshis - fee), [utxo],
      { [address]: wif ?? { seedKey: pqSeed, publicKey } }, { debug: false });
    if (!signed) throw new Error('Unable to sign the reception key registration.');
    return { signed, fee: satoshisToDecimal(fee) };
  }
  throw new Error('Send 1 testnet XNA to this DePIN address and wait for confirmation before registering.');
}
