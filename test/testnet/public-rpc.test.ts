// Opt in explicitly. Only public, read-only calls, no wallet secrets.
import { liveWallet } from '../liveWallet';
import { serviceUrl } from '../../src/connection/service';
import { TESTNET_GENESIS_HASH } from '@neuraiproject/neurai-rpc';
import { createDepinClient } from '../../src/depin/client';
import { deriveDepinChatIdentity } from '../../src/utils/depinChatIdentity';
import c7 from '../../src/privacy-pool/c7-testnet.json';

test('testnet WSS serves the pinned chain, C7, silent payments and authenticated DePIN', async () => {
  const chain = 'xna-ecdsa-test';
  const url = serviceUrl(chain);
  const {wallet, close} = await liveWallet(chain);
  const {rpc} = wallet;
  try {
    const genesis = await rpc('getblockhash', [0]);
    expect(genesis).toBe(TESTNET_GENESIS_HASH);
    expect(genesis).toBe(c7.config.deployment.genesis);
    const info = await rpc('getblockchaininfo', []) as { blocks: number; asset_marker: string };
    expect(info.blocks).toBeGreaterThan(10);
    expect(info.asset_marker).toBe('xna');
    const index = await rpc('getsilentpaymentindexinfo', []);
    expect(index).toMatchObject({ enabled: true, state: 'ready' });

    const anchor = c7.config.deployment.anchor;
    expect(await rpc('getblockhash', [anchor.height])).toBe(anchor.hash);
    const [txid, vout] = anchor.outpoint.split(':');
    const updates = await rpc('getprivacypoolupdates', [{ txid, vout: Number(vout) }, null, 1]);
    expect(updates).toHaveProperty('updates');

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
