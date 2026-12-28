// Offline browser fixture. Exercise the optimized worker, real WASM, SDK
// signing and local scan without contacting a node or broadcasting anything.
import React from "react";
import { createRoot } from "react-dom/client";
import NeuraiWallet from "@neuraiproject/neurai-jswallet";
import { computeTxid, createPaymentTransaction, parseTransaction } from "@neuraiproject/neurai-create-transaction";
import { PROFILE, TESTNET } from "@neuraiproject/neurai-privacy";
import { PrivacyPanel } from "../../src/PrivacyPool";
import "../../src/styles/tailwind.css";
import "../../src/styles/primitives.css";
import "../../src/App.css";

const hash = (n: number) => n.toString(16).padStart(64, "0");

async function start() {
  const wallet = await NeuraiWallet.createInstance({
    network: "xna-ecdsa-test", offlineMode: true, passphrase: "TREZOR",
    mnemonic: "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
  });
  // #fund exercises the additional self-payment and second approval.
  const fund = location.hash === "#fund";
  const valueSats = fund ? 500000000n : 110000000n;
  const address = wallet.getAddresses()[0];
  const { rawTx } = createPaymentTransaction({
    version: 2, inputs: [{ txid: hash(500), vout: 0 }], payments: [{ address, valueSats }],
  });
  const coin = { address, assetName: "XNA", height: 10, outputIndex: 0, script: parseTransaction(rawTx).outputs[0].scriptPubKeyHex,
    txid: computeTxid(rawTx), satoshis: Number(valueSats) };
  const chain: { hex: string; txid: string }[] = [];
  wallet.rpc = async (method, args = []) => {
    const height = 10 + chain.length;
    const actions = chain.length - Number(fund && chain.length > 0);
    const counters = { leaves: Math.min(actions, 2), spent: Math.max(0, actions - 1) };
    switch (method) {
      case "getblockchaininfo":
        return { chain: "test", seldon: { activation_height: 10, active_at_tip: true, active_for_next_block: true } };
      case "getseldonstate":
        return { protocol: "Seldon", version: 1, profile: PROFILE, active: true, height, blockhash: hash(height), ...counters };
      case "getblockhash": return args[0] === 0 ? TESTNET : hash(args[0]);
      case "getbestblockhash": return hash(height);
      case "getblock": {
        const h = parseInt(args[0], 16);
        return { hash: hash(h), height: h, previousblockhash: hash(h - 1), tx: h === 10 ? [] : chain.slice(h - 11, h - 10) };
      }
      case "getaddressutxos": return chain.length ? [] : [coin];
      case "getaddressmempool": return [];
      case "estimatesmartfee": return { feerate: 0.05 };
      case "gettxout": return { confirmations: 1, scriptPubKey: { hex: coin.script } };
      case "testmempoolaccept": return [{ txid: computeTxid(args[0][0]), allowed: true }];
      case "getrawtransaction": {
        if (args[0] === coin.txid) return rawTx;
        const index = chain.findIndex(tx => tx.txid === args[0]);
        if (index >= 0) return args[1] === false ? chain[index].hex :
          { ...chain[index], height: 11 + index, confirmations: chain.length - index, blockhash: hash(11 + index) };
        throw Object.assign(new Error("Missing transaction"), { code: -5 });
      }
      case "sendrawtransaction": {
        const txid = computeTxid(args[0]);
        chain.push({ txid, hex: args[0] });
        return txid;
      }
      default: throw new Error("Unexpected RPC " + method);
    }
  };
  createRoot(document.getElementById("app")!).render(<PrivacyPanel wallet={wallet} active />);
}
void start();
