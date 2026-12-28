import NeuraiWallet from "@neuraiproject/neurai-jswallet";
import { PROFILE, TESTNET } from "@neuraiproject/neurai-privacy";
import { isChainRead, openSeldon } from "@/privacy-pool/client";
import { createSeldonWorker, fetchSeldonWasm } from "@/privacy-pool/workerFactory";

jest.mock("@/privacy-pool/workerFactory", () => ({
  createSeldonWorker: jest.fn(), fetchSeldonWasm: jest.fn(),
}));

it("limits worker RPC to the public Seldon scanner, including profile and page size", () => {
  const block = "ab".repeat(32);
  for (const [method, args] of [
    ["getblockchaininfo", []], ["getbestblockhash", []], ["getblockhash", [0]],
    ["getseldonstate", [PROFILE]], ["getseldonupdates", [10, 4105]],
    ["getblock", [block, 2]], ["getrawtransaction", [block, false]],
  ] as [string, unknown[]][]) expect(isChainRead(method, args)).toBe(true);
  for (const [method, args] of [
    ["getprivacypoolupdates", []], ["sendrawtransaction", ["00"]], ["testmempoolaccept", [["00"]]],
    ["importprivateviewkey", ["secret"]], ["exportprivateauditkey", [0]], ["privatesend", []],
    ["getblockchaininfo", ["secret"]], ["getblockhash", [-1]], ["getrawtransaction", ["secret", false]],
    ["getseldonstate", [block]], ["getseldonupdates", [10, 4106]], ["getseldonupdates", [10, 9]],
  ] as [string, unknown[]][]) expect(isChainRead(method, args)).toBe(false);
});

it("uses jswallet's scoped seed, sends only public reads and stops in-flight work on lock", async () => {
  const wallet = await NeuraiWallet.createInstance({
    network: "xna-ecdsa-test", offlineMode: true, passphrase: " Exact ",
    mnemonic: "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
  });
  const rpc = jest.fn().mockResolvedValue(TESTNET);
  wallet.rpc = rpc;
  const worker = { postMessage: jest.fn(), terminate: jest.fn(), onmessage: async (_: {data: unknown}) => {} };
  const emit = (data: unknown) => worker.onmessage({ data });
  worker.postMessage.mockImplementation(({ id, method, args }, transfer) => {
    if (method === "open") {
      const [{ seed, genesis, wasm, accounts }] = args;
      expect(seed).toHaveLength(64);
      expect(genesis).toEqual(TESTNET);
      expect(accounts).toBe(3);
      expect(transfer).toEqual([seed.buffer, wasm]);
      structuredClone(args, { transfer });
      void emit({ id });
    }
  });
  jest.mocked(createSeldonWorker).mockReturnValue(worker as unknown as Worker);
  jest.mocked(fetchSeldonWasm).mockResolvedValue(new ArrayBuffer(16));
  const owner = new AbortController();
  const { call } = await openSeldon(wallet, 3, owner.signal);
  const scan = call("sync");
  await emit({ request: 1, method: "getblockhash", params: [0] });
  expect(worker.postMessage).toHaveBeenLastCalledWith({ request: 1, result: TESTNET });
  expect(rpc.mock.calls).toEqual([["getblockhash", [0]]]);
  owner.abort();
  await expect(scan).rejects.toThrow("closed");
  await emit({ request: 2, method: "getblockhash", params: [10] });
  expect(worker.terminate).toHaveBeenCalledTimes(1);
  expect(rpc).toHaveBeenCalledTimes(1);
});

it("reuses compact pages only on the current branch and retries a moving tip once", async () => {
  const { publicHistory } = await import("@/privacy-pool/publicHistory");
  const blockhash = "aa".repeat(32);
  const page = { startheight: 10, endheight: 20, blockhash };
  const rpc = jest.fn().mockResolvedValueOnce(page);
  const history = publicHistory(rpc, new AbortController().signal);
  await history.read("getseldonupdates", [10, 20]);
  const tip = { blockhash: "bb".repeat(32), height: 21, updates_max_blocks: 4096 };
  rpc.mockResolvedValueOnce(tip).mockResolvedValueOnce(blockhash);
  await history.read("getseldonstate", [PROFILE]);
  expect(await history.read("getseldonupdates", [10, 21])).toEqual(page);
  expect(rpc).toHaveBeenLastCalledWith("getblockhash", [20]);
  const newPage = { ...page, blockhash: "cc".repeat(32) };
  rpc.mockResolvedValueOnce(tip).mockResolvedValueOnce(newPage.blockhash).mockResolvedValueOnce(newPage);
  await history.read("getseldonstate", [PROFILE]);
  expect(await history.read("getseldonupdates", [10, 21])).toEqual(newPage);
  rpc.mockResolvedValueOnce("dd".repeat(32));
  const scan = jest.fn().mockImplementationOnce(async () => {
    await history.read("getbestblockhash", []);
    throw new Error("Tip changed");
  }).mockResolvedValueOnce(tip);
  await expect(history.replay(scan)).resolves.toEqual(tip);
  expect(scan).toHaveBeenCalledTimes(2);
  await expect(history.replay(async () => { throw new Error("Bad counters"); })).rejects.toThrow("Bad counters");
  rpc.mockResolvedValueOnce(page);
  expect(await history.read("getseldonupdates", [10, 21])).toEqual(page);
});
