"""Offline. Only synthetic credentials and packages inside a disposable source copy."""
import base64
import hashlib
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[1]


class SigningGate(unittest.TestCase):
    def test_separate_identities(self):
        # Do not read or forward secret bindings even if the calling runner has them.
        base = {"PATH": os.environ["PATH"], "ANDROID_HOME": os.environ["ANDROID_HOME"]}
        with tempfile.TemporaryDirectory(prefix="lite-synthetic-") as folder:
            tmp = Path(folder)
            app = tmp / "android-lite"
            shutil.copytree(ROOT / "app/src/main", app / "app/src/main")
            for name in ("build_lite.py", "build-pilot.sh", "build-candidate.sh"):
                shutil.copy2(ROOT / name, app / name)
            (tmp / "public").mkdir()
            shutil.copyfile(ROOT.parent / "public/apple-touch-icon.png", tmp / "public/apple-touch-icon.png")
            base["TMPDIR"] = folder
            store, password = tmp / "synthetic.p12", secrets.token_hex(24)
            alias = "disposable-private-test"

            def invoke(argv, env=base, ok=True):
                p = subprocess.run(argv, cwd=app, env=env, stdin=subprocess.DEVNULL,
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=210)
                if (p.returncode == 0) != ok:
                    self.fail("unexpected exit status in isolated signing test")
                if password.encode() in p.stdout or alias.encode() in p.stdout:
                    self.fail("private binding in output")
                return p.stdout

            candidate = ["bash", "build-candidate.sh"]
            apk = app / "out/MonitorIA-Lite-0.1.1-interno.apk"
            lab = app / "out/MonitorIA-Lite-0.1.1-piloto.apk"
            verify = [sys.executable, "-I", "build_lite.py", "verify-candidate"]
            self.assertIn(b"missing bindings", invoke(candidate, ok=False))
            self.assertFalse(apk.exists())
            local = {**base, "LOCAL_PW": password}
            invoke(["keytool", "-genkeypair", "-noprompt", "-alias", alias, "-keystore", store,
                    "-storetype", "PKCS12", "-storepass:env", "LOCAL_PW", "-keyalg", "RSA",
                    "-keysize", "3072", "-validity", "1", "-dname", "CN=Local test only"], local)
            der = invoke(["keytool", "-exportcert", "-keystore", store, "-alias", alias,
                          "-storepass:env", "LOCAL_PW"], local)
            cert = {"MONITORIA_ANDROID_CERT_SHA256": hashlib.sha256(der).hexdigest()}
            wrong = {"MONITORIA_ANDROID_CERT_SHA256": "0" * 64}
            bindings = {**base, **cert,
                        "MONITORIA_ANDROID_SIGNING_STORE_B64": base64.b64encode(store.read_bytes()).decode(),
                        "MONITORIA_ANDROID_STORE_PASSWORD": password,
                        "MONITORIA_ANDROID_KEY_PASSWORD": password,
                        "MONITORIA_ANDROID_KEY_ALIAS": alias}
            self.assertIn(b"certificate mismatch", invoke(candidate, {**bindings, **wrong}, ok=False))
            self.assertFalse(apk.exists())
            result = invoke(candidate, bindings)
            self.assertIn(b"cam.monitoria.lite 0.1.1 (2) v2+v3", result)
            self.assertEqual(invoke(verify + [apk], {**base, **cert}), result)
            self.assertIn(b"certificate mismatch", invoke(verify + [apk], {**base, **wrong}, ok=False))
            self.assertIn(b"candidate already exists", invoke(candidate, bindings, ok=False))
            with zipfile.ZipFile(apk, "a") as package:
                package.writestr("extra.txt", "changed")
            invoke(verify + [apk], {**base, **cert}, ok=False)
            self.assertIn(b"cam.monitoria.lite.pilot 0.1.1-pilot (2) v2+v3",
                          invoke(["bash", "build-pilot.sh"]))
            invoke(verify + [lab], {**base, **cert}, ok=False)
            self.assertEqual(set((app / "out").iterdir()), {apk, lab})
            self.assertFalse(list(tmp.glob("lite-sign-*")))


if __name__ == "__main__":
    unittest.main()
