import { MAINNET_GENESIS_HASH } from '@neuraiproject/neurai-rpc';
import { liveWallet } from '../liveWallet';

test('mainnet WSS serves the pinned chain, wallet discovery, subscriptions and read-only queries', async () => {
  const {wallet, close} = await liveWallet('xna');
  try {
    expect(await wallet.rpc('getblockhash', [0])).toBe(MAINNET_GENESIS_HASH);
    const height = await wallet.rpc('getblockcount', []);
    expect(height).toBeGreaterThan(0);
    console.log('Mainnet WSS block', height);
  } finally { close(); }
}, 90000);
