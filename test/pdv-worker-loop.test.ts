import test from "node:test";
import assert from "node:assert/strict";
import {runVisualWorkerLoop,launchWorkerIteration,WorkerTerminationUncertain} from "../scripts/pdv/run-worker-loop";
test("loop is sequential and bounds backoff, OFF performs no invocation",async()=>{
 let calls=0,active=0,max=0;const delays:number[]=[];const controller=new AbortController();
 assert.deepEqual(await runVisualWorkerLoop({enabled:false,signal:controller.signal,once:async()=>{calls++;return "idle";}}),{status:"off",iterations:0});
 const result=await runVisualWorkerLoop({enabled:true,signal:controller.signal,maxIterations:8,once:async()=>{calls++;max=Math.max(max,++active);await Promise.resolve();active--;return "unavailable";},wait:async ms=>{delays.push(ms);}});
 assert.equal(result.iterations,8);assert.equal(calls,8);assert.equal(max,1);assert.deepEqual(delays,[2000,4000,8000,16000,32000,60000,60000]);
});
test("shutdown waits current iteration then stops, uncertain termination never retries",async()=>{
 const controller=new AbortController();let calls=0;
 assert.equal((await runVisualWorkerLoop({enabled:true,signal:controller.signal,once:async()=>{calls++;controller.abort();return "recorded";}})).iterations,1);assert.equal(calls,1);
 const other=new AbortController();calls=0;
 assert.equal((await runVisualWorkerLoop({enabled:true,signal:other.signal,once:async()=>{calls++;throw new WorkerTerminationUncertain();}})).status,"halted");assert.equal(calls,1);
});
test("launcher validates status, suppresses private stderr, waits child close and halts on timeout",async()=>{
 assert.equal(await launchWorkerIteration(process.execPath,["-e","process.stderr.write('private');process.stdout.write(JSON.stringify({status:'idle'}))"],1000),"idle");
 await assert.rejects(()=>launchWorkerIteration(process.execPath,["-e","process.stdout.write('private invalid output')"],1000),WorkerTerminationUncertain);
 await assert.rejects(()=>launchWorkerIteration(process.execPath,["-e","setInterval(()=>{},1000)"],40),WorkerTerminationUncertain);
 await assert.rejects(()=>launchWorkerIteration(process.execPath,["-e","process.kill(process.pid,'SIGKILL')"],1000),WorkerTerminationUncertain);
 await assert.rejects(()=>launchWorkerIteration(process.execPath,["-e","process.exit(1)"],1000),WorkerTerminationUncertain);
});

test("discovery termina antes da reserva do worker e falha interrompe o ciclo",async()=>{
 const {discoverThenProcess}=await import("../scripts/pdv/run-worker-loop");
 const order:string[]=[];const signal=new AbortController().signal;
 assert.equal(await discoverThenProcess(async()=>{order.push("discover");return "recorded";},async()=>{order.push("process");return "idle";},signal),"idle");
 assert.deepEqual(order,["discover","process"]);
 assert.equal(await discoverThenProcess(async()=>"unavailable",async()=>{throw new Error("must not run");},signal),"unavailable");
});
