import { computeTxid, createUnsignedTransaction } from '@neuraiproject/neurai-create-transaction';
import { TESTNET_GENESIS_HASH, MAINNET_GENESIS_HASH } from '@neuraiproject/neurai-rpc';
import { guardWalletRpc } from '@/utils/walletRpc';

const raw = createUnsignedTransaction({
  version: 2, inputs: [{txid: 'aa'.repeat(32), vout: 0}],
  outputs: [{valueSats: 500n, scriptPubKeyHex: '51'}],
});
const txid = computeTxid(raw);

test.each([['xna-legacy-test', MAINNET_GENESIS_HASH], ['xna', TESTNET_GENESIS_HASH]])(
  'wrong genesis prevents a broadcast on %s', async (network, hash) => {
    const rpc = jest.fn().mockResolvedValue(hash);
    const guarded = guardWalletRpc(rpc, network, () => true);
    await expect(guarded('sendrawtransaction', [raw])).rejects.toThrow();
    expect(rpc.mock.calls).toEqual([['getblockhash', [0]]]);
  });

test('signing out during the chain check stops pending sends and subsequent calls', async () => {
  let active = true;
  const rpc = jest.fn().mockResolvedValue(TESTNET_GENESIS_HASH);
  const guarded = guardWalletRpc(rpc, 'xna-ecdsa-test', () => active);
  const result = guarded('sendrawtransaction', [raw]);
  active = false;
  await expect(result).rejects.toThrow('session');
  await expect(guarded('getblockcount', [])).rejects.toThrow('session');
  expect(rpc).toHaveBeenCalledTimes(1);
});

test('verifies the transaction ID returned by the node', async () => {
  const rpc = jest.fn().mockResolvedValueOnce(MAINNET_GENESIS_HASH).mockResolvedValueOnce('00'.repeat(32))
    .mockResolvedValueOnce(MAINNET_GENESIS_HASH).mockResolvedValueOnce(txid);
  const guarded = guardWalletRpc(rpc, 'xna', () => true);
  await expect(guarded('sendrawtransaction', [raw])).rejects.toThrow(txid);
  await expect(guarded('sendrawtransaction', [raw])).resolves.toBe(txid);
  expect(rpc).toHaveBeenLastCalledWith('sendrawtransaction', [raw]);
});

test('checks the chain before disclosing a signed transaction for a mempool check', async () => {
  const rpc = jest.fn().mockResolvedValue(MAINNET_GENESIS_HASH);
  const guarded = guardWalletRpc(rpc, 'xna-legacy-test', () => true);
  await expect(guarded('testmempoolaccept', [[raw]])).rejects.toThrow();
  expect(rpc.mock.calls).toEqual([['getblockhash', [0]]]);
});
