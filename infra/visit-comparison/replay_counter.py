"""Local subprocess for one overhead view. No access to transaction data is required."""
import json
from pathlib import Path
import subprocess
import sys
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from counter_shapes import inspect_counter
from freezer_cues import FreezerProbe
from passage_cues import PassageProbe

FPS = 4


def frames(path, stats):
    source = ["-v", "error", "-protocol_whitelist", "file", "-f", "mov", "-i", str(path)]
    size = subprocess.check_output(["ffprobe", *source, "-select_streams", "v:0",
                                    "-show_entries", "stream=width,height", "-of", "csv=p=0"],
                                   timeout=15).strip()
    if size != b"704,480":
        raise ValueError("unsupported_raster")
    args = ["ffmpeg", "-nostdin", "-threads", "1", "-xerror", "-noautorotate", *source, "-map", "0:v:0",
            "-an", "-sn", "-vf", f"fps={FPS}", "-pix_fmt", "rgb24",
            "-threads", "1", "-f", "rawvideo", "pipe:1"]
    with subprocess.Popen(args, stdout=subprocess.PIPE) as proc:
        try:
            size = 704 * 480 * 3
            while data := proc.stdout.read(size):
                n = stats["frames"]
                if len(data) != size or n >= 3600 * FPS:
                    raise ValueError("invalid_frames")
                stats["frames"] += 1
                yield (n+.5)/FPS, np.frombuffer(data, np.uint8).reshape(480, 704, 3)
            if proc.wait(timeout=10) or not stats["frames"]:
                raise ValueError("unreadable")
        finally:
            if proc.poll() is None:
                proc.kill()


if __name__ == "__main__":
    stats = {"frames": 0, "fps": FPS}
    zones = json.load(sys.stdin)
    probe = FreezerProbe(zones["freezer"]) if zones.get("freezer") else None

    passage = PassageProbe(zones["approach"], zones["passage"]) if (
        zones.get("approach") and zones.get("passage")) else None

    def observed():
        for sec, rgb in frames(Path(sys.argv[1]), stats):
            if probe:
                probe.feed(sec, rgb)
            if passage:
                passage.feed(sec, rgb)
            yield sec, rgb

    result = inspect_counter(observed(), zones["counter"])
    result["support"] = probe.result() if probe else None
    result["passage"] = passage.result() if passage else None
    print(json.dumps({**stats, **result}, allow_nan=False))
