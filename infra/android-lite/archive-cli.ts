import {pathToFileURL} from "node:url";
import {runService} from "./archive-worker";
// Private Linux consumer API. No inbound HTTP server or signed URLs.
export {LiteArchive,archiveScope} from "./archive";
export {r2Archive} from "./archive-port";
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const [, , command,namespace,...extra]=process.argv;
  if(command!=="run" || extra.length || !namespace)process.exitCode=64;
  else runService(namespace).catch(()=>{console.error("LITE_ARCHIVE_STOPPED");process.exitCode=1;});
}
