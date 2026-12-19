import unittest
from datetime import datetime, timedelta, timezone
from copy import deepcopy
from control import Scope, Control

def fixture():
    scope = dict(connectorId="11111111-1111-4111-8111-111111111111",
                 organizationId="22222222-2222-4222-8222-222222222222",
                 siteId="33333333-3333-4333-8333-333333333333")
    now = datetime(2026, 12, 7, tzinfo=timezone.utc)
    config = dict(provider="syndata",host="192.168.1.100",port=3050,database="SYNDATA",
                  driver="legacy",charset="UTF8",pollSeconds=10,adapterRevision="pilot-1",
                  bindings=[dict(terminalId=str(i),cameraId="44444444-4444-4444-8444-444444444444",
                                 zoneId=f"{i}5555555-5555-4555-8555-555555555555") for i in (1,2)])
    envelope = dict(scope=scope,revision=1,config=config,paused=False,
                    leaseUntil=(now+timedelta(minutes=5)).isoformat())
    return Control(Scope.parse(scope)), envelope, now

class ControlTests(unittest.TestCase):
    def test_initial_state_and_activation(self):
        c, e, now = fixture()
        self.assertEqual(c.status(now,credentials_present=False,adapter_ready=False)["state"],"waiting_configuration")
        c.accept(e,now)
        self.assertFalse(c.can_sync(now,credentials_present=False,adapter_ready=True))
        self.assertFalse(c.can_sync(now,credentials_present=True,adapter_ready=False))
        self.assertTrue(c.can_sync(now,credentials_present=True,adapter_ready=True))
        self.assertFalse(c.can_sync(now+timedelta(minutes=5),credentials_present=True,adapter_ready=True))
        self.assertNotIn("database", c.status(now,credentials_present=True,adapter_ready=True))
    def test_pause_replay_and_scope(self):
        c,e,now=fixture()
        c.accept(e,now)
        paused={**e,"revision":2,"paused":True}
        c.accept(paused,now)
        self.assertFalse(c.can_sync(now,credentials_present=True,adapter_ready=True))
        with self.assertRaises(ValueError): c.accept(e,now)
        with self.assertRaises(ValueError): c.accept({**paused,"paused":False},now)
        other={**paused,"scope":{**e["scope"],"siteId":"66666666-6666-4666-8666-666666666666"}}
        with self.assertRaises(ValueError): c.accept(other,now)
    def test_reject_arbitrary_commands_and_secrets(self):
        c,e,now=fixture()
        for change in ({"password":"secret"},{"sql":"UPDATE A SET B=0"},{"host":"8.8.8.8"},
                       {"pollSeconds":1},{"database":"remote:alias"},
                       {"bindings":[e["config"]["bindings"][0]]*2}):
            bad=deepcopy(e)
            bad["config"].update(change)
            with self.assertRaises(ValueError): c.accept(bad,now)
        self.assertEqual(c.revision,0)
    def test_restart_requires_new_lease(self):
        c,e,now=fixture()
        c.accept(e,now)
        restored=Control(c.scope,c.revision,c.config,c.paused)
        self.assertFalse(restored.can_sync(now,credentials_present=True,adapter_ready=True))
        restored.accept(e,now)
        self.assertTrue(restored.can_sync(now,credentials_present=True,adapter_ready=True))

    def test_explicit_session_mapping_only_for_bound_terminals(self):
        c,e,now=fixture()
        e["config"]["bindings"]=e["config"]["bindings"][1:]
        e["config"]["sessionTerminalMap"]={"3":"2","4":"2"}
        c.accept(e,now)
        self.assertEqual(c.config["sessionTerminalMap"],{"3":"2","4":"2"})
        for invalid in ({}, {"3":"1"},{"03":"2"},{"2147483648":"2"},{"3":2},[]) :
            bad=deepcopy(e)
            bad["config"]["sessionTerminalMap"]=invalid
            with self.subTest(invalid=invalid),self.assertRaises(ValueError):
                Control(c.scope).accept(bad,now)

if __name__ == "__main__":
    unittest.main()
