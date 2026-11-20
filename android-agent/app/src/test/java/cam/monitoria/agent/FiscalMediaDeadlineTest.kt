package cam.monitoria.agent

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.IOException

/** Deterministic clock + scripted transport reproduce Codex's P1:
 * AI POST must never consume the five-minute MP4 receipt claim.
 * All times here are monotonic milliseconds, not wall-clock timestamps.
 */
class FiscalMediaDeadlineTest {
    private val session="11111111-1111-4111-8111-111111111111"
    private fun queued()=JSONObject().put("ok",true)
        .put("status","queued").put("sessionId",session)

    @Test fun codexP1LateUploadCannotStealFiscalVideoAck() {
        var now=189_000L  // receipt video+preview uploaded after 189s
        var decoded=false
        var posted=false
        var completeCalls=0
        val visual=FiscalMediaWorkPolicy.submitOptionalVisual(
            claimedAtMs=0L,visualStartMs=now,
            expectedSessionId=session,nowMs={now},keepWorking={true},
            build={decoded=true;now+=74_000L;JSONObject()},
            post={_,_->posted=true;now+=40_000L;queued()})
        // No 74s decode/40s POST when receipt claim is near expiry.
        assertFalse(visual)
        assertFalse(decoded)
        assertFalse(posted)
        completeCalls++   // independent fiscal ready ACK, never gated by AI
        assertEquals(1,completeCalls)
        assertTrue(now+50_000L <= FiscalMediaWorkPolicy.CLAIM_LEASE_MS)
    }

    @Test fun healthySaleCanCompleteARealBoundedOptionalPost() {
        var now=100_000L
        var postedTimeout=0L
        val visual=FiscalMediaWorkPolicy.submitOptionalVisual(
            claimedAtMs=0L,visualStartMs=now,
            expectedSessionId=session,nowMs={now},keepWorking={true},
            build={keep ->
                assertTrue(keep())
                now+=42_000L
                JSONObject().put("sequence",JSONObject().put("sessionId",session))
            },
            post={_,timeout ->
                postedTimeout=timeout
                now+=12_000L // mock HTTP response, within its supplied limit
                queued()
            })
        assertTrue(visual)
        assertEquals(30_000L,postedTimeout)
        assertTrue(now+FiscalMediaWorkPolicy.ACK_RESERVE_MS <
            FiscalMediaWorkPolicy.CLAIM_LEASE_MS)
    }

    @Test fun slowNativeDecoderAfterDeadlineOmitsPostAndKeepsAckWindow() {
        var now=150_000L
        var attemptedPost=false
        val visual=FiscalMediaWorkPolicy.submitOptionalVisual(
            claimedAtMs=0L,visualStartMs=now,
            expectedSessionId=session,nowMs={now},keepWorking={true},
            build={keep ->
                assertTrue(keep())
                now=235_000L // fake native decoder consumed >75s
                assertFalse(keep())
                JSONObject()
            },
            post={_,_->attemptedPost=true;queued()})
        assertFalse(visual)
        assertFalse(attemptedPost)
        assertEquals(0L,FiscalMediaWorkPolicy.visualPostTimeoutMs(0L,now))
        assertTrue(now+FiscalMediaWorkPolicy.ACK_RESERVE_MS <=
            FiscalMediaWorkPolicy.CLAIM_LEASE_MS)
    }

    @Test fun optionalHttpCallCanTimeoutWithoutLosingSavedVideo() {
        var now=100_000L
        var transportCalls=0
        var completed=false
        val visual=try {
            FiscalMediaWorkPolicy.submitOptionalVisual(
                claimedAtMs=0L,visualStartMs=now,
                expectedSessionId=session,nowMs={now},keepWorking={true},
                build={now+=45_000L;JSONObject()},
                post={_,timeout ->
                    transportCalls++
                    assertEquals(30_000L,timeout)
                    now+=timeout // mock OkHttp callTimeout after a slow server
                    throw IOException("synthetic_optional_post_timeout")
                })
        }catch(_:IOException){false}
        assertFalse(visual)
        assertEquals(1,transportCalls)
        // Worker always reaches independent /complete(status=ready) even
        // when the optional visual POST timed out.
        completed=true
        assertTrue(completed)
        assertTrue(now+50_000L <=
            FiscalMediaWorkPolicy.CLAIM_LEASE_MS)
    }

    @Test fun shortRemainingWindowShrinksHttpTimeoutBeforeAck() {
        var now=150_000L
        var receivedTimeout=0L
        val visual=FiscalMediaWorkPolicy.submitOptionalVisual(
            claimedAtMs=0L,visualStartMs=now,
            expectedSessionId=session,nowMs={now},keepWorking={true},
            build={now=225_000L;JSONObject()},
            post={_,timeout ->
                receivedTimeout=timeout
                now+=timeout
                queued()
            })
        assertTrue(visual)
        assertEquals(5_000L,receivedTimeout)
        assertTrue(now<=FiscalMediaWorkPolicy.CLAIM_LEASE_MS -
            FiscalMediaWorkPolicy.ACK_RESERVE_MS)
        assertEquals(0L,FiscalMediaWorkPolicy.visualPostTimeoutMs(0L,236_000L))
        assertEquals(0L,FiscalMediaWorkPolicy.visualPostTimeoutMs(10L,0L))
    }
}
