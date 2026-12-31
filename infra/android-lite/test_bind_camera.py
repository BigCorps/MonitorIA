import unittest
from unittest.mock import Mock

from bind_camera import attach
from gateway import LO_ALIAS
from test_gateway import sample


class Binding(unittest.TestCase):
    def setUp(self):
        self.spec = sample()["channels"]["5"]
        self.camera = {"id": self.spec["cameraId"], "running": False, "rtspConfigured": False}
        self.status = {"paired": True, "unauthorized": False}
        self.probe = Mock()

        def ipc(cmd, payload):
            if cmd == "status":
                return self.status
            if cmd == "camera.list":
                return {"cameras": [self.camera]}
            if cmd == "camera.set-rtsp":
                self.camera["rtspConfigured"] = True
                return {"cameraId": self.spec["cameraId"], "configured": True}
            self.fail("unexpected IPC command")
        self.call = Mock(side_effect=ipc)

    def test_explicit_channel_only(self):
        attach(self.call, self.spec, False, self.probe)
        self.assertEqual(self.call.call_count, 2)
        self.probe.assert_called_once_with(f"rtsp://{LO_ALIAS}:8555/stream0")
        attach(self.call, self.spec, True, self.probe)
        self.call.assert_any_call("camera.set-rtsp", {"cameraId": self.spec["cameraId"],
                                                       "rtspUrl": f"rtsp://{LO_ALIAS}:8555/stream0"})
        with self.assertRaises(ValueError):
            attach(self.call, self.spec, True, self.probe)

    def test_wrong_camera_configured_or_failed_image(self):
        for obj, key, value in [(self.camera, "rtspConfigured", True),
                                (self.camera, "running", True),
                                (self.camera, "id", "other"),
                                (self.status, "unauthorized", True)]:
            old = obj[key]
            obj[key] = value
            with self.assertRaises(ValueError):
                attach(self.call, self.spec, True, self.probe)
            obj[key] = old
        self.probe.side_effect = ValueError()
        with self.assertRaises(ValueError):
            attach(self.call, self.spec, True, self.probe)
        self.assertNotIn("camera.set-rtsp", [entry.args[0] for entry in self.call.call_args_list])
