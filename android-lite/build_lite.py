"""Private Android Lite signing gate. Does not publish, upload or read legacy projects."""
import base64
import hashlib
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
import zipfile

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "app/src/main"
NS = "{http://schemas.android.com/apk/res/android}"
STORE = "MONITORIA_ANDROID_SIGNING_STORE_B64"
ALIAS = "MONITORIA_ANDROID_KEY_ALIAS"
STORE_PASS = "MONITORIA_ANDROID_STORE_PASSWORD"
KEY_PASS = "MONITORIA_ANDROID_KEY_PASSWORD"
CERT = "MONITORIA_ANDROID_CERT_SHA256"
PACKAGE = "cam.monitoria.lite"
VERSION = "0.1.1"
CODE = "2"


class Gate(Exception):
    """Only static stage names are safe for release logs."""


def require(condition, stage):
    if not condition:
        raise Gate(stage)


def run(stage, *args, auth=None):
    # No inherited bindings, JAVA_TOOL_OPTIONS or diagnostics in child processes.
    env = {"PATH": os.environ["PATH"], "LC_ALL": "C.UTF-8"}
    if auth:
        env.update(auth)
    result = subprocess.run([str(v) for v in args], env=env, stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=180)
    require(result.returncode == 0, stage)
    return result.stdout


def expected_cert():
    value = os.environ.get(CERT, "").strip().replace(":", "").lower()
    require(re.fullmatch("[0-9a-f]{64}", value), "certificate binding")
    return value


def compile_app(work, tools, lib, lab):
    manifest = ET.parse(SOURCE / "AndroidManifest.xml")
    root = manifest.getroot()
    require(root.get("package") == PACKAGE and root.get(NS + "versionName") == VERSION
            and root.get(NS + "versionCode") == CODE, "manifest")
    if lab:
        root.set("package", PACKAGE + ".pilot")
        root.set(NS + "versionName", VERSION + "-pilot")
        root.find("application").set(NS + "label", "MonitorIA • Laboratório")
    ET.register_namespace("android", NS[1:-1])
    manifest.write(work / "AndroidManifest.xml", encoding="utf-8")
    classes, dex = work / "classes", work / "dex"
    classes.mkdir()
    dex.mkdir()
    run("javac", "java", "-m", "jdk.compiler/com.sun.tools.javac.Main", "-encoding", "UTF-8",
        "-source", "8", "-target", "8", "-Xlint:-options", "-bootclasspath",
        os.pathsep.join([str(lib), str(tools / "core-lambda-stubs.jar")]), "-d", classes,
        *sorted((SOURCE / "java/cam/monitoria/lite").glob("*.java")))
    run("d8", tools / "d8", "--min-api", "25", "--lib", lib, "--output", dex,
        *sorted(classes.rglob("*.class")))
    require(list(dex.glob("*.dex")) == [dex / "classes.dex"], "single dex")
    (work / "res/drawable").mkdir(parents=True)
    shutil.copyfile(ROOT.parent / "public/apple-touch-icon.png", work / "res/drawable/launcher.png")
    run("resources", tools / "aapt2", "compile", "--dir", work / "res", "-o", work / "res.zip")
    raw = work / "unsigned.apk"
    run("manifest", tools / "aapt2", "link", "-I", lib, "--manifest", work / "AndroidManifest.xml",
        "-o", raw, work / "res.zip")
    with zipfile.ZipFile(raw, "a", compression=zipfile.ZIP_DEFLATED) as apk:
        apk.write(dex / "classes.dex", "classes.dex")
    run("align", tools / "zipalign", "-f", "4", raw, work / "aligned.apk")


def identity(work, lab):
    store = work / "identity"
    if lab:
        password = secrets.token_hex(24)
        alias = "laboratory"
        auth = {STORE_PASS: password, KEY_PASS: password}
        run("lab identity", "keytool", "-genkeypair", "-noprompt", "-alias", alias, "-keystore",
            store, "-storetype", "PKCS12", "-storepass:env", STORE_PASS, "-keyalg", "RSA", "-keysize",
            "3072", "-validity", "90", "-dname", "CN=MonitorIA Isolated QA", auth={STORE_PASS: password})
    else:
        require(all(os.environ.get(k) for k in (STORE, ALIAS, STORE_PASS, KEY_PASS)), "missing bindings")
        expected = expected_cert()
        alias = os.environ[ALIAS]
        auth = {k: os.environ[k] for k in (STORE_PASS, KEY_PASS)}
        data = base64.b64decode("".join(os.environ[STORE].split()), validate=True)
        require(0 < len(data) <= 1024 * 1024, "keystore")
        store.write_bytes(data)
    der = run("certificate", "keytool", "-exportcert", "-keystore", store, "-alias", alias,
              "-storepass:env", STORE_PASS, auth={STORE_PASS: auth[STORE_PASS]})
    digest = hashlib.sha256(der).hexdigest()
    if not lab:
        require(digest == expected, "certificate mismatch")
    return store, alias, auth, digest


def verify(tools, apk, lab, digest):
    # Cryptographically verify each version range independently with the pinned SDK.
    for scheme, bounds in (("v3", []), ("v2", ["--min-sdk-version", "24", "--max-sdk-version", "27"])):
        result = run(scheme, tools / "apksigner", "verify", "--verbose", "--print-certs",
                     *bounds, apk).decode("utf-8")
        required = r"v3(?:\.1)?" if scheme == "v3" else "v2"
        require(re.search(r"^Verified using " + required + r" scheme .*: true$", result, re.M), scheme)
        require(re.search(r"^Number of signers: 1$", result, re.M), "single signer")
        actual = re.findall(r"^Signer #\d+ certificate SHA-256 digest: ([0-9a-fA-F]{64})$", result, re.M)
        require(len(actual) == 1 and actual[0].lower() == digest, "certificate mismatch")
    badging = run("badging", tools / "aapt", "dump", "badging", apk).decode("utf-8")
    package = PACKAGE + (".pilot" if lab else "")
    version = VERSION + ("-pilot" if lab else "")
    require(f"package: name='{package}' versionCode='{CODE}' versionName='{version}'" in badging
            and "application-debuggable" not in badging and "sdkVersion:'25'" in badging
            and "targetSdkVersion:'35'" in badging, "package")
    return f"{package} {version} ({CODE}) v2+v3 SHA256 {hashlib.sha256(apk.read_bytes()).hexdigest()}"


def main(args):
    os.umask(0o077)
    sdk = Path(os.environ.get("ANDROID_HOME", ""))
    require(sdk.is_absolute(), "ANDROID_HOME")
    tools = sdk / "build-tools/35.0.0"
    lib = sdk / "platforms/android-35/android.jar"
    if len(args) == 2 and args[0] == "verify-candidate":
        print(verify(tools, Path(args[1]), False, expected_cert()))
        return
    require(args in (["lab"], ["candidate"]), "mode")
    lab = args == ["lab"]
    out = ROOT / "out"
    out.mkdir(exist_ok=True)
    require(not out.is_symlink() and out.is_dir(), "output")
    target = out / f"MonitorIA-Lite-{VERSION}-{'piloto' if lab else 'interno'}.apk"
    require(lab or not os.path.lexists(target), "candidate already exists")
    with tempfile.TemporaryDirectory(prefix="lite-sign-") as folder:
        work = Path(folder)
        store, alias, auth, digest = identity(work, lab)
        compile_app(work, tools, lib, lab)
        signed = work / "signed.apk"
        run("sign", tools / "apksigner", "sign", "--ks", store, "--ks-key-alias", alias,
            "--ks-pass", "env:" + STORE_PASS, "--key-pass", "env:" + KEY_PASS,
            "--v1-signing-enabled", "false", "--v2-signing-enabled", "true",
            "--v3-signing-enabled", "true", "--v4-signing-enabled", "false",
            "--out", signed, work / "aligned.apk", auth=auth)
        report = verify(tools, signed, lab, digest)
        # Only a fully verified APK leaves the temporary directory.
        with tempfile.TemporaryDirectory(prefix=".verified-", dir=out) as dest:
            staging = Path(dest) / target.name
            shutil.copyfile(signed, staging)
            if lab:
                os.replace(staging, target)
            else:
                os.link(staging, target)
        print(report)


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except Gate as error:
        sys.exit("Android Lite rejected: " + str(error))
    except Exception:
        sys.exit("Android Lite rejected: internal error")
