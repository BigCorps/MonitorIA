# Insert before originals() in Onii V4. The caller owns archive_lock and the
# disk ledger, and passes the current authorization from State.get().
def _guarded_source_rows(folder, event, camera):
    """Accept the exact Agent timeline.ts pinEvidenceSources() contract."""
    import math
    job = json.loads(read_local(folder, "job.json", 512*1024))
    if not isinstance(job, dict) or job.get("eventId") != event:
        return ()
    req, entries = job.get("request"), job.get("segments")
    if (not isinstance(req, dict) or req.get("eventId") != event
            or req.get("requestId") != "local-"+event
            or not isinstance(entries, list) or not 1 <= len(entries) <= 512):
        return ()
    rows, names = [], set()
    for i, item in enumerate(entries):
        if not isinstance(item, dict):
            return ()
        key = item.get("name")
        if not isinstance(key, str) or not re.fullmatch(r"[0-9]{13}-[0-9]{6}\.ts", key) or key in names:
            return ()
        filename = f"{i:04d}-{key}"
        # The Agent may be in another mount namespace. Compare the final
        # components only as corroboration. Never dereference sourcePath.
        original = item.get("sourcePath")
        if (not isinstance(original, str) or not original.startswith("/")
                or not original.endswith("/clip-buffer/"+camera+"/"+key)
                or any(x in original.split("/") for x in ("..", "."))
                or "\x00" in original or item.get("file") != filename):
            return ()
        names.add(key)
        ms, size = item.get("modifiedAt"), item.get("bytes")
        if (type(ms) not in (int, float) or not math.isfinite(ms) or ms < int(key[:13])
                or type(size) is not int or not 752 <= size <= 4*1024**2 or size % 188):
            return ()
        rows.append((key, filename, ms/1000, size))
    return rows


def repair_sources(source, archive, window, total, now, capture=None):
    """Preserve same-run originals before the Agent discards .sources.
    No network, no credential reads, no MP4 handling. Keep final V3 checks.
    """
    added = count = 0
    auth = capture._authorization() if capture is not None else None
    if capture is not None and (not auth or auth[0] != window):
        return 0, 0, False
    if not window or not window[0] < now < window[1] or total < 0:
        return 0, 0, False
    if (source.parent.name != "clip-buffer" or not re.fullmatch(r"[a-zA-Z0-9-]{1,128}", source.name)
            or not source.is_absolute() or not archive.is_absolute()):
        return 0, 0, False
    flags = os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY
    try:
        if (source.resolve() != source or archive.resolve() != archive or not source.is_dir()
                or archive == source or source in archive.parents or archive in source.parents):
            return 0, 0, False
        a = archive.lstat()
        if not stat.S_ISDIR(a.st_mode) or a.st_uid != os.geteuid() or a.st_mode & 0o077:
            return 0, 0, False
        root = os.open(source.parent.parent/"event-video-evidence", flags)
        try:
            camera = os.open(source.name, flags, dir_fd=root)
        finally:
            os.close(root)
    except (OSError, RuntimeError):
        return 0, 0, False
    try:
        # Prioritize recent directories, including builds still in flight.
        # Size and stability checks skip a copy not yet closed by the Agent.
        import heapq
        def folders():
            with os.scandir(camera) as items:
                for entry in items:
                    if not re.fullmatch(r"[a-zA-Z0-9-]{1,128}\.sources", entry.name):
                        continue
                    try:
                        info = entry.stat(follow_symlinks=False)
                    except OSError:
                        continue
                    if stat.S_ISDIR(info.st_mode):
                        yield info.st_mtime_ns, entry.name
        checked = reads = 0
        for _, name in heapq.nlargest(32, folders()):
            try:
                folder = os.open(name, flags, dir_fd=camera)
                try:
                    rows = _guarded_source_rows(folder, name[:-8], source.name)
                    for key, filename, stamp, size in rows:
                        checked += 1
                        if checked > 2048 or reads >= 48:
                            return added, count, False
                        lifetime = retention_for(stamp) if "retention_for" in globals() else RETENTION
                        if not max(window[0]+10, now-lifetime) <= stamp <= min(window[1], now-5):
                            continue
                        target = archive/key
                        if target.exists() or target.is_symlink():
                            continue
                        if not bounded_hole(archive, key[:13], int(key[14:20]), stamp):
                            continue
                        if total+added+size > MAX_BYTES or shutil.disk_usage(archive).free-size < MIN_FREE:
                            return added, count, True
                        reads += 1
                        try:
                            data = read_local(folder, filename, 4*1024**2, size)
                        except (OSError, ValueError):
                            continue
                        if any(sync != 0x47 for sync in data[::188]):
                            continue
                        temp = None
                        try:
                            with tempfile.NamedTemporaryFile(dir=archive, prefix=".copy-", delete=False) as out:
                                temp = pathlib.Path(out.name)
                                out.write(data)
                                out.flush()
                                os.fsync(out.fileno())
                            ns = round(stamp*10**9)
                            os.utime(temp, ns=(ns, ns))
                            if capture is None:
                                os.link(temp, target)
                            elif not capture.publish(temp, target, auth, stamp):
                                return added, count, False
                            added += size
                            count += 1
                        finally:
                            if temp is not None:
                                temp.unlink(missing_ok=True)
                        if count >= 32:
                            return added, count, False
                finally:
                    os.close(folder)
            except (OSError, TypeError, ValueError, OverflowError, RecursionError):
                continue
    except OSError:
        pass
    finally:
        os.close(camera)
    return added, count, False

