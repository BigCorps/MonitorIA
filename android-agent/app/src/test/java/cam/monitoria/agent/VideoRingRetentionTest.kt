package cam.monitoria.agent

import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.nio.file.Files

class VideoRingRetentionTest {
    @Test fun leaseProtectsActiveClipAndExpiresOnlyAfterRelease() {
        val root=Files.createTempDirectory("monitoria-ring-test").toFile()
        try {
            val now=1_700_000_000_000L
            val start=now-VideoRingPolicy.RETENTION_MS-10_000
            val end=now-VideoRingPolicy.RETENTION_MS-6_000
            val old=File(root,"seg-" + start + "-" + end + ".mp4")
            val fresh=File(root,"seg-" + (now-10_000) + "-" + (now-7_000) + ".mp4")
            val unrelated=File(root,"keep.txt")
            old.writeText("closed-avc-test")
            fresh.writeText("closed-avc-test")
            unrelated.writeText("unrelated")
            val store=VideoSegmentStore(root)
            val protected=store.protect(start,end)
            store.prune(now)
            assertTrue("Leased ring segment must remain until assembler releases it",old.exists())
            assertTrue(fresh.exists())
            protected.close()
            store.prune(now)
            assertFalse("Expired unleased MP4 must be removed",old.exists())
            assertTrue("Fresh ring footage must remain",fresh.exists())
            assertTrue("No app-wide cleanup is allowed",unrelated.exists())
        } finally { root.deleteRecursively() }
    }

    @Test fun malformedAndInProgressSegmentsAreNotPublishedAsUsableVideo() {
        val root=Files.createTempDirectory("monitoria-ring-test").toFile()
        try {
            val store=VideoSegmentStore(root)
            val orphan=File(root,"seg-1700000000000.writing")
            orphan.writeText("incomplete")
            val invalid=File(root,"seg-1700000000000-1700001000000.mp4")
            invalid.writeText("invalid")
            assertNull(VideoRingPolicy.parse(orphan))
            assertNull(VideoRingPolicy.parse(invalid))
            store.discardAbandonedPartialFiles()
            assertFalse(orphan.exists())
            assertTrue("Unrecognized files cannot be removed by the MP4 janitor",invalid.exists())
        } finally { root.deleteRecursively() }
    }
}
