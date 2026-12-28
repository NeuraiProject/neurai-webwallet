import { TESTNET_GENESIS_HASH, MAINNET_GENESIS_HASH } from '@neuraiproject/neurai-rpc';
import { computeTxid, createUnsignedTransaction, encodeDestinationScript, parseTransaction } from '@neuraiproject/neurai-create-transaction';
import { WalletSocket } from '@/connection/wss';
import { deriveWallet, startSession } from '@/connection/session';
import { guardWalletRpc } from '@/utils/walletRpc';

const options = {
  network: 'xna-legacy-test' as const, minAmountOfAddresses: 1, passphrase: '',
  mnemonic: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
};
const hello = {
  network: 'testnet', protocol: 'wss/2', genesis_hash: TESTNET_GENESIS_HASH,
  exact_amounts: true, amounts: 'string-sats', syncing: false, asset_mempool: false,
  wallet_rpc: {amounts: 'rpc-native-units', numeric_encoding: 'safe-number-or-string',
    methods: ['getblockhash','getblockcount','getblockchaininfo','getaddressbalance','getaddressdeltas',
      'getaddressutxos','getaddressmempool','getrawtransaction','validateaddress']},
};
const raw = createUnsignedTransaction({version: 2, inputs: [{txid: 'aa'.repeat(32), vout: 0}],
  outputs: [{valueSats: 500n, scriptPubKeyHex: '51'}]});
const txid = computeTxid(raw);

type Frame = {id: number; method: string; params: any};
let sockets: MockSocket[];
let handshake: object;
let genesis: string;
let dropBroadcast: boolean;

class MockSocket {
  static OPEN = 1;
  static CLOSING = 2;
  closes = 0;
  protocol = 'wss';
  readyState = 1;
  frames: Frame[] = [];
  onmessage!: (event: {data: string}) => void;
  onopen!: () => void;
  onclose!: () => void;
  constructor(readonly url: string, readonly protocols: string[]) {
    sockets.push(this);
    Promise.resolve().then(() => this.onopen());
  }
  emit(data: unknown) { this.onmessage({data: JSON.stringify(data)}); }
  close() { this.closes++; this.readyState = 3; this.onclose(); }
  send(payload: string) {
    const frame = JSON.parse(payload);
    this.frames.push(frame);
    const {id, method, params} = frame;
    if (method === 'hello') this.emit({id, result: handshake});
    if (method === 'ping') this.emit({id, result: 'pong'});
    if (method === 'rpc.call' && params.method === 'getblockhash') this.emit({id, result: genesis});
    if (method === 'rpc.call' && params.method === 'getaddressbalance') this.emit({id, result: {}});
    if (method === 'address.subscribe.bulk') {
      this.emit({id, result: {results: params.addresses.map((address: string) => ({address}))}});
    }
    if (method === 'tx.broadcast') {
      if (dropBroadcast) this.close();
      else this.emit({id, result: {txid}});
    }
  }
}

const native = globalThis.WebSocket;
const handlers = {changed: jest.fn(), disconnected: jest.fn()};
let client: WalletSocket;
beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  Object.assign(globalThis, {WebSocket: MockSocket, sessionStorage: {getItem: () => 'client-test'}});
  sockets = [];
  handshake = hello;
  genesis = TESTNET_GENESIS_HASH;
  dropBroadcast = false;
  client = new WalletSocket(options.network, handlers);
});
afterEach(() => {
  client.close();
  Object.assign(globalThis, {WebSocket: native});
  Reflect.deleteProperty(globalThis, 'sessionStorage');
  jest.useRealTimers();
});

test.each([{protocol:'wss/1'}, {network:'mainnet'}, {genesis_hash:MAINNET_GENESIS_HASH},
  {exact_amounts:false}, {wallet_rpc:undefined}, {syncing:true}])('rejects unsafe handshake %o before sending addresses', async change => {
  handshake = {...hello, ...change};
  await expect(client.connect('client-test')).rejects.toThrow();
  expect(sockets[0].frames.map(f => f.method)).toEqual(['hello']);
  expect(sockets[0].readyState).toBe(3);
});

test('refuses a mismatch between hello and the actual genesis', async () => {
  genesis = MAINNET_GENESIS_HASH;
  await expect(client.connect('client-test')).rejects.toThrow();
  await expect(client.subscribe(['address'])).rejects.toThrow();
  expect(sockets[0].frames).toHaveLength(2);
});

test('replies can arrive out of order among events, amounts remain exact and updates are batched', async () => {
  await client.connect('client-test');
  const ws = sockets[0];
  expect(ws.protocols).toEqual(['wss','auth.client-test']);
  expect(ws.url).toBe('wss://wallet-testnet-wss.neurai.org/push');
  const addresses = Array.from({length: 41}, (_, i) => String(i));
  expect(await client.subscribe([...addresses, '0'])).toBe(true);
  expect(ws.frames.filter(f => f.method === 'address.subscribe.bulk')).toHaveLength(2);
  const a = client.rpc('getblockcount', []);
  const b = client.rpc('getaddressutxos', []);
  const [first, second] = ws.frames.slice(-2);
  ws.onmessage({data:'{"id":'+second.id+',"result":[{"satoshis":9007199254740993}]}'});
  ws.emit({method:'address.changed', params:{address:'unknown'}});
  jest.advanceTimersByTime(300);
  expect(handlers.changed).not.toHaveBeenCalled();
  ws.emit({method:'address.changed', params:{address:'1'}});
  ws.emit({method:'chain.reorg'});
  ws.emit({method:'chain.tip'});
  ws.emit({id:first.id, result: 99});
  await expect(a).resolves.toBe(99);
  await expect(b).resolves.toEqual([{satoshis:'9007199254740993'}]);
  jest.advanceTimersByTime(300);
  expect(handlers.changed).toHaveBeenCalledTimes(1);
  expect(client.needsMempoolRefresh).toBe(true);
});

test.each([true, false])('uses compact Seldon reads only when advertised by the relay (%s)', async supported => {
  const methods = [...hello.wallet_rpc.methods, 'getseldonstate', 'getblock'];
  if (supported) methods.push('getseldonupdates');
  handshake = {...hello, wallet_rpc: {...hello.wallet_rpc, methods}};
  await client.connect('client-test');
  const reply = client.rpc('getseldonstate', ['profile']);
  const {id} = sockets[0].frames.at(-1)!;
  const result = {height: 99, updates_max_blocks: 4096};
  sockets[0].emit({id, result});
  await expect(reply).resolves.toEqual(supported ? result : {height: 99});
});

test('maps DePIN calls and preserves signed discovery error data and node codes', async () => {
  await client.connect('client-test');
  const reply = client.rpc('depingetmsginfo', [{version: 6}]);
  const frame = sockets[0].frames.at(-1)!;
  expect(frame).toMatchObject({method:'depin.msg_info',params:{args:[{version:6}]}});
  const data = {depin_error:'unsupported_protocol'};
  sockets[0].emit({id:frame.id,error:{code:1005,node_code:-8,message:'unsupported',data}});
  await expect(reply).rejects.toMatchObject({code:-8,data});
  await expect(client.rpc('unknown', [])).rejects.toThrow('unavailable');
  expect(sockets[0].frames.at(-1)).toBe(frame);
});

test('broadcasts only the exact reviewed bytes and confirms the locally computed txid', async () => {
  await client.connect('client-test');
  const rpc = guardWalletRpc(client.rpc, options.network, () => true);
  await expect(rpc('sendrawtransaction', [raw, true])).rejects.toThrow('one signed');
  await expect(rpc('sendrawtransaction', [raw])).resolves.toBe(txid);
  expect(sockets[0].frames.filter(f => f.method === 'tx.broadcast')).toEqual([
    expect.objectContaining({params:{rawtx:raw}}),
  ]);
});

test('session rediscovers and resubscribes after disconnect without replaying a broadcast', async () => {
  const controller = new AbortController();
  const ready = jest.fn(), failed = jest.fn();
  startSession(options, null, controller.signal, {ready, failed, changed:jest.fn()});
  try {
    await jest.advanceTimersByTimeAsync(1);
    expect(ready).toHaveBeenCalledTimes(1);
    dropBroadcast = true;
    const {wallet} = ready.mock.calls[0][0];
    await expect(wallet.rpc('sendrawtransaction', [raw])).rejects.toThrow('pending');
    expect(failed).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1100);
    expect(ready).toHaveBeenCalledTimes(2);
    expect(sockets[1].frames[0].method).toBe('hello');
    expect(sockets[1].frames.some(f => f.method === 'address.subscribe.bulk')).toBe(true);
    expect(sockets[1].frames.some(f => f.method === 'tx.broadcast')).toBe(false);
    await expect(wallet.rpc('getblockcount', [])).rejects.toThrow('ended');
  } finally { controller.abort(); }
  await jest.advanceTimersByTimeAsync(60000);
  expect(sockets).toHaveLength(2);
  expect(sockets[1].readyState).toBe(3);
  expect(sockets.map(socket => socket.closes)).toEqual([1, 1]);
  expect(jest.getTimerCount()).toBe(0);
});

test('discovery scans the next 20 external and change positions for an active last batch', async () => {
  const rpc = jest.fn().mockResolvedValueOnce({XNA:{received: 1}}).mockResolvedValueOnce({});
  const wallet = await deriveWallet(options, rpc, () => true);
  expect(wallet.getAddresses()).toHaveLength(80);
  expect(rpc.mock.calls.map(([,params]) => params[0].addresses)).toEqual([
    wallet.getAddresses().slice(0,40), wallet.getAddresses().slice(40),
  ]);
});

test('a timeout rejects the pending call and ignores the late reply', async () => {
  await client.connect('client-test');
  const pending = client.rpc('getblockcount', []);
  const frame = sockets[0].frames.at(-1)!;
  jest.advanceTimersByTime(30000);
  await expect(pending).rejects.toThrow('timeout');
  sockets[0].emit({id:frame.id,result:5});
  expect(handlers.disconnected).not.toHaveBeenCalled();
});

test('a bulk subscription limit reports degraded push coverage, keeping the verified socket usable', async () => {
  await client.connect('client-test');
  const ws = sockets[0];
  const send = ws.send.bind(ws);
  ws.send = data => {
    const frame = JSON.parse(data);
    if (frame.method === 'address.subscribe.bulk') ws.emit({id:frame.id,error:{code:1006,message:'limit'}});
    else send(data);
  };
  await expect(client.subscribe(['address'])).resolves.toBe(false);
  await expect(client.rpc('getblockhash', [0])).resolves.toBe(TESTNET_GENESIS_HASH);
});

test('missing credentials never trigger an implicit HTTP fallback', async () => {
  Object.assign(globalThis, {sessionStorage: {getItem: () => 'invalid token'}});
  const controller = new AbortController();
  const ready = jest.fn(), failed = jest.fn();
  const fetch = jest.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected HTTP"));
  try {
    startSession(options, null, controller.signal, {ready, failed, changed:jest.fn()});
    await jest.advanceTimersByTimeAsync(60_000);
    expect(failed).toHaveBeenCalledTimes(1);
    expect(failed.mock.calls[0][0].message).toContain('access token');
    expect(sockets).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
  } finally { controller.abort(); fetch.mockRestore(); }
});

test.each(['xna','xna-legacy-test'] as const)('builds and signs a synthetic %s payment locally with the WSS wallet', async network => {
  if (network === 'xna') {
    handshake = {...hello, network:'mainnet',genesis_hash:MAINNET_GENESIS_HASH};
    genesis = MAINNET_GENESIS_HASH;
    client = new WalletSocket(network, handlers);
  }
  await client.connect('client-test');
  const wallet = await deriveWallet({...options,network},client.rpc,()=>true);
  const [address, , toAddress] = wallet.getAddresses();
  const script = Buffer.from(encodeDestinationScript(address)).toString('hex');
  const ws = sockets[0];
  const send = ws.send.bind(ws);
  ws.send = data => {
    const {id,method,params} = JSON.parse(data);
    if (method === 'rpc.call' && params.method === 'getaddressmempool') ws.emit({id,result:[]});
    else if (method === 'rpc.call' && params.method === 'getaddressutxos') {
      const result = params.params[0].assetName ? [] : [{
        address,script,txid:'aa'.repeat(32),outputIndex:0,height:1,assetName:'XNA',satoshis:'200000000',
      }];
      ws.emit({id,result});
    } else if (method === 'rpc.call' && params.method === 'getblockchaininfo') {
      ws.emit({id,result:{asset_marker:'xna'}});
    } else send(data);
  };
  const draft = await wallet.createTransaction({toAddress,amount:'1',assetName:'XNA'});
  const signed = draft.debug.signedTransaction!;
  expect(parseTransaction(signed).outputs).toContainEqual(expect.objectContaining({
    valueSats:100000000n,scriptPubKeyHex:Buffer.from(encodeDestinationScript(toAddress)).toString('hex'),
  }));
  expect(ws.frames.some(f => f.method === 'tx.broadcast')).toBe(false);
  expect(JSON.stringify(ws.frames)).not.toContain(signed);
});
