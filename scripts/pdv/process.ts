import { processPilotSession } from "../../src/pdv-legal/pilot-pipeline";
let input="";
for await(const part of process.stdin){input+=String(part);if(input.length>2*1024*1024)throw new Error("pdv_manifest_limit");}
try {process.stdout.write(JSON.stringify(await processPilotSession(JSON.parse(input),process.argv[2]??"")));}
catch {process.stderr.write("pdv_session_failed\n");process.exitCode=1;}
