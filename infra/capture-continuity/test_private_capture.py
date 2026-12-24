import copy
import unittest
from private_capture import PrivateCapturePolicy, MAX_MS

ORG="11111111-1111-4111-8111-111111111111"
AGENT="22222222-2222-4222-8222-222222222222"
CAM="33333333-3333-4333-8333-333333333333"
BIND="44444444-4444-4444-8444-444444444444"
SCOPE=dict(purpose="onii",organizationId=ORG,agentId=AGENT,cameraId=CAM,bindingId=BIND,revision="a"*64)
NOW=1798128000000

class TestPolicy(unittest.TestCase):
    def setUp(self):
        self.wall=NOW
        self.mono=1000
        self.p=PrivateCapturePolicy(SCOPE,lambda:self.wall,lambda:self.mono)

    def advance(self,n):
        self.wall+=n;self.mono+=n

    def grant(self,scope=SCOPE,**kw):
        obj=dict(schemaVersion=1,capability="private_capture_only",scope=scope,
                 issuedAtMs=NOW,expiresAtMs=NOW+MAX_MS,captureFromMs=NOW-86400000,captureUntilMs=NOW+MAX_MS)
        obj.update(kw);return obj

    def online(self,grant,scope):
        return self.p.successful_online_refresh(self.p.begin_online_refresh(),grant,scope)

    def failure(self,result):
        self.p.failed_online_refresh(self.p.begin_online_refresh(),result)

    def allow(self,scope=SCOPE):
        return self.p.allowed_private_copy(scope,self.wall-1000,self.wall)

    def test_only_live_grant_then_transient_failure(self):
        self.advance(5_000)
        self.failure(503);self.assertFalse(self.allow())
        self.assertTrue(self.online(self.grant(),SCOPE))
        self.assertFalse(self.allow())
        self.failure(503);self.assertTrue(self.allow())

    def test_no_extension_or_copy_at_deadline(self):
        self.assertTrue(self.online(self.grant(),SCOPE))
        self.failure(503)
        self.advance(MAX_MS-5001);self.assertTrue(self.allow())
        self.failure("timeout");self.advance(1);self.assertFalse(self.allow())

    def test_entitlement_shorter_than_two_hours(self):
        self.assertTrue(self.online(self.grant(expiresAtMs=NOW+20_000,captureUntilMs=NOW+20_000),SCOPE))
        self.failure(522);self.advance(14_000);self.assertTrue(self.allow())
        self.advance(1_000);self.assertFalse(self.allow())

    def test_deadline_cannot_exceed_entitlement_or_maximum(self):
        for g in (self.grant(expiresAtMs=NOW+MAX_MS+1),self.grant(captureUntilMs=NOW+1)):
            self.assertFalse(self.online(g,SCOPE))

    def test_deny_or_rate_limit_clears_optional_permit(self):
        for status in (401,403,404,409,429,400,200,None,"unknown"):
            self.setUp()
            self.assertTrue(self.online(self.grant(),SCOPE))
            self.advance(5_000);self.failure(503);self.assertTrue(self.allow())
            self.failure(status);self.failure(503)
            self.assertFalse(self.allow())

    def test_changed_scope_or_revision_stops_until_fresh_grant(self):
        self.assertTrue(self.online(self.grant(),SCOPE))
        self.advance(5_000);self.failure(503)
        self.assertFalse(self.allow(dict(SCOPE,revision="b"*64)))
        self.assertFalse(self.allow())

    def test_restart_without_fresh_online_grant_fails_closed(self):
        self.assertTrue(self.online(self.grant(),SCOPE))
        self.setUp();self.advance(5_000);self.failure(503);self.assertFalse(self.allow())

    def test_replayed_or_stale_grant_cannot_reopen(self):
        self.assertTrue(self.online(self.grant(),SCOPE))
        self.advance(5_000);self.failure(403)
        self.assertFalse(self.online(self.grant(),SCOPE))
        self.advance(70_000);self.assertFalse(self.online(self.grant(issuedAtMs=NOW+1),SCOPE))

    def test_clocks_and_coverage(self):
        self.assertTrue(self.online(self.grant(),SCOPE));self.failure(503)
        self.advance(5_000)
        self.assertFalse(self.p.allowed_private_copy(SCOPE,NOW-1,NOW+1))
        self.assertFalse(self.p.allowed_private_copy(SCOPE,NOW+1,self.wall+1))
        self.assertTrue(self.allow())
        self.wall-=15_000;self.assertFalse(self.allow())

    def test_stale_inflight_success_cannot_reopen_revoked_lease(self):
        stale=self.p.begin_online_refresh()
        current=self.p.begin_online_refresh()
        self.p.failed_online_refresh(current,403)
        self.assertFalse(self.p.successful_online_refresh(stale,self.grant(),SCOPE))
        fresh=self.p.begin_online_refresh()
        self.p.revoke()
        self.assertFalse(self.p.successful_online_refresh(fresh,self.grant(),SCOPE))
        self.failure(503);self.assertFalse(self.allow())

    def test_denial_from_older_request_cancels_inflight_newer_success(self):
        old=self.p.begin_online_refresh();new=self.p.begin_online_refresh()
        self.p.failed_online_refresh(old,403)
        self.assertFalse(self.p.successful_online_refresh(new,self.grant(),SCOPE))

    def test_request_latency_and_clock_skew_never_extend_deadline(self):
        req=self.p.begin_online_refresh()
        self.advance(20_000)
        self.assertTrue(self.p.successful_online_refresh(req,self.grant(),SCOPE))
        self.failure(503)
        self.advance(MAX_MS-25_001);self.assertTrue(self.allow())
        self.advance(1);self.assertFalse(self.allow())
        self.setUp();req=self.p.begin_online_refresh();self.advance(60_001)
        self.assertFalse(self.p.successful_online_refresh(req,self.grant(),SCOPE))

    def test_invalid_grant_and_cross_camera(self):
        for grant in (None,self.grant(scope=dict(SCOPE,cameraId=AGENT)),self.grant(schemaVersion=True),
                      self.grant(capability="upload"),dict(self.grant(),other="x")):
            self.assertFalse(self.online(grant,SCOPE))

if __name__=="__main__":unittest.main()
