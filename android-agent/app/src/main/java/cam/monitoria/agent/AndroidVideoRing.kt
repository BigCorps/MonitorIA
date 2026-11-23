package cam.monitoria.agent

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.os.Bundle
import android.os.SystemClock
import android.view.Surface
import java.io.Closeable
import java.io.File
import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs
import kotlin.math.max

/**
 * Hardware AVC -> short, finalized MP4 segments. All MediaCodec/Muxer methods
 * are called on the FrameSurface GL thread. Clip assembly and retention work
 * from other threads, using only finalized segments and explicit read leases.
 *
 * Never remove a segment still being encoded or protected by an assembler.
 * The private ring is not uploaded; the server issues signed uploads for
 * individual fiscal sales and ordinary event clips.
 */
internal data class VideoSegment(val file: File, val startMs: Long, val endMs: Long)

internal object VideoRingPolicy {
    const val RETENTION_MS = 35L * 60_000L
    const val MIN_DISK_RESERVE_BYTES = 512L * 1024L * 1024L
    private val name = Regex("""seg-(\d{13})-(\d{13})\.mp4""")

    fun parse(file: File): VideoSegment? {
        val match = name.matchEntire(file.name) ?: return null
        val start = match.groupValues[1].toLongOrNull() ?: return null
        val end = match.groupValues[2].toLongOrNull() ?: return null
        return if (start > 0 && start <= end && end - start < 120_000 && file.isFile) VideoSegment(file, start, end) else null
    }
    fun expired(segment: VideoSegment, now: Long) = segment.endMs < now - RETENTION_MS
}

/** This class must not be used for device-wide cleanup, only its private directory. */
internal class VideoSegmentStore(directory:File) {
    companion object {
        // A reconnect may open a new writer for the same directory while the
        // original writer's finalized segments are still being assembled.
        private val leases=mutableMapOf<File,Int>()
    }
    private val directory=directory.canonicalFile
    init { check(directory.isDirectory || directory.mkdirs()) { "video_ring_directory_unavailable" } }

    @Synchronized fun list(): List<VideoSegment> =
        directory.listFiles().orEmpty().mapNotNull(VideoRingPolicy::parse).sortedBy { it.startMs }

    fun protect(startMs:Long,endMs:Long):Snapshot = synchronized(leases) {
        require(startMs > 0 && endMs > startMs && endMs - startMs <= 310_000)
        val selection = list().filter { it.endMs >= startMs - 1000 && it.startMs <= endMs + 1000 }
        require(selection.isNotEmpty()) { "video_ring_no_segments" }
        // Never manufacture duration by concatenating disjoint pieces of footage.
        require(selection.first().startMs <= startMs + 1500) { "video_ring_start_missing" }
        require(selection.last().endMs >= endMs - 1500) { "video_ring_end_missing" }
        for (i in 1 until selection.size) {
            require(selection[i].startMs - selection[i - 1].endMs <= 1500) { "video_ring_gap" }
        }
        selection.forEach { leases[it.file] = (leases[it.file] ?: 0) + 1 }
        Snapshot(selection) {
            synchronized(leases) {
                selection.forEach {
                    val count = leases[it.file] ?: 1
                    if (count <= 1) leases.remove(it.file) else leases[it.file] = count - 1
                }
            }
        }
    }
    fun prune(nowMs:Long=System.currentTimeMillis()) = synchronized(leases) {
        // Retain the full 35-minute timeline; if storage runs low, pause capture
        // rather than silently deleting footage requested by the backend.
        list().filter { VideoRingPolicy.expired(it, nowMs) && !leases.containsKey(it.file) }
            .forEach { it.file.delete() }
        // An interrupted .writing file was never a usable MP4; it is removed
        // only on a fresh process startup by discardAbandonedPartialFiles().
    }
    @Synchronized fun discardAbandonedPartialFiles() {
        directory.listFiles().orEmpty().filter { it.name.matches(Regex("""seg-\d+\.writing""")) }
            .forEach { it.delete() }
    }
    class Snapshot(val segments: List<VideoSegment>, private val release: () -> Unit): Closeable {
        private val closed = AtomicBoolean(false)
        override fun close() { if (closed.compareAndSet(false, true)) release() }
    }
}

internal class HardwareMp4Ring(private val root: File, width: Int, height: Int, fps: Int) : Closeable {
    val store = VideoSegmentStore(root)
    private val codec: MediaCodec
    val inputSurface: Surface
    private val anchorUs = System.currentTimeMillis() * 1000L - SystemClock.elapsedRealtimeNanos() / 1000L
    private var format: MediaFormat? = null
    private var muxer: MediaMuxer? = null
    private var track = -1
    private var writing: File? = null
    private var startedUs = 0L
    private var lastUs = 0L
    private var lastPrune = 0L
    /** Real MP4 health: a decoder frame is not proof of a closed video segment. */
    @Volatile var lastFinalizedAtMs = 0L
        private set
    private var closed = false

    init {
        require(width >= 32 && height >= 32 && width % 2 == 0 && height % 2 == 0)
        require(fps in 1..120)
        val chosen = MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.firstOrNull { info ->
            info.isEncoder && info.isHardwareAccelerated && info.supportedTypes.any { it == MediaFormat.MIMETYPE_VIDEO_AVC } &&
                runCatching {
                    info.getCapabilitiesForType(MediaFormat.MIMETYPE_VIDEO_AVC)
                        .videoCapabilities.areSizeAndRateSupported(width, height, fps.toDouble())
                }.getOrDefault(false)
        } ?: error("h264_hardware_encoder_unavailable")
        val caps = chosen.getCapabilitiesForType(MediaFormat.MIMETYPE_VIDEO_AVC)
        val bitrate = (width.toLong() * height * fps / 10L)
            .coerceIn(caps.videoCapabilities.bitrateRange.lower.toLong(), caps.videoCapabilities.bitrateRange.upper.toLong()).toInt()
        val spec = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height).apply {
            setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
            setInteger(MediaFormat.KEY_FRAME_RATE, fps)
            setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 2)
            setInteger(MediaFormat.KEY_BIT_RATE, bitrate)
        }
        store.discardAbandonedPartialFiles()
        codec = MediaCodec.createByCodecName(chosen.name)
        try {
            codec.configure(spec, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            inputSurface = codec.createInputSurface()
            codec.start()
        } catch (t: Throwable) {
            codec.release()
            throw t
        }
    }

    /** Call on the GL thread before and after swapping the encoder input EGL surface. */
    fun drain(end: Boolean = false) {
        check(!closed)
        val info = MediaCodec.BufferInfo()
        var noOutput = 0
        while (noOutput < if (end) 1000 else 1) {
            val idx = codec.dequeueOutputBuffer(info, if (end) 10_000 else 0)
            when (idx) {
                MediaCodec.INFO_TRY_AGAIN_LATER -> { noOutput++; continue }
                MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                    check(format == null) { "video_encoder_format_changed" }
                    format = codec.outputFormat
                }
                else -> if (idx >= 0) {
                    val payload = codec.getOutputBuffer(idx)
                    val config = info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0
                    if (!config && payload != null && info.size > 0) {
                        val key = info.flags and MediaCodec.BUFFER_FLAG_KEY_FRAME != 0
                        if (muxer != null && key && info.presentationTimeUs - startedUs >= 3_000_000) finalizeSegment()
                        if (muxer == null && key) openSegment(info.presentationTimeUs)
                        if (muxer != null) {
                            payload.position(info.offset)
                            payload.limit(info.offset + info.size)
                            muxer!!.writeSampleData(track, payload, info)
                            lastUs = info.presentationTimeUs
                        }
                    }
                    val eos = info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0
                    codec.releaseOutputBuffer(idx, false)
                    if (eos) { finalizeSegment(); return }
                    noOutput = 0
                } else noOutput++
            }
        }
        val now = System.currentTimeMillis()
        if (now - lastPrune > 30_000) { store.prune(now); lastPrune = now }
    }

    /** Request a keyframe so a pending sale can use the newest finalized footage. */
    fun requestSegmentBoundary() {
        if (closed) return
        val request = Bundle().apply { putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0) }
        codec.setParameters(request)
        // Segment will close on the next keyframe, not while being written.
    }
    fun clockIsValid(): Boolean {
        val expected = (SystemClock.elapsedRealtimeNanos() / 1000L + anchorUs) / 1000L
        return abs(System.currentTimeMillis() - expected) <= 2000
    }
    private fun openSegment(ptsUs: Long) {
        val current = format ?: error("video_encoder_format_missing")
        startedUs = ptsUs
        lastUs = ptsUs
        val timestamp = (anchorUs + ptsUs) / 1000L
        require(abs(timestamp - System.currentTimeMillis()) <= 15_000) { "video_pts_clock_unverified" }
        writing = File(root, "seg-$timestamp.writing")
        val opened = MediaMuxer(writing!!.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        try { track = opened.addTrack(current); opened.start(); muxer = opened }
        catch (t: Throwable) { opened.release(); writing?.delete(); writing = null; throw t }
    }
    private fun finalizeSegment() {
        val active = muxer ?: return
        muxer = null
        try {
            try { active.stop() } finally { active.release() }
            val source = writing ?: error("video_segment_path_missing")
            val from = (anchorUs + startedUs) / 1000L
            val to = (anchorUs + lastUs) / 1000L + 1
            if (to > from) {
                val dest = File(root, "seg-$from-$to.mp4")
                check(source.renameTo(dest)) { "video_segment_rename_failed" }
                lastFinalizedAtMs = System.currentTimeMillis()
            } else source.delete()
        } finally { writing = null; track = -1 }
    }
    override fun close() {
        if (closed) return
        runCatching { codec.signalEndOfInputStream(); drain(true) }
        runCatching { finalizeSegment() }
        closed = true
        runCatching { codec.stop() }
        runCatching { codec.release() }
        runCatching { inputSurface.release() }
    }
}

/** Stream-copy finalized AVC/MP4 segments into one validated MP4. No JPEG timelapse. */
internal object AndroidMp4Assembler {
    data class Clip(val file: File, val actualDurationSeconds: Double)
    fun probe(file: File):Double {
        require(file.isFile && file.length() >= 512) { "video_clip_missing" }
        val retriever=android.media.MediaMetadataRetriever()
        return try {
            retriever.setDataSource(file.absolutePath)
            val milliseconds=retriever.extractMetadata(android.media.MediaMetadataRetriever.METADATA_KEY_DURATION)
                ?.toLongOrNull() ?: error("video_duration_missing")
            require(milliseconds>0 && milliseconds<=310_000) { "video_duration_invalid" }
            milliseconds / 1000.0
        } finally {retriever.release()}
    }
    fun assemble(store:VideoSegmentStore,startMs:Long,endMs:Long,output:File,
                 keepWorking:()->Boolean={true}):Clip {
        require(endMs > startMs && endMs - startMs <= 310_000)
        store.protect(startMs, endMs).use { snapshot ->
            if(!keepWorking())throw VideoWorkPaused()
            check(output.parentFile?.isDirectory == true || output.parentFile?.mkdirs() == true)
            val temp = File(output.parentFile, output.name + ".writing")
            temp.delete()
            val muxer = MediaMuxer(temp.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
            var track = -1
            var firstEpochUs = -1L
            var lastEpochUs = -1L
            var lastMuxerPts = -1L
            var started = false
            val buffer = ByteBuffer.allocateDirect(2 * 1024 * 1024)
            try {
                for (segment in snapshot.segments) {
                    if(!keepWorking())throw VideoWorkPaused()
                    val extractor = MediaExtractor()
                    try {
                        extractor.setDataSource(segment.file.absolutePath)
                        val videoTrack = (0 until extractor.trackCount).firstOrNull {
                            extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("video/") == true
                        } ?: error("video_segment_track_missing")
                        val segFormat = extractor.getTrackFormat(videoTrack)
                        extractor.selectTrack(videoTrack)
                        if (!started) {
                            track = muxer.addTrack(segFormat)
                            muxer.start()
                            started = true
                        }
                        val firstSample = extractor.sampleTime
                        if (firstSample < 0) continue
                        while (true) {
                            buffer.clear()
                            val size = extractor.readSampleData(buffer, 0)
                            if (size < 0) break
                            val absoluteUs = segment.startMs * 1000L + (extractor.sampleTime - firstSample)
                            if (absoluteUs > (endMs + 1500) * 1000L) break
                            // Include the keyframe immediately before the requested start;
                            // it is essential for decoding and is never fabricated.
                            if (firstEpochUs == -1L &&
                                extractor.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC == 0) {
                                extractor.advance(); continue
                            }
                            if (firstEpochUs < 0L) firstEpochUs = absoluteUs
                            val pts = max(lastMuxerPts + 1L, absoluteUs - firstEpochUs)
                            // MediaExtractor flags are NOT MediaCodec buffer flags.
                            // Preserve only full clear AVC samples and map the
                            // extractor sync marker to the actual codec keyframe marker.
                            val extractedFlags = extractor.sampleFlags
                            require(extractedFlags and MediaExtractor.SAMPLE_FLAG_ENCRYPTED == 0 &&
                                extractedFlags and MediaExtractor.SAMPLE_FLAG_PARTIAL_FRAME == 0) {
                                "video_segment_unsupported_sample_flags"
                            }
                            val info = MediaCodec.BufferInfo().apply {
                                if (extractedFlags and MediaExtractor.SAMPLE_FLAG_SYNC != 0)
                                    set(0, size, pts, MediaCodec.BUFFER_FLAG_KEY_FRAME)
                                else
                                    set(0, size, pts, 0)
                            }
                            muxer.writeSampleData(track, buffer, info)
                            lastMuxerPts = pts
                            lastEpochUs = absoluteUs
                            extractor.advance()
                        }
                    } finally { extractor.release() }
                }
                require(started && lastEpochUs > firstEpochUs) { "video_clip_no_frames" }
                val duration = (lastEpochUs - firstEpochUs) / 1_000_000.0
                val requested = (endMs - startMs) / 1000.0
                require(duration / requested >= 0.94 &&
                    duration + max(2.0, minOf(5.0, requested * 0.06)) >= requested
                ) { "video_clip_incomplete_coverage" }
                muxer.stop()
                muxer.release()
                if (output.exists()) check(output.delete())
                check(temp.renameTo(output)) { "video_clip_atomic_move_failed" }
                return Clip(output, duration)
            } catch (t: Throwable) {
                runCatching { if (started) muxer.stop() }
                runCatching { muxer.release() }
                temp.delete()
                throw t
            }
        }
    }
}
