import { computeTxid, createPaymentTransaction, parseTransaction } from '@neuraiproject/neurai-create-transaction';
import { parseNkemScript } from '@neuraiproject/neurai-depin-msg';
import { deriveDepinChatIdentity } from '@/utils/depinChatIdentity';
import { buildRegistration, registrationState } from '@/depin/registration';
import { decimalToSatoshis } from '@/exactAmounts';

const mnemonic = 'salad hammer want used web finger comic gold trigger accident oblige pluck';

it.each(['xna-ecdsa-test', 'xna-pq-strict-test'] as const)('registers only a confirmed plain chat coin of %s', async network => {
  const identity = deriveDepinChatIdentity({ mnemonic, network, passphrase: 'fixture' });
  const reader = await identity.openReader();
  expect(reader.address).toBe(identity.address);
  const { address } = identity;
  const { rawTx } = createPaymentTransaction({
    version: 2, inputs: [{ txid: 'aa'.repeat(32), vout: 2 }], payments: [{ address, valueSats: 100000000n }],
  });
  const txid = computeTxid(rawTx);
  const script = parseTransaction(rawTx).outputs[0].scriptPubKeyHex;
  const coin = { address, script, txid, outputIndex: 0, satoshis: 100000000, height: 22 };
  const rpc = jest.fn().mockResolvedValueOnce([
    { ...coin, assetName: '&TOKEN' }, { ...coin, height: 0 }, { ...coin, script: '51' }, coin,
  ]).mockResolvedValueOnce(rawTx);
  const { signed, fee } = await buildRegistration(rpc, identity, reader);
  expect(rpc.mock.calls).toEqual([
    ['getaddressutxos', [{ addresses: [address] }]], ['getrawtransaction', [txid, false]],
  ]);
  const tx = parseTransaction(signed);
  expect(tx.inputs).toHaveLength(1);
  expect(tx.outputs).toHaveLength(2);
  expect(tx.outputs[0]).toMatchObject({ valueSats: 100000000n - decimalToSatoshis(fee), scriptPubKeyHex: script });
  expect(tx.outputs[1].valueSats).toBe(0n);
  expect(parseNkemScript(tx.outputs[1].scriptPubKeyHex)?.keyId).toBe(reader.kemKeyId);
  const wrongAmount = jest.fn().mockResolvedValueOnce([{ ...coin, satoshis: 50000000 }]).mockResolvedValueOnce(rawTx);
  await expect(buildRegistration(wrongAmount, identity, reader)).rejects.toThrow(/funding coin/);
});

it('requires a matching registered reception key, even when the signing key is revealed', async () => {
  const identity = deriveDepinChatIdentity({ mnemonic, network: 'xna-pq-strict-test' });
  expect(identity.path).toBe("m_pq/100'/1'/100'/0'/0'");
  expect(identity.address).toBe('tpq1zh382jt8h3umy9hfj23x8p3cmdtk25thzxguvjdrng4h38fp9y89s8gyna5');
  const reader = await identity.openReader();
  const entry = { suite: 'ML-KEM-768', key_id: reader.kemKeyId, pubkey: reader.kemPublicKey };
  expect(() => registrationState({ revealed: true }, reader)).toThrow(/index/);
  expect(registrationState({ revealed: true, kem_keys: [] }, reader)).toBe('missing');
  expect(registrationState({ kem_keys: [entry] }, reader)).toBe('confirmed');
  expect(registrationState({ kem_keys: [{ ...entry, key_id: 'wrong' }] }, reader)).toBe('mismatch');
  expect(registrationState({ kem_keys: [{ ...entry, pubkey: 'wrong' }] }, reader)).toBe('mismatch');
});
