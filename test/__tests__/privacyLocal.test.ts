/** @jest-environment jsdom */
import {readPrivacyBirth,notePrivacyBirth,forgetPrivacyBirth,poolReadBefore,notePoolRead} from '../../src/privacy-pool/privacyLocal';
import {clearStoredWalletSecrets} from '../../src/utils';
// The application loads the library's c7WalletBirth when words are made; Jest runs it from here.
import {c7WalletBirth} from '@neuraiproject/neurai-privacy/client';

const hash='ab'.repeat(32);
const node=(tip:number)=>async(method:string)=>method==='getblockcount'?tip:hash;
const note=(network:string,rpc:(method:string,params:unknown[])=>Promise<any>)=>notePrivacyBirth(network,rpc,c7WalletBirth);
describe('what the browser keeps for the private wallet of stored words',()=>{
 beforeEach(()=>localStorage.clear());
 it('takes the birth block ten blocks below the tip of the node and keeps it per network',async()=>{
  const calls:unknown[][]=[];
  await expect(note('xna-test',async(method,params)=>{calls.push([method,...params]);return method==='getblockcount'?22495:hash;})).resolves.toBe(true);
  expect(calls).toEqual([['getblockcount'],['getblockhash',22485]]);
  expect(readPrivacyBirth('xna-test')).toEqual({height:22485,hash});expect(readPrivacyBirth('xna-pq-test')).toBeNull();
 });
 it('keeps no birth block when the node fails or answers nonsense',async()=>{
  jest.spyOn(console,'debug').mockImplementation(()=>{});
  await expect(note('xna-test',async()=>{throw Error('offline');})).resolves.toBe(false);
  await expect(note('xna-test',async m=>m==='getblockcount'?100:'not a hash')).resolves.toBe(false);
  expect(readPrivacyBirth('xna-test')).toBeNull();
  localStorage.setItem('privacy_wallet:xna-test','{"birth":{"height":-1,"hash":"zz"}}');expect(readPrivacyBirth('xna-test')).toBeNull();
  localStorage.setItem('privacy_wallet:xna-test','not json');expect(readPrivacyBirth('xna-test')).toBeNull();
  jest.restoreAllMocks();
 });
 it('gives up on a node that does not answer',async()=>{
  jest.spyOn(console,'debug').mockImplementation(()=>{});jest.useFakeTimers();
  try{const pending=note('xna-test',()=>new Promise(()=>{}));await jest.advanceTimersByTimeAsync(10_000);await expect(pending).resolves.toBe(false);}
  finally{jest.useRealTimers();jest.restoreAllMocks();}
  expect(readPrivacyBirth('xna-test')).toBeNull();
 });
 it('remembers the first complete reading of the pool, once',()=>{
  expect(poolReadBefore('xna-test')).toBe(false);
  notePoolRead('xna-test',500);notePoolRead('xna-test',600);
  expect(poolReadBefore('xna-test')).toBe(true);expect(JSON.parse(localStorage.getItem('privacy_wallet:xna-test')!)).toEqual({read:500});
 });
 it('forgets only the birth block to search from the start, and everything with the words',async()=>{
  await note('xna-test',node(50));notePoolRead('xna-test',60);
  forgetPrivacyBirth('xna-test');expect(readPrivacyBirth('xna-test')).toBeNull();expect(poolReadBefore('xna-test')).toBe(true);
  await note('xna-test',node(50));await note('xna-pq-test',node(50));
  clearStoredWalletSecrets('xna-test');
  expect(readPrivacyBirth('xna-test')).toBeNull();expect(poolReadBefore('xna-test')).toBe(false);expect(readPrivacyBirth('xna-pq-test')).toEqual({height:40,hash});
  clearStoredWalletSecrets();expect(readPrivacyBirth('xna-pq-test')).toBeNull();expect(localStorage.length).toBe(0);
 });
});
