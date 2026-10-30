import test from "node:test";
import assert from "node:assert/strict";
import {supervisePdvProcess} from "../scripts/pdv/supervised-process";
test("supervisor returns bounded output and waits for timeout termination",async()=>{
 assert.equal(await supervisePdvProcess(process.execPath,["-e","process.stdout.write('ok')"],"",1000),"ok");
 await assert.rejects(()=>supervisePdvProcess(process.execPath,["-e","setInterval(()=>{},100)"],"",50),/pdv_process_timeout/);
 await assert.rejects(()=>supervisePdvProcess(process.execPath,["-e","process.stdout.write('x'.repeat(300000))"],"",1000),/pdv_process_output_limit/);
});
test("supervisor suppresses private stderr and rejects unsupported limits",async()=>{
 await assert.rejects(()=>supervisePdvProcess(process.execPath,["-e","console.error('SECRET');process.exit(1)"],"",1000),error=>error instanceof Error&&error.message==="pdv_process_failed");
 await assert.rejects(()=>supervisePdvProcess(process.execPath,[],"",120001),/input_invalid/);
});
