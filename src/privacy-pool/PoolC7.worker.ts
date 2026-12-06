/// <reference lib="webworker" />
import * as snarkjs from 'snarkjs';
import {startC7PoolWorker,type SnarkjsLike} from '@neuraiproject/neurai-privacy/worker';
import {C7_XNA_TESTNET_RUNTIME} from './c7Deployment';
// Pins are part of the application build, never obtained from an RPC reply.
if(!C7_XNA_TESTNET_RUNTIME)throw Error('C7 XNA TEST deployment is not installed');
// Threads that test the view tags of pool records while the wallet's notes are looked for in older pool history: as
// many as the device has cores beside this one, up to four, and none below two.
const MAX_VIEW_TAG_THREADS=4;
// Taken before the pool worker starts: with singleThread (snarkjs proves on this thread) it hides the Worker
// constructor and the core count from this scope while it runs.
const NativeWorker=typeof Worker==='function'?Worker:undefined;
const viewTagThreads=NativeWorker?Math.min(MAX_VIEW_TAG_THREADS,Math.max(0,(self.navigator.hardwareConcurrency??1)-1)):0;
function spawnViewTagWorker():Worker{
  // The view tag threads are the only workers started from here: the constructor is put back for that moment.
  const scope=self as unknown as {Worker?:typeof Worker},hidden=scope.Worker;scope.Worker=NativeWorker;
  try{return new Worker(new URL('./ViewTag.worker.ts',import.meta.url),{type:'module'});}
  finally{scope.Worker=hidden;}
}
startC7PoolWorker({...C7_XNA_TESTNET_RUNTIME.config,scope:self,snarkjs:snarkjs as unknown as SnarkjsLike,artifactBaseUrl:new URL(C7_XNA_TESTNET_RUNTIME.config.artifactBaseUrl??'/privacy-c7/',self.location.origin).href,buildTransactions:true,durableJournal:true,reservations:[],singleThread:true,
  ...(viewTagThreads>=2?{viewTagThreads,spawnViewTagWorker}:{})});
