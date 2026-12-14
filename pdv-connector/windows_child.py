"""Isolated PDV child. Preserve Job Object permit and bounded sanitized logs."""
import sys
import logging
import traceback
from pathlib import Path
from logging.handlers import RotatingFileHandler

logging.raiseExceptions = False

def main():
    if sys.stdin.buffer.read(1) != b"1":
        return 2
    if len(sys.argv) != 2:
        return 2

    directory = sys.argv[1]
    log = logging.getLogger("monitoria.pdv")
    log.setLevel(logging.INFO)
    log.propagate = False

    try:
        handler = RotatingFileHandler(
            Path(directory) / "pdv-diagnostic.log",
            maxBytes=524288,
            backupCount=3,
            encoding="utf-8"
        )
        handler.setFormatter(logging.Formatter(
            "%(asctime)s %(message)s",
            datefmt="%Y-%m-%dT%H:%M:%S"
        ))
        log.addHandler(handler)
    except OSError:
        log.addHandler(logging.NullHandler())

    worker = None
    log.info("CHILD_ENTERED hotfix=3.02")

    try:
        from windows_vault import Vault
        from local_policy import load_policy
        from windows_worker import Worker

        branch, start, base = load_policy(Vault(directory))
        worker = Worker(directory, branch, start, base)

        log.info("CYCLE_START")
        result = worker.cycle()

        log.info(
            "CYCLE_RESULT %s sent=%s read=%s encoding_retry=%s retry_error=%s",
            result.get("state", "unknown"),
            result.get("sent", 0),
            result.get("read", False),
            result.get("encodingRetry", False),
            result.get("retryError")
        )

        if worker.store is not None:
            try:
                pending = worker.store.db.execute(
                    "SELECT COUNT(*) FROM module_pending"
                ).fetchone()[0]
                reviews = worker.store.db.execute(
                    "SELECT COUNT(*) FROM module_review WHERE reason=?",
                    ("encoding_read_error",)
                ).fetchone()[0]

                log.info(
                    "SYNC_STATUS pending=%s encoding_reviews=%s",
                    pending, reviews
                )
            except Exception as exc:
                log.warning("METRICS_ERROR %s", type(exc).__name__)

        return 0

    except Exception as exc:
        frames = [
            "%s:%s:%s" % (Path(f.filename).name, f.lineno, f.name)
            for f in traceback.extract_tb(exc.__traceback__)
        ]
        log.error(
            "ERROR %s stack=%s",
            type(exc).__name__,
            " > ".join(frames)
        )
        return 1

    finally:
        if worker is not None and worker.store is not None:
            worker.store.close()

if __name__ == "__main__":
    sys.exit(main())
