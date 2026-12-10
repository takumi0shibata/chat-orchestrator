import subprocess
import json
import os
import signal
import time
import threading
from concurrent.futures import ThreadPoolExecutor

import pytest

from app import checkpoints as checkpoint_module
from app.checkpoints import (
    EXCLUSIONS_MARKER, STATE_REF, CheckpointCancelled, CheckpointConflict, Checkpoints,
    IncompleteCheckpoint, stale_paths,
)
from app.workspace_watch import Sync


@pytest.fixture
def setup(tmp_path):
    work = tmp_path / "work"
    work.mkdir()
    return Checkpoints(tmp_path / "data", max_file_bytes=1024), work


def test_first_run_waits_for_checkpoint_repository_initialization(setup, monkeypatch):
    cp, work = setup
    (work / "a.txt").write_text("before")
    initializing = threading.Event()
    release = threading.Event()
    duplicate_init = threading.Event()
    git = cp.git

    def delayed_git(repo, *args, **kwargs):
        if kwargs.get("bare_init"):
            if initializing.is_set():
                duplicate_init.set()
            else:
                initializing.set()
                assert release.wait(5)
        return git(repo, *args, **kwargs)

    monkeypatch.setattr(cp, "git", delayed_git)
    with ThreadPoolExecutor(max_workers=2) as pool:
        warmup = pool.submit(cp.snapshot, work, "warm-up")
        assert initializing.wait(5)
        run = pool.submit(cp.snapshot_run, work, "first-run", "before")
        try:
            assert not duplicate_init.wait(0.2)
        finally:
            release.set()
        warmup.result(timeout=5)
        before = run.result(timeout=5)
    assert cp.get_ref(work, "first-run", "before") == before["commit"]
    (work / "a.txt").write_text("after")
    cp.snapshot_run(work, "first-run", "after")
    assert cp.restore_run(work, "first-run")["restored"] == ["a.txt"]
    assert (work / "a.txt").read_text() == "before"


def test_reading_checkpoints_does_not_wait_for_a_running_snapshot(setup, monkeypatch):
    cp, work = setup
    (work / "a.txt").write_text("before")
    before = cp.snapshot_run(work, "run", "before")["commit"]
    (work / "a.txt").write_text("after")
    after = cp.snapshot_run(work, "run", "after")["commit"]
    (work / "b.txt").write_text("new")
    hashing, release = threading.Event(), threading.Event()
    git = cp.git

    def slow_hash(repo, *args, **kwargs):
        if args[0] == "hash-object":
            hashing.set()
            assert release.wait(5)
        return git(repo, *args, **kwargs)

    monkeypatch.setattr(cp, "git", slow_hash)
    with ThreadPoolExecutor(max_workers=2) as pool:
        warmup = pool.submit(cp.snapshot, work, "warm-up")
        assert hashing.wait(5)
        try:
            read = pool.submit(lambda: (
                cp.get_ref(work, "run", "after"),
                [f["path"] for f in cp.changes(work, before, after)],
                cp.patch(work, before, after, "a.txt")[0],
            ))
            ref, paths, diff = read.result(timeout=2)
        finally:
            release.set()
        warmup.result(timeout=5)
    assert (ref, paths) == (after, ["a.txt"])
    assert "+after" in diff


def test_snapshot_includes_gitignored_files_without_applying_filters(setup):
    cp, work = setup
    subprocess.run(["git", "init", "-q", str(work / "nested")], check=True)
    (work / ".gitignore").write_text("ignored/\n")
    (work / ".gitattributes").write_text("*.bin filter=lfs -text\n")
    (work / "ignored").mkdir()
    (work / "ignored/out.txt").write_text("v1\n")
    (work / "nested/inner.txt").write_text("v1\n")
    (work / "data.bin").write_bytes(b"raw\r\n")
    (work / "keep.txt").write_text("same\n")
    (work / "big.dat").write_bytes(b"x" * 2048)
    (work / "node_modules").mkdir()
    (work / "node_modules/pkg.js").write_text("v1\n")
    before = cp.snapshot(work, "before")
    assert before["skipped"] == ["big.dat"]

    (work / "ignored/out.txt").write_text("v2\n")
    (work / "nested/inner.txt").write_text("v2\n")
    (work / "data.bin").write_bytes(b"changed")
    (work / "new dir").mkdir()
    (work / "new dir/created [1].txt").write_text("new\n")
    (work / "keep.txt").unlink()
    after = cp.snapshot(work, "after")

    changes = {f["path"]: f for f in cp.changes(work, before["commit"], after["commit"])}
    assert {p: f["status"] for p, f in changes.items()} == {
        "data.bin": "modified", "keep.txt": "deleted", "ignored/out.txt": "modified",
        "nested/inner.txt": "modified", "new dir/created [1].txt": "added",
    }
    assert changes["nested/inner.txt"]["added"] == 1
    patch, truncated = cp.patch(work, before["commit"], after["commit"], "nested/inner.txt")
    assert "-v1\n+v2" in patch and not truncated

    result = cp.restore(work, before["commit"], after["commit"])
    assert result["overwritten"] == []
    assert (work / "ignored/out.txt").read_text() == "v1\n"
    assert (work / "nested/inner.txt").read_text() == "v1\n"
    assert (work / "data.bin").read_bytes() == b"raw\r\n"
    assert (work / "keep.txt").read_text() == "same\n"
    assert not (work / "new dir").exists()
    assert (work / "big.dat").exists()


def test_restore_detects_later_edits(setup):
    cp, work = setup
    (work / "a.txt").write_text("v1\n")
    before = cp.snapshot(work, "before")["commit"]
    (work / "a.txt").write_text("v2\n")
    after = cp.snapshot(work, "after")["commit"]
    (work / "a.txt").write_text("user edit\n")
    with pytest.raises(CheckpointConflict) as error:
        cp.restore(work, before, after)
    assert error.value.paths == ["a.txt"]
    assert (work / "a.txt").read_text() == "user edit\n"
    assert cp.restore(work, before, after, force=True)["overwritten"] == ["a.txt"]
    assert (work / "a.txt").read_text() == "v1\n"


def test_restore_keeps_permissions_and_refs(setup):
    cp, work = setup
    script = work / "run.sh"
    script.write_text("v1\n")
    script.chmod(0o750)
    before = cp.snapshot(work, "before")["commit"]
    script.write_text("v2\n")
    after = cp.snapshot(work, "after")["commit"]
    cp.set_ref(work, "run1", "before", before)
    assert cp.get_ref(work, "run1", "before") == before
    assert cp.get_ref(work, "run1", "after") is None
    cp.restore(work, before, after)
    assert script.stat().st_mode & 0o777 == 0o750


def test_restore_refuses_symlinked_parent(setup, tmp_path):
    cp, work = setup
    (work / "dir").mkdir()
    (work / "dir/a.txt").write_text("v1\n")
    before = cp.snapshot(work, "before")["commit"]
    (work / "dir/a.txt").write_text("v2\n")
    after = cp.snapshot(work, "after")["commit"]
    (work / "dir/a.txt").unlink()
    (work / "dir").rmdir()
    outside = tmp_path / "outside"
    outside.mkdir()
    (work / "dir").symlink_to(outside)
    with pytest.raises((ValueError, CheckpointConflict)):
        cp.restore(work, before, after, force=True)
    assert not (outside / "a.txt").exists()


def test_gitignored_and_tracked_files_both_have_diffs_and_undo(setup):
    cp, work = setup
    subprocess.run(["git", "init", "-q", str(work)], check=True)
    (work / ".gitignore").write_text("*.txt\n")
    (work / "tracked.txt").write_text("before")
    (work / "ignored.txt").write_text("before")
    subprocess.run(["git", "-C", str(work), "add", "-f", "tracked.txt"], check=True)
    before = cp.snapshot(work, "before")["commit"]
    (work / "tracked.txt").write_text("after")
    (work / "ignored.txt").write_text("after")
    after = cp.snapshot(work, "after")["commit"]
    assert [f["path"] for f in cp.changes(work, before, after)] == ["ignored.txt", "tracked.txt"]
    cp.restore(work, before, after)
    assert (work / "tracked.txt").read_text() == "before"
    assert (work / "ignored.txt").read_text() == "before"


@pytest.mark.parametrize("rules", [("logs/\n", ""), ("", "logs/\n")])
def test_editing_gitignore_never_adds_or_deletes_existing_files(setup, rules):
    cp, work = setup
    (work / ".gitignore").write_text(rules[0])
    (work / "logs").mkdir()
    (work / "logs/run.log").write_text("existed before the run")
    before = cp.snapshot(work, "before")["commit"]
    (work / ".gitignore").write_text(rules[1])
    after = cp.snapshot(work, "after")["commit"]
    assert [f["path"] for f in cp.changes(work, before, after)] == [".gitignore"]
    cp.restore(work, before, after)
    assert (work / ".gitignore").read_text() == rules[0]
    assert (work / "logs/run.log").read_text() == "existed before the run"


def test_versioned_cache_is_rebuilt_without_deleting_old_refs(setup):
    cp, work = setup
    (work / "version").write_text("one")
    before = cp.snapshot(work, "before")["commit"]
    cp.set_ref(work, "old", "before", before)
    (cp.repo(work) / "snapshot-state.json").unlink()
    (cp.repo(work) / "snapshot-cache.json").write_text('{"version":2,"files":{},"tree":"unused"}')
    after = cp.snapshot(work, "after")["commit"]
    assert cp.changes(work, before, after) == []
    assert cp.get_ref(work, "old", "before") == before


def test_snapshot_detects_same_size_writes_with_preserved_mtime(setup):
    cp, work = setup
    path = work / "a.txt"
    path.write_text("before")
    timestamp = time.time_ns() - 10_000_000_000
    os.utime(path, ns=(timestamp, timestamp))
    before = cp.snapshot(work, "before")["commit"]
    path.write_text("AFTER!")
    os.utime(path, ns=(timestamp, timestamp))
    after = cp.snapshot(work, "after")["commit"]
    assert [f["path"] for f in cp.changes(work, before, after)] == ["a.txt"]


def test_undo_rehashes_changed_files_even_when_cache_claims_no_change(setup):
    cp, work = setup
    path = work / "a.txt"
    path.write_text("before")
    before = cp.snapshot(work, "before")["commit"]
    path.write_text("AFTER!")
    timestamp = time.time_ns() - 10_000_000_000
    os.utime(path, ns=(timestamp, timestamp))
    after = cp.snapshot(work, "after")["commit"]
    path.write_text("USER!!")
    os.utime(path, ns=(timestamp, timestamp))
    # Simulate stale metadata from coarse timestamps or an old cache. Undo must
    # verify the actual bytes regardless of what the cache says.
    info = path.stat()
    sha = cp.tree(cp.repo(work), after)["a.txt"][1]
    state_path = cp.repo(work) / "snapshot-state.json"
    state = json.loads(state_path.read_text())
    state["files"]["a.txt"] = [
        info.st_size, info.st_mtime_ns, "100644", info.st_ctime_ns, info.st_dev, info.st_ino, sha,
    ]
    state_path.write_text(json.dumps(state))
    with pytest.raises(CheckpointConflict) as error:
        cp.restore(work, before, after)
    assert error.value.paths == ["a.txt"]
    assert path.read_text() == "USER!!"


def test_old_unversioned_cache_is_rehashed_without_changing_refs(setup):
    cp, work = setup
    path = work / "a.txt"
    path.write_text("before")
    before = cp.snapshot(work, "before")["commit"]
    cp.set_ref(work, "old", "before", before)
    info = path.stat()
    sha = cp.tree(cp.repo(work), before)["a.txt"][1]
    (cp.repo(work) / "snapshot-state.json").unlink()
    (cp.repo(work) / "snapshot-cache.json").write_text(json.dumps({
        "a.txt": [info.st_size, info.st_mtime_ns, sha],
    }))
    path.write_text("AFTER!")
    os.utime(path, ns=(info.st_atime_ns, info.st_mtime_ns))
    after = cp.snapshot(work, "after")["commit"]
    assert cp.changes(work, before, after)
    assert cp.get_ref(work, "old", "before") == before


class FakeWatcher:
    """Reports exactly the events a test declares, like FSEventsWatcher."""

    device = "volume"

    def __init__(self, since=None, device=None):
        resumed = since is not None and device == self.device
        self.base = since if resumed else 100
        self.cursor, self.events, self.complete = self.base, set(), resumed

    def event(self, *paths):
        self.cursor += 1
        self.events.update(paths)

    def sync(self):
        return Sync(
            cursor=self.cursor, paths=frozenset(self.events), complete=self.complete, reset=0,
        )

    def commit(self, sync, *, full):
        self.events -= sync.paths
        self.complete = self.complete or full

    def close(self):
        pass


@pytest.fixture
def watched(tmp_path):
    work = tmp_path / "work"
    work.mkdir()
    started = []

    def factory(root, marks, since, device):
        started.append((since, device))
        return FakeWatcher(since, device)

    cp = Checkpoints(tmp_path / "data", max_file_bytes=1024, watcher_factory=factory)
    return cp, work, started


def write_old(path, text):
    """Write a file whose mtime is outside the same-tick re-hash window."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    old = time.time_ns() - 10_000_000_000
    os.utime(path, ns=(old, old))


def statuses(cp, work, before, after):
    return {f["path"]: f["status"] for f in cp.changes(work, before["commit"], after["commit"])}


def test_incremental_snapshot_stats_only_files_with_events(watched):
    cp, work, _ = watched
    for i in range(200):
        write_old(work / f"many/{i}.txt", str(i))
    for name in ("a.txt", "b.txt", "gone.txt"):
        write_old(work / name, "before")
    before = cp.snapshot(work, "before")
    assert before["scan"] == "full"
    watcher = cp.watchers[cp.repo(work)]

    write_old(work / "a.txt", "AFTER!")
    watcher.event("a.txt")
    # Without an event, unchanged state is trusted (the watcher reports all writes).
    write_old(work / "b.txt", "AFTER!")
    # Creation and deletion come from Git's listing, events or not.
    write_old(work / "new.txt", "new")
    (work / "gone.txt").unlink()
    after = cp.snapshot(work, "after")
    assert after["scan"] == "incremental"
    assert statuses(cp, work, before, after) == {
        "a.txt": "modified", "new.txt": "added", "gone.txt": "deleted",
    }
    # b.txt was neither stat'ed nor hashed.
    assert after["scanned"]["b.txt"] == before["scanned"]["b.txt"]
    assert not watcher.events


def test_incremental_snapshot_ignores_gitignore_and_tracking_changes(watched):
    cp, work, _ = watched
    subprocess.run(["git", "init", "-q", str(work)], check=True)
    write_old(work / ".gitignore", "logs/\n")
    write_old(work / "gen/out.txt", "x")
    write_old(work / "logs/run.log", "x")
    before = cp.snapshot(work, "before")
    assert set(before["scanned"]) == {".gitignore", "gen/out.txt", "logs/run.log"}
    write_old(work / ".gitignore", "gen/\n")
    cp.watchers[cp.repo(work)].event(".gitignore")
    subprocess.run(["git", "-C", str(work), "add", "-f", "gen/out.txt"], check=True)
    after = cp.snapshot(work, "after")
    assert after["scan"] == "incremental"
    assert statuses(cp, work, before, after) == {".gitignore": "modified"}


def test_directory_events_recheck_known_files_below_them(watched):
    cp, work, _ = watched
    write_old(work / "dir/a.txt", "one")
    write_old(work / "other/a.txt", "two")
    before = cp.snapshot(work, "before")
    (work / "dir").rename(work / "old")
    (work / "other").rename(work / "dir")
    # Renaming a directory reports the directory, not each file inside it.
    cp.watchers[cp.repo(work)].event("dir", "other", "old")
    after = cp.snapshot(work, "after")
    assert after["scan"] == "incremental"
    assert statuses(cp, work, before, after) == {
        "dir/a.txt": "modified", "other/a.txt": "deleted", "old/a.txt": "added",
    }


def test_lost_events_fall_back_to_a_full_scan(watched):
    cp, work, _ = watched
    write_old(work / "a.txt", "before")
    before = cp.snapshot(work, "before")
    watcher = cp.watchers[cp.repo(work)]
    watcher.complete = False
    write_old(work / "a.txt", "AFTER!")
    after = cp.snapshot(work, "after")
    assert after["scan"] == "full"
    assert statuses(cp, work, before, after) == {"a.txt": "modified"}
    assert cp.snapshot(work, "again")["scan"] == "unchanged"


def test_watcher_resumes_from_the_saved_cursor(watched, tmp_path):
    cp, work, started = watched
    write_old(work / "a.txt", "x")
    cp.snapshot(work, "first")
    cp.watchers[cp.repo(work)].event("a.txt")
    cp.snapshot(work, "second")
    assert started == [(None, None)]
    restarted = []
    cp2 = Checkpoints(
        tmp_path / "data", max_file_bytes=1024,
        watcher_factory=lambda root, marks, since, device: restarted.append((since, device))
        or FakeWatcher(since, device),
    )
    assert cp2.snapshot(work, "third")["scan"] == "unchanged"
    assert restarted == [(101, "volume")]


def test_undo_snapshots_never_replace_the_saved_state(watched):
    cp, work, _ = watched
    write_old(work / "a.txt", "before")
    before = cp.snapshot(work, "before")
    write_old(work / "a.txt", "AFTER!")
    cp.watchers[cp.repo(work)].event("a.txt")
    after = cp.snapshot(work, "after")
    state = (cp.repo(work) / "snapshot-state.json").read_text()
    cp.restore(work, before["commit"], after["commit"])
    assert (work / "a.txt").read_text() == "before"
    assert (cp.repo(work) / "snapshot-state.json").read_text() == state


def test_stale_paths_match_unicode_forms_and_descendants():
    import unicodedata

    nfd = unicodedata.normalize("NFD", "ガイド/資料.txt")
    known = {nfd, "dir/a.txt", "dir/sub/b.txt", "dirt.txt", "x.txt"}
    events = {unicodedata.normalize("NFC", "ガイド"), "dir"}
    assert stale_paths(known, events) == {nfd, "dir/a.txt", "dir/sub/b.txt"}


def test_pruning_runs_keeps_blobs_of_the_saved_state(setup):
    cp, work = setup
    write_old(work / "a.txt", "content")
    commit = cp.snapshot(work, "run")["commit"]
    cp.set_ref(work, "r1", "before", commit)
    repo = cp.repo(work)
    assert cp.delete_runs(repo, {"r1"}) == 1
    # The saved state still references its blobs, so no file needs re-hashing.
    assert cp.snapshot(work, "next")["files"] == 1
    # Without the state ref (older releases), missing blobs are re-hashed.
    cp.git(repo, "update-ref", "-d", STATE_REF)
    cp.git(repo, "gc", "--prune=now", "--quiet")
    commit = cp.snapshot(work, "after prune")["commit"]
    assert cp.git(repo, "cat-file", "-p", cp.tree(repo, commit)["a.txt"][1]) == b"content"


@pytest.mark.parametrize("packed", [False, True])
def test_pruning_runs_drops_their_objects_without_repacking_retained_ones(setup, packed):
    cp, work = setup
    repo = cp.repo(work)
    blobs = []
    for rid, text in [("old1", "old packed"), ("kept", "kept"), ("old2", "old loose")]:
        (work / "a.txt").write_text(text)
        commit = cp.snapshot_run(work, rid, "before")["commit"]
        blobs.append(cp.tree(repo, commit)["a.txt"][1])
        if packed and rid == "kept":
            # Older releases left gc packs behind.
            cp.git(repo, "gc", "--quiet")
    (work / "a.txt").write_text("kept after")
    cp.snapshot_run(work, "kept", "after")
    assert cp.delete_runs(repo, {"old1", "old2"}) == 2
    for sha in blobs[0], blobs[2]:
        with pytest.raises(RuntimeError):
            cp.git(repo, "cat-file", "-e", sha)
    # Nothing unreachable remains, and every retained object is intact.
    assert cp.git(repo, "fsck", "--strict", "--unreachable", "--no-reflogs") == b""
    # Objects written after the last gc stay loose: nothing was repacked.
    assert b"\ncount: 0\n" not in b"\n" + cp.git(repo, "count-objects", "-v")
    cp.restore_run(work, "kept")
    assert (work / "a.txt").read_text() == "kept"


def test_git_timeout_stops_the_processes_git_started(tmp_path, monkeypatch):
    child = tmp_path / "child"
    fake = tmp_path / "bin" / "git"
    fake.parent.mkdir()
    fake.write_text(f"#!/bin/sh\nsleep 60 &\necho $! > '{child}'\nwait\n")
    fake.chmod(0o755)
    monkeypatch.setenv("PATH", f"{fake.parent}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setattr(checkpoint_module, "GIT_TIMEOUT", 1)
    cp = Checkpoints(tmp_path / "data", max_file_bytes=1024)
    with pytest.raises(subprocess.TimeoutExpired):
        cp.git(tmp_path / "repo.git", "gc")
    pid = int(child.read_text())
    try:
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                break
            time.sleep(0.05)
        else:
            pytest.fail("git's child process outlived the timeout")
    finally:
        try:
            os.kill(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass


def test_saved_index_deltas_build_the_same_tree_as_a_full_rebuild(watched, tmp_path):
    cp, work, _ = watched
    write_old(work / "x", "file that becomes a directory")
    write_old(work / "dir/y.txt", "directory that becomes a file")
    write_old(work / "keep/a.txt", "a")
    write_old(work / "tool.sh", "#!/bin/sh\n")
    cp.snapshot(work, "first")
    watcher = cp.watchers[cp.repo(work)]
    (work / "x").unlink()
    write_old(work / "x/inner.txt", "now a directory")
    (work / "dir/y.txt").unlink()
    (work / "dir").rmdir()
    write_old(work / "dir", "now a file")
    write_old(work / "keep/b.txt", "b")
    (work / "tool.sh").chmod(0o755)
    watcher.event("x", "dir", "tool.sh")
    result = cp.snapshot(work, "second")
    assert result["scan"] == "incremental"
    fresh = Checkpoints(tmp_path / "fresh", max_file_bytes=1024).snapshot(work, "fresh")
    repo = cp.repo(work)
    tree = cp.git(repo, "rev-parse", result["commit"] + "^{tree}")
    fresh_repo = Checkpoints(tmp_path / "fresh", 1024).repo(work)
    assert tree == cp.git(fresh_repo, "rev-parse", fresh["commit"] + "^{tree}")
    assert cp.tree(repo, result["commit"])["tool.sh"][0] == "100755"


def test_a_mismatched_saved_index_is_rebuilt(watched):
    cp, work, _ = watched
    write_old(work / "a.txt", "a")
    first = cp.snapshot(work, "first")
    repo = cp.repo(work)
    # Simulate a crash between saving the index and saving the state.
    write_old(work / "b.txt", "b")
    other = Checkpoints(repo.parent.parent / "other", 1024)
    other_repo = other.repo(work)
    other.snapshot(work, "other")
    (repo / "snapshot-index").write_bytes((other_repo / "snapshot-index").read_bytes())
    (work / "b.txt").unlink()
    second = cp.snapshot(work, "second")
    assert cp.tree(repo, second["commit"]) == cp.tree(repo, first["commit"])


def test_quiet_workspace_reuses_the_saved_tree_without_listing(watched, monkeypatch):
    cp, work, _ = watched
    write_old(work / "a.txt", "a")
    first = cp.snapshot(work, "first")
    monkeypatch.setattr(checkpoint_module, "scan_files", lambda *a, **k: pytest.fail("listed"))
    quiet = cp.snapshot(work, "quiet")
    assert quiet["scan"] == "unchanged"
    assert quiet["scanned"] == first["scanned"] and quiet["files"] == 1
    assert cp.tree(cp.repo(work), quiet["commit"]) == cp.tree(cp.repo(work), first["commit"])
    monkeypatch.undo()
    watcher = cp.watchers[cp.repo(work)]
    write_old(work / "b.txt", "b")
    watcher.event("b.txt")
    assert cp.snapshot(work, "event")["scan"] == "incremental"


def test_quiet_snapshot_requires_the_same_size_limit(watched, tmp_path):
    cp, work, _ = watched
    write_old(work / "fresh.txt", "a file over four bytes")
    cp.snapshot(work, "first")
    assert cp.snapshot(work, "quiet")["scan"] == "unchanged"
    smaller = Checkpoints(
        tmp_path / "data", max_file_bytes=4,
        watcher_factory=lambda root, marks, since, device: FakeWatcher(since, device),
    )
    result = smaller.snapshot(work, "smaller limit")
    assert result["scan"] == "incremental" and result["skipped"] == ["fresh.txt"]


def test_waiting_snapshot_reports_the_holder_progress(watched):
    import threading

    cp, work, _ = watched
    write_old(work / "a.txt", "a")
    repo = cp.repo(work)
    holder = cp.locked(repo)
    cp.progress[repo] = (2000, 50000)
    reported, done = [], threading.Event()

    def run():
        cp.snapshot(work, "waiting", progress=lambda *p: reported.append(p))
        done.set()

    thread = threading.Thread(target=run, daemon=True)
    thread.start()
    try:
        time.sleep(1.2)
        assert not done.is_set() and reported and reported[0] == (2000, 50000)
    finally:
        del cp.progress[repo]
        holder.release()
    thread.join(5)
    assert done.is_set()


def test_hashing_reports_progress_and_stops_when_closed(setup, monkeypatch):
    cp, work = setup
    monkeypatch.setattr(checkpoint_module, "HASH_BATCH", 2)
    for i in range(5):
        write_old(work / f"{i}.txt", str(i))
    reported = []
    cp.snapshot(work, "first", progress=lambda *p: reported.append(p))
    assert reported == [(2, 5), (4, 5), (5, 5)]
    state = (cp.repo(work) / "snapshot-state.json").read_text()
    for i in range(4):
        write_old(work / f"new{i}.txt", "new")

    def close_after_first_batch(*progress):
        cp.close()

    with pytest.raises(CheckpointCancelled):
        cp.snapshot(work, "cancelled", progress=close_after_first_batch)
    assert (cp.repo(work) / "snapshot-state.json").read_text() == state


def test_prune_waits_until_snapshot_has_published_its_run_ref(setup, monkeypatch):
    cp, work = setup
    (work / "a.txt").write_text("before")
    cp.snapshot_run(work, "old", "before")
    (work / "a.txt").write_text("after")
    entered, release, pruning, collected = (threading.Event() for _ in range(4))
    original_ref, original_delete = cp.set_ref, cp._delete_runs

    def set_ref(workspace, rid, name, commit):
        if rid == "new":
            entered.set()
            assert release.wait(5)
        return original_ref(workspace, rid, name, commit)

    def delete(repo, rids):
        collected.set()
        assert cp.get_ref(work, "new", "before")
        return original_delete(repo, rids)

    def prune():
        pruning.set()
        return cp.delete_runs(cp.repo(work), {"old"})

    monkeypatch.setattr(cp, "set_ref", set_ref)
    monkeypatch.setattr(cp, "_delete_runs", delete)
    with ThreadPoolExecutor(max_workers=2) as pool:
        snapshot = pool.submit(cp.snapshot_run, work, "new", "before")
        try:
            assert entered.wait(5)
            cleanup = pool.submit(prune)
            assert pruning.wait(5)
            assert not collected.wait(0.1)
        finally:
            release.set()
        result = snapshot.result(5)
        assert cleanup.result(5) == 1
    assert cp.get_ref(work, "new", "before") == result["commit"]
    assert cp.tree(cp.repo(work), result["commit"])["a.txt"]


@pytest.mark.parametrize("before,after,later", [
    ("B" * 64, "short", "user edit"),
    ("before", "A" * 64, "USER" * 20),
    ("B" * 64, "A" * 64, "user edit"),
])
def test_size_exclusions_survive_restart_and_never_delete_or_overwrite_later_edits(setup, before, after, later):
    cp, work = setup
    cp.max_file_bytes = 32
    large, normal = work / "report.txt", work / "normal.txt"
    large.write_text(before)
    normal.write_text("before")
    first = cp.snapshot_run(work, "run", "before")["commit"]
    large.write_text(after)
    normal.write_text("after")
    last = cp.snapshot_run(work, "run", "after")["commit"]
    large.write_text(later)
    reopened = Checkpoints(cp.root, 32)
    assert reopened.exclusions(work, first, last) == {"report.txt"}
    assert [f["path"] for f in reopened.changes(work, first, last)] == ["normal.txt"]
    with pytest.raises(ValueError, match="not fully saved"):
        reopened.patch(work, first, last, "report.txt")
    # Force only resolves conflicts on reversible files, never on exclusions.
    assert reopened.restore_run(work, "run", force=True)["restored"] == ["normal.txt"]
    assert large.read_text() == later
    assert normal.read_text() == "before"


def test_snapshot_keeps_all_exclusions_beyond_the_event_preview_limit(setup):
    cp, work = setup
    for i in range(55):
        (work / f"large-{i}.txt").write_text("x" * 2048)
    first = cp.snapshot_run(work, "run", "before")["commit"]
    for i in range(55):
        (work / f"large-{i}.txt").write_text("small")
    last = cp.snapshot_run(work, "run", "after")["commit"]
    cp = Checkpoints(cp.root, 1024)
    assert len(cp.exclusions(work, first, last)) == 55
    assert cp.changes(work, first, last) == []
    assert cp.restore_run(work, "run")["restored"] == []
    assert all((work / f"large-{i}.txt").read_text() == "small" for i in range(55))


def test_quiet_snapshot_retains_exclusions(watched):
    cp, work, _ = watched
    (work / "large.txt").write_text("x" * 2048)
    before = cp.snapshot(work, "before")
    quiet = cp.snapshot(work, "quiet")
    assert quiet["scan"] == "unchanged"
    assert cp.exclusions(work, before["commit"], quiet["commit"]) == {"large.txt"}


@pytest.mark.parametrize("metadata", [None, "not-json", '{}', '["../escape"]'])
def test_missing_or_invalid_exclusions_block_undo_even_with_force(setup, metadata):
    cp, work = setup
    target = work / "a.txt"
    target.write_text("before")
    before = cp.snapshot(work, "before")["commit"]
    target.write_text("after")
    after = cp.snapshot(work, "after")["commit"]
    repo = cp.repo(work)
    tree = cp.git(repo, "rev-parse", f"{before}^{{tree}}").decode().strip()
    message = "old checkpoint\n" if metadata is None else f"checkpoint\n\n{EXCLUSIONS_MARKER}{metadata}\n"
    unsafe = cp.git(repo, "commit-tree", tree, input=message.encode()).decode().strip()
    with pytest.raises(IncompleteCheckpoint):
        cp.restore(work, unsafe, after, force=True)
    assert target.read_text() == "after"
