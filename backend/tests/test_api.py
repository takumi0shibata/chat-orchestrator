
import pytest
from app.agent_runner import RunManager
from app.attachments import open_regular
from app.config import Folder, RuntimeConfig, Settings, Skill
from app.main import create_app
from fastapi.testclient import TestClient
from test_agent import Client, FakeSandbox, message


@pytest.fixture
def app_client(tmp_path):
    work = tmp_path / "work"
    work.mkdir()
    config = tmp_path / "runtime.toml"
    config.write_text(f'[[workspaces]]\nid="work"\nlabel="Work"\npath="{work}"\n')
    settings = Settings(
        _env_file=None,
        runtime_config=config,
        data_dir=tmp_path / "data",
        openai_api_key="test-key",
    )
    client = Client([[message()], [message()]])
    app = create_app(
        settings,
        lambda s, c, st: RunManager(
            s, c, st, client_factory=lambda *_: client, sandbox_factory=FakeSandbox
        ),
    )
    with TestClient(app) as http:
        yield http, work, client


def test_config_no_credentials_and_origins(app_client):
    http, work, _ = app_client
    config = http.get("/api/config").json()
    assert [p["id"] for p in config["providers"]] == ["openai", "azure_openai", "chatgpt"]
    assert config["providers"][2] == dict(id="chatgpt", label="ChatGPT", enabled=False, models=[])
    assert config["providers"][0]["models"][0]["id"] == "gpt-6-sol"
    assert config["providers"][1]["models"] == []
    assert "test-key" not in str(config)
    assert (
        http.post(
            "/api/conversations",
            json={"workspace_id": "work"},
            headers={"Origin": "https://evil.example"},
        ).status_code
        == 403
    )
    assert http.get("/api/config", headers={"Host": "evil.example"}).status_code == 400
    assert (
        http.post("/api/conversations", json={"workspace_id": "other"}).status_code
        == 400
    )
    assert http.get("/api/skills").status_code == 404


def test_conversation_read_api_validates_and_preserves_new_results(app_client):
    http, _, _ = app_client
    store = http.app.state.store
    cid = store.create_conversation("work")["id"]
    other = store.create_conversation("work")["id"]
    first = store.create_run({"conversation_id": cid})["id"]
    path = f"/api/conversations/{cid}/read"
    assert http.post(path, json={"run_id": first}).status_code == 400
    assert http.post(path, json={}).status_code == 422
    store.status(first, "failed", "Failed")
    assert http.get(f"/api/conversations/{cid}").json()["has_unread"]
    assert http.get("/api/conversations").json()[0]["has_unread"]
    assert http.post(f"/api/conversations/{other}/read", json={"run_id": first}).status_code == 400
    assert http.post("/api/conversations/missing/read", json={"run_id": first}).status_code == 404
    assert not http.post(path, json={"run_id": first}).json()["has_unread"]
    second = store.create_run({"conversation_id": cid})["id"]
    store.status(second, "stopped", "Stopped")
    stale = http.post(path, json={"run_id": first}).json()
    assert stale["has_unread"]
    assert stale["latest_finished_run"]["id"] == second
    assert not http.post(path, json={"run_id": second}).json()["has_unread"]


def test_sidebar_sse_route_headers_and_initial_snapshot(app_client, monkeypatch):
    import json
    import app.main as main
    from app.conversation_updates import conversation_snapshots

    # TestClient buffers responses; bound the stream after its first real frame.
    async def first_frame(store):
        stream = conversation_snapshots(store)
        try:
            yield await anext(stream)
        finally:
            await stream.aclose()

    monkeypatch.setattr(main, "conversation_snapshots", first_frame)
    http, _, _ = app_client
    cid = http.app.state.store.create_conversation("work")["id"]
    response = http.get("/api/conversations/events")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    assert response.headers["cache-control"] == "no-cache"
    assert response.headers["x-accel-buffering"] == "no"
    assert json.loads(response.text.split("data: ", 1)[1])[0]["id"] == cid
    assert not http.app.state.store.conversation_updates._listeners
    assert http.get("/api/conversations/events", headers={"Origin": "https://evil.example"}).status_code == 403


def test_chatgpt_debug_probe_is_not_a_product_endpoint(app_client):
    http, _, _ = app_client
    assert http.post("/api/auth/chatgpt/test", json={"model": "gpt-6-luna"}).status_code == 404


def test_chatgpt_title_selection_survives_disconnection_without_api_billing_fallback(app_client):
    http, _, _ = app_client
    manager = http.app.state.manager
    manager.store.update_settings(title_provider="chatgpt", title_model="gpt-6-luna")
    assert not manager.chatgpt_auth.enabled
    assert http.get("/api/settings").json()["title_provider"] == "chatgpt"


def test_missing_project_folder_is_reported_before_files_and_runs(app_client):
    http, work, _ = app_client
    cid = http.post("/api/conversations", json={"workspace_id": "work"}).json()["id"]
    work.rename(work.with_name("work-moved"))
    message = (
        f"The folder for Work ({work.resolve()}) can't be found. It may have been moved, renamed, "
        "or be on a disconnected drive. Put it back, or update its path in runtime.toml and restart the backend."
    )
    files = http.get(f"/api/conversations/{cid}/files")
    assert files.status_code == 400 and files.json()["detail"] == message
    run = http.post("/api/runs", json={"conversation_id": cid, "input": "hello"})
    assert run.status_code == 400 and run.json()["detail"] == message
    assert http.get(f"/api/conversations/{cid}").json()["runs"] == []


def test_run_events_replay_delete_preserves_original(app_client):
    http, work, _ = app_client
    original = work / "original.txt"
    original.write_text("original")
    cid = http.post("/api/conversations", json={"workspace_id": "work"}).json()["id"]
    r = http.post("/api/runs", json={"conversation_id": cid, "input": "hello"}).json()
    assert r["request"]["model"] == "gpt-6.1-sol"
    first = http.get(f"/api/runs/{r['id']}/events").text.strip().splitlines()
    import json

    events = [json.loads(x) for x in first if x.strip()]
    assert events[-1]["data"]["status"] == "completed"
    after = events[1]["seq"]
    replay = (
        http.get(f"/api/runs/{r['id']}/events?after={after}").text.strip().splitlines()
    )
    assert [json.loads(x) for x in replay] == events[2:]
    assert (
        http.get(f"/api/conversations/{cid}").json()["runs"][0]["status"] == "completed"
    )
    assert http.delete(f"/api/conversations/{cid}").status_code == 200
    assert original.read_text() == "original"


def test_files_boundaries_and_upload(app_client):
    http, work, _ = app_client
    cid = http.post("/api/conversations", json={"workspace_id": "work"}).json()["id"]
    for i in range(200):
        (work / f"{i}.txt").write_text("test")
    secret = work.parent / "secret"
    secret.write_text("private")
    (work / "escape").symlink_to(secret)
    assert len(http.get(f"/api/conversations/{cid}/files").json()) == 200
    for path in ("../secret", str(secret), "escape"):
        assert (
            http.get(
                f"/api/conversations/{cid}/download", params={"path": path}
            ).status_code
            == 400
        )
    assert (
        http.get(f"/api/conversations/{cid}/download", params={"path": "0.txt"}).content
        == b"test"
    )
    result = http.post(
        "/api/attachments",
        data={"conversation_id": cid},
        files={"files": ("../x.txt", b"abc", "text/plain")},
    ).json()[0]
    assert result["name"] == "x.txt"
    another = http.post("/api/conversations", json={"workspace_id": "work"}).json()[
        "id"
    ]
    assert (
        http.post(
            "/api/runs",
            json={
                "conversation_id": another,
                "input": "x",
                "attachment_ids": [result["id"]],
            },
        ).status_code
        == 404
    )
    assert (
        http.post(
            "/api/runs",
            json={
                "conversation_id": cid,
                "input": "x",
                "attachment_ids": [result["id"]],
                "direct_attachment_ids": [result["id"]],
            },
        ).status_code
        == 400
    )


def test_skills_and_overlap(tmp_path):
    skill = tmp_path / "skill"
    skill.mkdir()
    (skill / "SKILL.md").write_text(
        "---\nname: analyze\ndescription: Analyze CSV\n---\nRead instructions."
    )
    parsed = Skill(id="csv", label="CSV", path=skill)
    assert parsed.name == "analyze"
    with pytest.raises(ValueError):
        RuntimeConfig(
            workspaces=[
                Folder(id="a", label="A", path=tmp_path),
                Folder(id="b", label="B", path=skill),
            ]
        )


def test_open_regular_rejects_symlink_parent(tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "file").write_text("private")
    root = tmp_path / "root"
    root.mkdir()
    (root / "link").symlink_to(outside, target_is_directory=True)
    with pytest.raises(OSError):
        open_regular(root, "link/file")


def test_sdk_azure_base_url_and_proxy():
    from app.openai_client import build_openai_client

    s = Settings(
        _env_file=None,
        azure_openai_endpoint="https://example.openai.azure.com/",
        http_proxy=None,
        https_proxy=None,
        all_proxy=None,
    )
    client = build_openai_client(
        settings=s, api_key="test", base_url=s.azure_openai_base_url
    )
    assert str(client.base_url) == "https://example.openai.azure.com/openai/v1/"
    import asyncio

    asyncio.run(client.close())
    s.azure_openai_endpoint = "https://example.openai.azure.com/openai/v1/"
    assert s.azure_openai_base_url == "https://example.openai.azure.com/openai/v1"


def test_upload_limits_and_signature(tmp_path):
    from app.attachments import direct_input

    pdf = tmp_path / "file.pdf"
    pdf.write_bytes(b"not a PDF")
    with pytest.raises(ValueError, match="signature"):
        direct_input(dict(path=str(pdf), size=9, name="file.pdf"))
    pdf.write_bytes(b"%PDF-1.7\n")
    assert (
        direct_input(dict(path=str(pdf), size=9, name="file.pdf"))["type"]
        == "input_file"
    )
    with pytest.raises(ValueError, match="20 MiB"):
        direct_input(dict(path=str(pdf), size=21 * 1024 * 1024, name="file.pdf"))


@pytest.mark.parametrize("suffix,content", [
    (".pdf", b"%PDF-1.4\n"),
    (".png", b"\x89PNG\r\n\x1a\n"),
    (".jpg", b"\xff\xd8\xff"),
    (".jpeg", b"\xff\xd8\xff"),
    (".webp", b"RIFF0000WEBP"),
])
def test_long_attachment_names_keep_direct_input_extension(app_client, suffix, content):
    from app.attachments import direct_input

    http, _, _ = app_client
    store = http.app.state.store
    cid = store.create_conversation("work")["id"]
    response = http.post(
        "/api/attachments", data={"conversation_id": cid},
        files=[("files", ("p" * 198 + suffix, content, "application/octet-stream"))],
    )
    assert response.status_code == 200
    uploaded = response.json()[0]
    assert len(uploaded["name"]) == 200 and uploaded["name"].endswith(suffix)
    attachment = store.attachment(uploaded["id"], cid)
    assert direct_input(attachment)["type"] == ("input_file" if suffix == ".pdf" else "input_image")
    download = http.get(f"/api/conversations/{cid}/attachments/{uploaded['id']}")
    assert download.status_code == 200 and download.content == content


@pytest.mark.parametrize("filename", [
    "町内会の秋祭りのお知らせと当番表_" * 6 + ".pdf",
    "町内会の秋祭りのお知らせと当番表_" * 15 + ".pdf",
    "🍞🥐☕ morning bakery receipt 🍞🥐☕ " * 8 + ".jpg",
])
def test_long_multibyte_attachment_names_fit_filesystem_limit(app_client, filename):
    http, _, _ = app_client
    cid = http.app.state.store.create_conversation("work")["id"]
    response = http.post(
        "/api/attachments", data={"conversation_id": cid},
        files=[("files", (filename, b"data", "application/octet-stream"))],
    )
    assert response.status_code == 200
    uploaded = response.json()[0]
    assert len(uploaded["name"].encode()) <= 200
    assert uploaded["name"].endswith(filename[-4:]) and filename.startswith(uploaded["name"][:-4])
    download = http.get(f"/api/conversations/{cid}/attachments/{uploaded['id']}")
    assert download.status_code == 200 and download.content == b"data"


@pytest.mark.parametrize("suffix", [".tar.gz", ".backup.zip", ".min.js", ".pdf"])
def test_long_attachment_names_keep_double_extension(app_client, suffix):
    http, _, _ = app_client
    cid = http.app.state.store.create_conversation("work")["id"]
    response = http.post(
        "/api/attachments", data={"conversation_id": cid},
        files=[("files", ("notes. draft" + "p" * 280 + suffix, b"data", "application/octet-stream"))],
    )
    assert response.status_code == 200
    name = response.json()[0]["name"]
    assert len(name) == 200 and name.endswith("p" + suffix)


def test_search_and_pin_api(app_client):
    http, _, _ = app_client
    c = http.post("/api/conversations", json={"workspace_id": "work"}).json()
    assert c["pinned"] is False
    result = http.patch(f"/api/conversations/{c['id']}", json={"pinned": True})
    assert result.status_code == 200
    assert result.json()["pinned"] is True
    assert result.json()["updated_at"] == c["updated_at"]
    assert "context" not in result.json()
    assert http.get("/api/conversations", params={"q": "New chat"}).json()[0]["id"] == c["id"]
    assert http.get("/api/conversations?q=missing").json() == []
    assert http.patch("/api/conversations/missing", json={"pinned": True}).status_code == 404
    assert http.patch(f"/api/conversations/{c['id']}", json={"unknown": True}).status_code == 422


def test_settings_and_monthly_cost_api(app_client):
    http, _, _ = app_client
    settings = http.get("/api/settings").json()
    assert settings == {
        "title_provider": "openai",
        "title_model": "gpt-6-luna",
        "theme_color": "#25262A",
        "default_provider": None,
        "default_model": None,
        "default_effort": None,
        "default_web_search": False,
        "monthly_budget_usd": None,
    }
    updated = http.patch("/api/settings", json={"theme_color": "#abcdef"})
    assert updated.status_code == 200
    assert updated.json()["theme_color"] == "#ABCDEF"
    assert http.patch("/api/settings", json={"theme_color": "red"}).status_code == 422
    assert http.patch("/api/settings", json={"title_model": "gpt-5.6-sol"}).status_code == 400
    assert http.patch(
        "/api/settings",
        json={"title_provider": "openai", "title_model": "missing"},
    ).status_code == 400
    costs = http.get("/api/costs/monthly").json()
    assert costs["currency"] == "USD" and costs["estimated"] is True
    assert costs["exclusions"] == ["tool_fees", "chatgpt_plan_usage"]
    assert costs["months"][0]["usd"] == 0
    dashboard = http.get("/api/usage/dashboard", params={"tz": "Asia/Tokyo"}).json()
    assert dashboard["timezone"] == "Asia/Tokyo" and dashboard["month_timezone"] == "UTC"
    assert dashboard["exclusions"] == ["tool_fees", "chatgpt_plan_usage"]
    assert dashboard["totals"]["input_tokens"] == 0 and dashboard["days"] == []
    assert http.get("/api/usage/dashboard").json()["timezone"] == "UTC"
    for zone in ["Mars/Olympus", "../etc/passwd"]:
        assert http.get("/api/usage/dashboard", params={"tz": zone}).status_code == 400


@pytest.mark.parametrize("filename", ["結果.docx", "結果.md", "結果 (最終).docx"])
def test_japanese_artifact_download(app_client, filename):
    from urllib.parse import quote
    http, work, _ = app_client
    cid = http.post("/api/conversations", json={"workspace_id": "work"}).json()["id"]
    (work / "reviews").mkdir()
    path = f"reviews/{filename}"
    (work / path).write_bytes(b"artifact")
    response = http.get(f"/api/conversations/{cid}/download?path={quote(path, safe='')}")
    assert response.status_code == 200
    assert response.content == b"artifact"
    assert "attachment" in response.headers["content-disposition"]
    assert quote(filename) in response.headers["content-disposition"]


def test_changes_diff_and_revert_conflict_api(app_client):
    http, work, _ = app_client
    target = work / "a.txt"
    target.write_text("before\n")
    cid = http.post("/api/conversations", json={"workspace_id": "work"}).json()["id"]
    run = http.post("/api/runs", json={"conversation_id": cid, "input": "x", "provider": "openai", "model": "gpt-5.6-sol"}).json()
    events = "".join(http.get(f"/api/runs/{run['id']}/events").iter_text())
    assert '"checkpoint"' in events
    assert http.get(f"/api/runs/{run['id']}/changes").json()["files"] == []
    assert http.get(f"/api/runs/{run['id']}/diff", params={"path": "../x"}).status_code == 400
    # Edits after the run conflict only when they touch files the run changed.
    target.write_text("user\n")
    assert http.post(f"/api/runs/{run['id']}/revert", json={}).json() == {"restored": [], "overwritten": []}
    assert target.read_text() == "user\n"


def test_size_excluded_file_has_no_diff_and_is_untouched_by_forced_undo(app_client):
    http, work, _ = app_client
    manager, store = http.app.state.manager, http.app.state.store
    manager.checkpoints.max_file_bytes = 4
    cp = manager.checkpoints
    cid = store.create_conversation("work")["id"]
    rid = store.create_run({"conversation_id": cid})["id"]
    report, normal = work / "report.txt", work / "normal.txt"
    report.write_text("too large")
    normal.write_text("old")
    cp.snapshot_run(work, rid, "before")
    report.write_text("new")
    normal.write_text("new")
    cp.snapshot_run(work, rid, "after")
    store.status(rid, "completed", "Finished")
    changes = http.get(f"/api/runs/{rid}/changes").json()
    assert changes["skipped_count"] == 1 and changes["undo_available"]
    assert [f["path"] for f in changes["files"]] == ["normal.txt"]
    assert http.get(f"/api/runs/{rid}/diff", params={"path": "report.txt"}).status_code == 400
    report.write_text("later user edit")
    response = http.post(f"/api/runs/{rid}/revert", json={"force": True})
    assert response.status_code == 200 and response.json()["restored"] == ["normal.txt"]
    assert report.read_text() == "later user edit"
    assert normal.read_text() == "old"


def test_runs_include_attachment_names_and_files(app_client):
    http, _, _ = app_client
    cid = http.post("/api/conversations", json={"workspace_id": "work"}).json()["id"]
    uploaded = http.post(
        "/api/attachments",
        data={"conversation_id": cid},
        files=[("files", ("報告書 v2.pdf", b"%PDF-1.4 test", "application/pdf")),
               ("files", ("data.csv", b"a,b\n1,2\n", "text/csv"))],
    ).json()
    ids = [a["id"] for a in uploaded]
    run = http.post("/api/runs", json={
        "conversation_id": cid, "input": "x", "attachment_ids": ids,
        "direct_attachment_ids": [ids[0]],
    }).json()
    assert [(a["name"], a["size"], a["direct"]) for a in run["attachments"]] == [
        ("報告書 v2.pdf", 13, True), ("data.csv", 8, False),
    ]
    http.get(f"/api/runs/{run['id']}/events")
    runs = http.get(f"/api/conversations/{cid}").json()["runs"]
    assert [a["name"] for a in runs[0]["attachments"]] == ["報告書 v2.pdf", "data.csv"]
    response = http.get(f"/api/conversations/{cid}/attachments/{ids[1]}")
    assert response.content == b"a,b\n1,2\n"
    assert "attachment;" in response.headers["content-disposition"]
    other = http.post("/api/conversations", json={"workspace_id": "work"}).json()["id"]
    assert http.get(f"/api/conversations/{other}/attachments/{ids[1]}").status_code == 404


def test_new_chat_defaults_and_budget_settings(app_client):
    http, _, _ = app_client
    saved = http.patch("/api/settings", json={
        "default_provider": "openai", "default_model": "gpt-6-luna",
        "default_effort": "high", "default_web_search": True, "monthly_budget_usd": 25.5,
    }).json()
    assert (saved["default_model"], saved["default_effort"], saved["default_web_search"]) == ("gpt-6-luna", "high", True)
    assert saved["monthly_budget_usd"] == 25.5
    # Unrelated updates keep the saved defaults.
    assert http.patch("/api/settings", json={"theme_color": "#112233"}).json()["default_model"] == "gpt-6-luna"
    # Model, provider and effort are validated together.
    assert http.patch("/api/settings", json={"default_model": "gpt-6-luna"}).status_code == 400
    assert http.patch("/api/settings", json={
        "default_provider": "openai", "default_model": "missing", "default_effort": "medium",
    }).status_code == 400
    assert http.patch("/api/settings", json={
        "default_provider": "openai", "default_model": "gpt-6.1-sol", "default_effort": "none",
    }).status_code == 400
    assert http.patch("/api/settings", json={"monthly_budget_usd": -1}).status_code == 422
    cleared = http.patch("/api/settings", json={"monthly_budget_usd": 0, "reset_default_model": True}).json()
    assert cleared["monthly_budget_usd"] is None and cleared["default_model"] is None
    assert cleared["default_web_search"] is True
    restored = http.get("/api/settings").json()
    assert restored["default_effort"] is None


def test_storage_usage_and_cleanup(app_client, tmp_path):
    http, work, _ = app_client
    (work / "a.txt").write_text("one\n")
    cid = http.post("/api/conversations", json={"workspace_id": "work"}).json()["id"]
    gone = http.post("/api/conversations", json={"workspace_id": "work"}).json()["id"]
    for conversation in (cid, gone):
        http.post("/api/attachments", data={"conversation_id": conversation},
                  files={"files": ("note.txt", b"x" * 100, "text/plain")})
    run = http.post("/api/runs", json={"conversation_id": cid, "input": "x"}).json()
    "".join(http.get(f"/api/runs/{run['id']}/events").iter_text())
    assert http.delete(f"/api/conversations/{gone}").status_code == 200

    sample = tmp_path / "sample.txt"
    sample.write_bytes(b"x" * 100)
    on_disk = sample.stat().st_blocks * 512

    usage = http.get("/api/storage").json()
    assert usage["checkpoints"]["runs"] == 1 and usage["checkpoints"]["bytes"] > 0
    assert usage["checkpoints"]["oldest"] == run["created_at"]
    assert usage["attachments"]["orphaned_conversations"] == 1
    assert usage["attachments"]["orphaned_bytes"] == on_disk
    assert usage["database"]["bytes"] > 0

    # Recent checkpoints survive a 30-day cleanup; a 0-day cleanup removes them.
    assert http.post("/api/storage/checkpoints/prune", json={"older_than_days": 30}).json()["removed_runs"] == 0
    assert http.get(f"/api/runs/{run['id']}/changes").json()["available"] is True
    pruned = http.post("/api/storage/checkpoints/prune", json={"older_than_days": 0}).json()
    assert pruned["removed_runs"] == 1 and pruned["usage"]["checkpoints"]["runs"] == 0
    assert http.get(f"/api/runs/{run['id']}/changes").json()["available"] is False
    assert http.post("/api/storage/checkpoints/prune", json={"older_than_days": -1}).status_code == 422

    freed = http.post("/api/storage/attachments/prune-orphans").json()
    assert freed["freed_bytes"] == on_disk
    assert freed["usage"]["attachments"]["orphaned_conversations"] == 0
    # The live conversation's attachment is kept.
    assert freed["usage"]["attachments"]["bytes"] == on_disk


def test_storage_reports_disk_space_of_small_checkpoint_objects(app_client, tmp_path):
    http, work, _ = app_client
    for i in range(200):
        (work / f"{i}.txt").write_text(str(i))
    cid = http.post("/api/conversations", json={"workspace_id": "work"}).json()["id"]
    run = http.post("/api/runs", json={"conversation_id": cid, "input": "x"}).json()
    "".join(http.get(f"/api/runs/{run['id']}/events").iter_text())
    sample = tmp_path / "sample.txt"
    sample.write_text("0")
    # Each file's content is stored as its own object file, which fills at least one block.
    assert http.get("/api/storage").json()["checkpoints"]["bytes"] >= 200 * sample.stat().st_blocks * 512


def test_storage_ignores_empty_attachment_folders_of_deleted_chats(app_client):
    http, _, _ = app_client
    cid = http.post("/api/conversations", json={"workspace_id": "work"}).json()["id"]
    # Every sandbox mounts the chat's attachment folder, even with no uploads.
    (http.app.state.store.root / "attachments" / cid).mkdir(parents=True)
    assert http.delete(f"/api/conversations/{cid}").status_code == 200

    attachments = http.get("/api/storage").json()["attachments"]
    assert attachments["orphaned_conversations"] == 0
    assert attachments["orphaned_bytes"] == 0


def test_file_listing_has_no_gitignore_decoration(app_client):
    http, work, _ = app_client
    (work / ".gitignore").write_text("generated/\n")
    (work / "generated").mkdir()
    (work / "generated/out.log").write_text("content")
    cid = http.post("/api/conversations", json={"workspace_id": "work"}).json()["id"]
    response = http.get(f"/api/conversations/{cid}/files")
    assert response.status_code == 200
    assert {e["name"]: set(e) for e in response.json()} == {
        name: {"name", "path", "directory", "size"} for name in (".gitignore", "generated")
    }


def test_workspace_download_disables_mime_sniffing(app_client):
    http, work, _ = app_client
    (work / "page.html").write_text("<script>alert(1)</script>")
    cid = http.post("/api/conversations", json={"workspace_id": "work"}).json()["id"]
    response = http.get(f"/api/conversations/{cid}/download", params={"path": "page.html"})
    assert response.status_code == 200
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["content-disposition"].startswith("attachment;")


def test_not_found_errors_do_not_add_python_quotes(app_client):
    http, _, _ = app_client
    response = http.get('/api/runs/missing')
    assert response.status_code == 404
    assert response.json()['detail'] == 'Run not found'


def test_validation_errors_explain_field_without_echoing_input(app_client):
    http, _, _ = app_client
    response = http.post('/api/runs', json={'conversation_id': 'missing', 'input': 'x' * 1_000_001})
    assert response.status_code == 422
    detail = response.json()['detail'][0]
    assert detail['loc'] == ['body', 'input']
    assert '1000000' in detail['msg']
    assert 'input' not in detail
    assert len(response.content) < 1000
