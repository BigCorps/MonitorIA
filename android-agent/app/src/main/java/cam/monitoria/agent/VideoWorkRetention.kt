package cam.monitoria.agent

import java.io.File
import java.io.FileOutputStream
import java.util.UUID

/**
 * Privacy retention of unacknowledged, fully generated MP4 work files.
 * Called only on the single video worker before polling new jobs. ACKed
 * videos are removed immediately by their respective workers. Unacknowledged
 * work is retained for 24 hours; expiry is explicitly recorded as LOST,
 * never silently treated as delivered.
 */
internal object VideoWorkRetention {
    private const val MAX_AGE_MS=24L*60L*60_000L
    fun prune(root:File, now:Long=System.currentTimeMillis()):Int {
        if(!root.isDirectory)return 0
        val canonicalRoot=root.canonicalFile
        var removed=0
        for(job in root.listFiles().orEmpty()) {
            if(!job.isDirectory || runCatching {UUID.fromString(job.name)}.isFailure)continue
            if(job.canonicalFile.parentFile!=canonicalRoot)continue
            val children=job.listFiles()?:continue
            if(children.any { !it.isFile || it.isDirectory ||
                it.name !in setOf("clip.mp4","preview.jpg","clip.mp4.writing") ||
                it.canonicalFile.parentFile!=job.canonicalFile })continue
            val last=maxOf(job.lastModified(),children.maxOfOrNull {it.lastModified()}?:0L)
            if(last<=0 || now-last < MAX_AGE_MS)continue
            val log=File(root,"expired-video-jobs.log")
            // Write tombstone before deleting anything. An audit failure must
            // NOT silently purge the only remaining MP4 evidence.
            FileOutputStream(log,true).use {out->
                out.write(("$now "+job.name+" lost_after_24h_without_ack\n").toByteArray(Charsets.UTF_8))
                out.fd.sync()
            }
            var success=true
            for(child in children)if(!child.delete())success=false
            if(success && job.delete())removed++
        }
        return removed
    }
}
