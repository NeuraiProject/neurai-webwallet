// Run only against an isolated Docker container. The application always
// pins testnet. Here the SDK must sign and derive keys for the regtest genesis.
import { execFileSync } from 'node:child_process';
import { parseRpcJson, stringifyRpcJson } from '@neuraiproject/neurai-rpc';
import { deriveDepinChatIdentity } from '../../src/utils/depinChatIdentity';
import { buildRegistration, registrationState } from '../../src/depin/registration';
import { createDepinClient } from '../../src/depin/client';

let genesis: string;
jest.mock('@neuraiproject/neurai-depin-msg', () => {
  const sdk = jest.requireActual('@neuraiproject/neurai-depin-msg');
  return {
    ...sdk,
    getDepinPoolInfo: (options: object) => sdk.getDepinPoolInfo({ ...options, expectedNetworkHash: genesis }),
    createSoftwareIdentity: (options: object) => sdk.createSoftwareIdentity({ ...options, expectedNetworkHash: genesis }),
  };
});

const container = process.env.NEURAI_REGTEST_CONTAINER;
const dir = '/tmp/webwallet-pq-' + Date.now();
const port = 19444;
const token = '&PQCHAT';
function docker(args: string[], input?: string) {
  if (!container) throw new Error('Set NEURAI_REGTEST_CONTAINER to an isolated test container');
  return execFileSync('docker', ['exec', '-i', container, ...args], { input, encoding: 'utf8' }).trim();
}

// Pass the original RPC body through stdin. CLI errors lose the structured
// unsupported_protocol hint needed to discover a PQ pool.
const request = `
import http.client, sys
conn = http.client.HTTPConnection('127.0.0.1', ${port}, timeout=60)
conn.request('POST', '/', sys.stdin.buffer.read(), {'Authorization':'Basic dGVzdDp0ZXN0', 'Content-Type':'application/json'})
print(conn.getresponse().read().decode())
`;
async function rpc(method: string, params: unknown[] = []) {
  const raw = docker(['python3', '-c', request], stringifyRpcJson({ method, params, id: 1 }));
  const { result, error } = parseRpcJson(raw);
  if (error) throw Object.assign(new Error(method + ': ' + error.message), { cause: { error } });
  return result;
}

test('registers both account-100 keys, sends and reads sealed group and private messages', async () => {
  docker(['mkdir', dir]);
  docker(['/usr/local/bin/neuraid-regtest', '-regtest', '-datadir=' + dir, '-daemon', '-server=1',
    '-rpcport=' + port, '-rpcuser=test', '-rpcpassword=test', '-listen=0', '-keypool=10',
    '-assetindex', '-addressindex', '-pubkeyindex', '-txindex', '-bip44=1', '-fallbackfee=0.01',
    '-addresstype=pq', '-wallet=primary', '-depinwallet=primary', '-depinmsg=1',
    '-depinmsgtoken=' + token, '-depinratelimit=0', '-depinmode=pq']);
  try {
    docker(['/usr/local/bin/neurai-cli-regtest', '-regtest', '-datadir=' + dir, '-rpcport=' + port,
      '-rpcuser=test', '-rpcpassword=test', '-rpcwait', 'getblockcount']);
    expect((await rpc('getblockchaininfo')).chain).toBe('regtest');
    genesis = await rpc('getblockhash', [0]);
    const mine = (count = 1) => rpc('generate', [count]);
    await mine(432);
    const members = (['xna-legacy-test', 'xna-pq-strict-test'] as const).map(network => {
      const identity = deriveDepinChatIdentity({
        network, mnemonic: 'salad hammer want used web finger comic gold trigger accident oblige pluck',
      });
      const client = createDepinClient({ rpc, chain: network, url: 'http://localhost:' + port,
        wif: identity.wif, openReader: identity.openReader });
      return { identity, client };
    });
    await rpc('issue', [token, 100]);
    await mine();
    for (const { identity } of members) {
      await rpc('transfer', [token, 10, identity.address]);
      await mine();
      await rpc('sendtoaddress', [identity.address, 2]);
      await mine();
      const reader = await identity.openReader();
      expect(registrationState(await rpc('getpubkey', [identity.address]), reader)).toBe('missing');
      const tx = await buildRegistration(rpc, identity, reader);
      await rpc('sendrawtransaction', [tx.signed]);
      await mine();
      expect(registrationState(await rpc('getpubkey', [identity.address]), reader)).toBe('confirmed');
    }
    const [legacy, pq] = members;
    expect((await pq.client.pool()).pin.protocol).toBe(7);
    expect(await legacy.client.recipients(token)).toEqual(expect.arrayContaining(
      members.map(m => expect.objectContaining({ address: m.identity.address }))));
    const timestamp = Math.floor(Date.now() / 1000);
    await legacy.client.send({ token, message: 'Hello PQ', timestamp });
    expect((await pq.client.receiveAll({ token })).readable).toEqual(expect.arrayContaining([
      expect.objectContaining({ plaintext: 'Hello PQ', sender: legacy.identity.address }),
    ]));
    await pq.client.sendPrivate({ token, toAddress: legacy.identity.address, message: 'Private reply', timestamp });
    expect((await legacy.client.receiveAll({ token })).readable).toEqual(expect.arrayContaining([
      expect.objectContaining({ plaintext: 'Private reply', messageType: 'private', sender: pq.identity.address }),
    ]));
  } finally {
    await rpc('stop');
  }
}, 180000);
