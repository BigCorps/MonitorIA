import {pilotManifestSchema} from "../../src/pdv-legal/pilot-manifest";
try {
  let raw="";
  for await(const part of process.stdin){raw+=String(part);if(raw.length>2*1024*1024)throw new Error();}
  process.stdout.write(JSON.stringify(pilotManifestSchema.parse(JSON.parse(raw))));
}catch{process.stderr.write("pdv_manifest_invalid\n");process.exitCode=2;}
