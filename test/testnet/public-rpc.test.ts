// Opt in explicitly. Only public, read-only calls, no wallet secrets.
import { liveWallet } from '../liveWallet';
import { serviceUrl } from '../../src/connection/service';
import { TESTNET_GENESIS_HASH } from '@neuraiproject/neurai-rpc';
import { createDepinClient } from '../../src/depin/client';
import { deriveDepinChatIdentity } from '../../src/utils/depinChatIdentity';
import { PROFILE, TESTNET } from '@neuraiproject/neurai-privacy';

test('testnet WSS serves the pinned chain, Seldon, silent payments and authenticated DePIN', async () => {
  const chain = 'xna-ecdsa-test';
  const url = serviceUrl(chain);
  const {wallet, close} = await liveWallet(chain);
  const {rpc} = wallet;
  try {
    const genesis = await rpc('getblockhash', [0]);
    expect(genesis).toBe(TESTNET_GENESIS_HASH);
    expect(genesis).toBe(TESTNET);
    const info = await rpc('getblockchaininfo', []) as { blocks: number; asset_marker: string };
    expect(info.blocks).toBeGreaterThan(10);
    expect(info.asset_marker).toBe('xna');
    const index = await rpc('getsilentpaymentindexinfo', []);
    expect(index).toMatchObject({ enabled: true, state: 'ready' });

    expect(info).toMatchObject({ seldon: { activation_height: 10, active_for_next_block: true } });
    const state = await rpc('getseldonstate', [PROFILE]);
    expect(state).toMatchObject({ protocol: 'Seldon', version: 1, profile: PROFILE, active: true });
    const updates = await rpc('getseldonupdates', [10, 10]);
    expect(updates).toMatchObject({
      format: 'seldon-updates-v1', genesis, profile: PROFILE, startheight: 10, endheight: 10,
      previousblockhash: await rpc('getblockhash', [9]), blockhash: await rpc('getblockhash', [10]),
    });

    const identity = deriveDepinChatIdentity({
      network: chain, mnemonic: 'salad hammer want used web finger comic gold trigger accident oblige pluck',
    });
    const client = createDepinClient({ rpc, chain, url, wif: identity.wif, openReader: identity.openReader });
    const pool = await client.pool();
    expect(pool.context.network).toBe(genesis);
    expect([6, 7]).toContain(pool.info.protocol);
    expect(pool.info.token).toMatch(/^&/);
    expect(await client.poolStats()).toBeDefined();
    console.log('Testnet block', info.blocks, 'DePIN protocol', pool.info.protocol, 'pool', pool.info.token);
  } finally { close(); }
}, 90000);
