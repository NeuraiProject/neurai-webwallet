import NeuraiWallet from '@neuraiproject/neurai-jswallet';
import { computeTxid, createUnsignedTransaction, encodeDestinationScript, encodeAssetTransferScript } from '@neuraiproject/neurai-create-transaction';
import { prepareSweep } from '@/sweepReview';

async function fixture(withAsset = false) {
  const wallet = await NeuraiWallet.createInstance({
    network: 'xna-legacy-test', offlineMode: true, assetMarker: 'xna',
    mnemonic: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
  });
  const { address, WIF } = wallet.getAddressObjects()[3];
  const script = Buffer.from(encodeDestinationScript(address)).toString('hex');
  const transfer = Buffer.from(encodeAssetTransferScript(address, 'EXAMPLE', 100000001n, undefined, undefined, {assetMarker: 'xna'})).toString('hex');
  const previous = createUnsignedTransaction({
    version: 2, inputs: [{txid: 'aa'.repeat(32), vout: 0}],
    outputs: [{valueSats: 500000000n, scriptPubKeyHex: script}, {valueSats: 0n, scriptPubKeyHex: transfer}],
  });
  const txid = computeTxid(previous);
  const coin = { address, script, txid, outputIndex: 0, assetName: 'XNA', satoshis: 500000000 };
  const asset = { address, script: transfer, txid, outputIndex: 1, assetName: 'EXAMPLE', satoshis: 100000001 };
  wallet.rpc = jest.fn(async (method, params) => {
    if (method === 'getaddressutxos') return params[0].assetName ? (withAsset ? [asset] : []) : [coin];
    if (method === 'estimatesmartfee') return {feerate: '0.05'};
    if (method === 'getrawtransaction') return previous;
    throw new Error('Unexpected request');
  });
  return { wallet, coin, wif: WIF!, signal: new AbortController().signal };
}

test.each([false, true])('reviews a locally signed sweep with asset=%s without transmitting signed bytes', async withAsset => {
  const {wallet, wif, signal} = await fixture(withAsset);
  const {raw, summary} = await prepareSweep(wallet, wif, signal);
  expect(summary).toContain(wallet.getAddresses()[0]);
  expect(summary).toContain('Network fee: 0.');
  if (withAsset) expect(summary).toContain('1.00000001 EXAMPLE');
  expect(JSON.stringify((wallet.rpc as jest.Mock).mock.calls)).not.toContain(raw);
  expect(summary).not.toContain(wif);
});

test('rejects a false input amount before the transfer can be approved', async () => {
  const {wallet, wif, signal, coin} = await fixture();
  coin.satoshis--;
  await expect(prepareSweep(wallet, wif, signal)).rejects.toThrow('funding output');
});
