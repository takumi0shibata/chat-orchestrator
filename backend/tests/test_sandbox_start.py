import asyncio
import os
import pytest
from app.sandbox import Sandbox
from test_agent import setup, message


def test_cancel_during_docker_run_still_removes_created_container(tmp_path, monkeypatch):
    async def scenario():
        manager, store, _, request = setup(tmp_path, [[message()]], sandbox=Sandbox, checkpoints=False)
        created = False
        entered = asyncio.Event()
        calls = []
        async def docker(*args, **kwargs):
            nonlocal created
            calls.append(args[0])
            if args[0] == 'run':
                created = True
                entered.set()
                await asyncio.Future()
            elif args[0] == 'rm':
                created = False
            return '26.1.5' if args[0] == 'version' else ''
        monkeypatch.setattr('app.sandbox.docker', docker)
        run = manager.start(request)
        await asyncio.wait_for(entered.wait(), 3)
        await manager.stop(run['id'])
        try:
            assert store.run(run['id'])['status'] == 'stopped'
            assert not created, f'container remains after Stop; docker calls={calls}; needs_cleanup={store.needs_cleanup(run["id"])}'
        finally:
            await manager.shutdown()
    asyncio.run(scenario())


def test_partial_start_timeout_and_failed_removal_remain_blocked(tmp_path, monkeypatch):
    async def scenario():
        manager, store, _, request = setup(tmp_path, [[message()]], sandbox=Sandbox, checkpoints=False)
        calls = []
        async def docker(*args, **kwargs):
            calls.append(args[0])
            if args[0] == 'run':
                raise TimeoutError('Docker run timed out after creating container')
            if args[0] == 'rm':
                raise RuntimeError('Removal cannot be confirmed')
            return '26.1.5' if args[0] == 'version' else ''
        monkeypatch.setattr('app.sandbox.docker', docker)
        run = manager.start(request)
        await manager.tasks[run['id']]
        try:
            assert store.run(run['id'])['status'] == 'failed'
            assert manager.poisoned_workspaces, f'unconfirmed container removal is treated safe; docker calls={calls}; needs_cleanup={store.needs_cleanup(run["id"])}'
            assert store.needs_cleanup(run['id'])
        finally:
            await manager.shutdown()
    asyncio.run(scenario())


@pytest.mark.parametrize("failure", [FileNotFoundError(2, "Docker not found"), RuntimeError("Cannot connect to Docker daemon"), RuntimeError("Docker socket permission denied"), TimeoutError("Docker version timed out")])
def test_preflight_failure_allows_retry_and_recovery(tmp_path, monkeypatch, failure):
    async def scenario():
        manager, store, _, request = setup(tmp_path, [[message()]], sandbox=Sandbox, checkpoints=False)
        available = False
        calls = []
        async def docker(*args, **kwargs):
            calls.append(args[0])
            if args[0] == "version" and not available:
                raise failure
            return "26.1.5" if args[0] == "version" else ""
        monkeypatch.setattr("app.sandbox.docker", docker)
        try:
            for _ in range(2):
                failed = manager.start(request)
                await manager.tasks[failed["id"]]
                assert store.run(failed["id"])["status"] == "failed"
                assert not manager.poisoned_workspaces
                assert not store.needs_cleanup(failed["id"])
                assert store.events(failed["id"])[-1]["data"]["label"].startswith("Docker")
            assert calls == ["version", "version"]
            available = True
            retry = manager.start(request)
            await manager.tasks[retry["id"]]
            assert store.run(retry["id"])["status"] == "completed"
            assert calls == ["version", "version", "version", "run", "rm"]
        finally:
            await manager.shutdown()
    asyncio.run(scenario())


def test_cancel_preflight_never_attempts_container_creation(tmp_path, monkeypatch):
    async def scenario():
        manager, store, _, request = setup(tmp_path, [[message()]], sandbox=Sandbox, checkpoints=False)
        entered = asyncio.Event()
        calls = []
        async def docker(*args, **kwargs):
            calls.append(args[0])
            assert args[0] == "version"
            entered.set()
            await asyncio.Future()
        monkeypatch.setattr("app.sandbox.docker", docker)
        run = manager.start(request)
        await asyncio.wait_for(entered.wait(), 3)
        await manager.stop(run["id"])
        assert calls == ["version"]
        assert store.run(run["id"])["status"] == "stopped"
        assert not store.needs_cleanup(run["id"])
        assert not manager.poisoned_workspaces
        await manager.shutdown()
    asyncio.run(scenario())


def test_run_failure_with_confirmed_absence_allows_retry(tmp_path, monkeypatch):
    async def scenario():
        manager, store, _, request = setup(tmp_path, [[message()]], sandbox=Sandbox, checkpoints=False)
        calls = []
        async def docker(*args, **kwargs):
            calls.append(args[0])
            if args[0] == "run":
                raise RuntimeError("No such image")
            if args[0] == "rm":
                raise RuntimeError("No such container")
            return "26.1.5" if args[0] == "version" else ""
        monkeypatch.setattr("app.sandbox.docker", docker)
        for _ in range(2):
            run = manager.start(request)
            await manager.tasks[run["id"]]
            assert store.run(run["id"])["status"] == "failed"
            assert not manager.poisoned_workspaces
            assert not store.needs_cleanup(run["id"])
            errors = [e["data"]["message"] for e in store.events(run["id"]) if e["type"] == "error"]
            assert any("make sandbox-build" in message and "SANDBOX_IMAGE" in message for message in errors)
        assert calls == ["version", "run", "rm"] * 2
        await manager.shutdown()
    asyncio.run(scenario())


@pytest.mark.parametrize("version", ["", "   "])
def test_empty_server_version_preflight_allows_retry(tmp_path, monkeypatch, version):
    async def scenario():
        manager, store, _, request = setup(tmp_path, [[message()]], sandbox=Sandbox, checkpoints=False)
        available = False
        calls = []
        async def docker(*args, **kwargs):
            calls.append(args[0])
            return ("26.1.5" if available else version) if args[0] == "version" else ""
        monkeypatch.setattr("app.sandbox.docker", docker)
        try:
            failed = manager.start(request)
            await manager.tasks[failed["id"]]
            assert store.run(failed["id"])["status"] == "failed"
            assert calls == ["version"]
            assert not manager.poisoned_workspaces
            assert not store.needs_cleanup(failed["id"])
            available = True
            retry = manager.start(request)
            await manager.tasks[retry["id"]]
            assert store.run(retry["id"])["status"] == "completed"
        finally:
            await manager.shutdown()
    asyncio.run(scenario())


def test_preflight_reports_why_an_old_docker_cli_cannot_reach_the_daemon(tmp_path, monkeypatch):
    # Docker CLI < 28.1 prints daemon errors for `info --format` but exits 0.
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    fake = bin_dir / "docker"
    fake.write_text(
        "#!/bin/sh\n"
        "echo 'permission denied while trying to connect to the Docker daemon socket' >&2\n"
        "[ \"$1\" = info ] && exit 0\n"
        "exit 1\n"
    )
    fake.chmod(0o755)
    monkeypatch.setenv("PATH", f"{bin_dir}:{os.environ['PATH']}")

    async def scenario():
        manager, store, _, request = setup(tmp_path, [[message()]], sandbox=Sandbox, checkpoints=False)
        run = manager.start(request)
        await manager.tasks[run["id"]]
        await manager.shutdown()
        assert store.run(run["id"])["status"] == "failed"
        assert "permission denied while trying to connect" in store.events(run["id"])[-1]["data"]["label"]
    asyncio.run(scenario())
