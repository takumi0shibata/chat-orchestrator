import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { App, ContextRing, RunView, budgetStatus, newChatSelection } from "./App";
import type { AgentEvent, Run } from "./types";
import { usageDashboard } from "./test/usageDashboard";

const MODEL_PICKER = { name: "Model and reasoning effort" };

/** Opens the model list through the model name in the combined model and effort panel. */
function openModelList() {
  const trigger = screen.getByRole("button", MODEL_PICKER);
  if (trigger.getAttribute("aria-expanded") !== "true") fireEvent.click(trigger);
  fireEvent.click(screen.getByTitle("Change model"));
  return screen.getByRole("listbox", { name: "Model" });
}

vi.mock("./components/HostTerminalPanel", () => ({
  HostTerminalPanel: ({ currentWorkspacePath, visible }: { currentWorkspacePath: string; visible: boolean }) =>
    <div data-testid="host-terminal-mock" data-visible={visible}>{currentWorkspacePath}</div>,
}));

const run: Run = {
  id: "r",
  conversation_id: "c",
  status: "completed",
  created_at: "2026-09-17T00:00:00Z",
  updated_at: "2026-09-17T00:00:05Z",
  request: {
    conversation_id: "c",
    provider: "openai",
    model: "gpt-5.6-sol",
    reasoning_effort: "medium",
    input: "ファイルを編集",
    attachment_ids: [],
    direct_attachment_ids: [],
    skill_ids: [],
    resource_ids: [],
    mcp_ids: [],
    web_search: false,
  },
};
const event = (
  seq: number,
  type: string,
  data: Record<string, unknown>,
): AgentEvent => ({
  run_id: "r",
  seq,
  type,
  data,
  created_at: "2026-09-17T00:00:00Z",
});

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

it("opens the guild from the sidebar and returns to the project's chat with its draft", async () => {
  localStorage.setItem("workspace-conversation", "c");
  const conversation = { id: "c", workspace_id: "w", title: "Research chat", updated_at: run.updated_at };
  const project = {
    id: "w", label: "Research", summary: "比較実験が完了", next_action: "結果を確認", status: "unknown",
    tasks: [], documents: [], activity: [], updated_at: null, synced_at: run.updated_at,
    fingerprint: "test", warnings: [], error: null,
  };
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url === "/api/config") return new Response(JSON.stringify({
      providers: [], workspaces: [{ id: "w", label: "Research", path: "/research" }], skills: [], resources: [], mcp_servers: [],
    }));
    if (url === "/api/settings") return new Response(JSON.stringify({ title_provider: "openai", title_model: "gpt-6-luna", theme_color: "#25262A" }));
    if (url === "/api/conversations") return new Response(JSON.stringify([conversation]));
    if (url === "/api/conversations/c") return new Response(JSON.stringify({ ...conversation, runs: [] }));
    if (url === "/api/guild") return new Response(JSON.stringify({ synced_at: run.updated_at, projects: [project] }));
    return new Response(JSON.stringify([]));
  });
  render(<App />);
  const message = await screen.findByRole("textbox", { name: "Message" });
  fireEvent.change(message, { target: { value: "途中の依頼" } });
  fireEvent.click(screen.getByRole("button", { name: "Guild Board" }));
  const card = await screen.findByRole("button", { name: "Open quest log for Research" });
  expect(screen.queryByRole("button", { name: /files panel/ })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Settings" })).not.toHaveAttribute("aria-current");
  expect(fetch.mock.calls.some(([url]) => url === "/api/guild/sync")).toBe(false);
  fireEvent.click(card);
  fireEvent.click(screen.getByRole("button", { name: "Open project chat" }));
  expect(await screen.findByRole("textbox", { name: "Message" })).toHaveValue("途中の依頼");
  expect(screen.getByRole("heading", { name: "Research chat" })).toBeInTheDocument();
});

it("drafts audit decisions into the project's chat with the audit Skill and starts audits in a new chat", async () => {
  localStorage.setItem("workspace-conversation", "c");
  const conversation = { id: "c", workspace_id: "w", title: "Research chat", updated_at: run.updated_at };
  const fresh = { id: "n", workspace_id: "w", title: "New chat", updated_at: "2026-09-18T00:00:00Z" };
  let created = false;
  const finding = {
    id: "F-001", title: "README と Makefile の不一致", line: 3, status: "open", severity: "major", relation: "README ↔ 実態",
    verdict: "矛盾", verified: "", found: "", decision: "", resolved: "", options: ["READMEを直す"], evidence: [],
  };
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    if (url === "/api/config") return new Response(JSON.stringify({
      providers: [], workspaces: [{ id: "w", label: "Research", path: "/research" }], resources: [], mcp_servers: [],
      skills: [{ id: "project-audit", label: "Project Audit", name: "project-audit", description: "Audit" }],
    }));
    if (url === "/api/settings") return new Response(JSON.stringify({ title_provider: "openai", title_model: "gpt-6-luna", theme_color: "#25262A" }));
    if (url === "/api/conversations" && init?.method === "POST") { created = true; return new Response(JSON.stringify(fresh)); }
    if (url === "/api/conversations") return new Response(JSON.stringify(created ? [fresh, conversation] : [conversation]));
    if (url === "/api/conversations/c") return new Response(JSON.stringify({ ...conversation, runs: [] }));
    if (url === "/api/conversations/n") return new Response(JSON.stringify({ ...fresh, runs: [] }));
    if (url === "/api/workspaces/w/audit") return new Response(JSON.stringify({
      project_id: "w", exists: true, charter: { path: "charter.md", content: "# Charter", updated_at: run.updated_at },
      findings_document: { path: "findings.md", updated_at: run.updated_at }, findings: [finding], reports: [],
      reports_truncated: false, warnings: [], errors: [],
    }));
    return new Response(JSON.stringify([]));
  });
  render(<App />);
  const message = await screen.findByRole("textbox", { name: "Message" });
  fireEvent.change(message, { target: { value: "途中の依頼" } });
  fireEvent.click(screen.getByRole("button", { name: "Audit Research" }));
  expect(screen.getByRole("button", { name: "Audit Research" })).toHaveAttribute("aria-current", "page");
  expect(await screen.findByText(/Decisions are drafted into “Research chat”/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Open F-001 README と Makefile の不一致" }));
  fireEvent.click(screen.getByRole("button", { name: "READMEを直す" }));
  fireEvent.click(await screen.findByRole("button", { name: /Open chat/ }));
  const draft = await screen.findByRole("textbox", { name: "Message" });
  expect(draft).toHaveValue(`途中の依頼\n\nDecision for F-001 ("README と Makefile の不一致"): proceed with "READMEを直す". Update decision and status in findings.md. Do not make fixes yet.`);
  expect(screen.getByText("Project Audit")).toBeInTheDocument();
  expect(fetch.mock.calls.some(([url, init]) => String(url).startsWith("/api/runs") && init?.method === "POST")).toBe(false);

  fireEvent.click(screen.getByRole("button", { name: "Audit Research" }));
  fireEvent.click(await screen.findByRole("button", { name: "Run audit" }));
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(
    "Audit this project according to its charter. During the audit, do not modify files outside .chat-orchestrator/audit/.",
  ));
  expect(fetch.mock.calls.filter(([url, init]) => url === "/api/conversations" && init?.method === "POST")).toHaveLength(1);
  expect(screen.getByText("Project Audit")).toBeInTheDocument();
});

it.each([false, true])("shows Azure connection labels and filters a bound chat: %s", async (bound) => {
  localStorage.setItem("workspace-conversation", "c");
  const azureModels = [
    { id: "old-luna", model: "gpt-5.6-luna", label: "GPT-5.6 Luna", efforts: ["medium"], connection_id: "default", connection_label: "既存Azure", deployment: "shared-name" },
    { id: "old-astra", model: "gpt-6-astra", label: "GPT-6 Astra", efforts: ["medium"], connection_id: "default", connection_label: "既存Azure", deployment: "old-astra-actual" },
    { id: "new-sol", model: "gpt-6-sol", label: "GPT-6 Sol", efforts: ["medium"], connection_id: "new", connection_label: "新リージョン", deployment: "shared-name" },
    { id: "new-luna", model: "gpt-6-luna", label: "GPT-6 Luna", efforts: ["medium"], connection_id: "new", connection_label: "新リージョン", deployment: "new-luna-actual" },
  ];
  const conversation = { id: "c", workspace_id: "w", title: "Azure chat", updated_at: run.updated_at, azure_connection_id: bound ? "default" : null };
  const previous = { ...run, request: { ...run.request, provider: "azure_openai", model: "old-luna" } };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url === "/api/config") return new Response(JSON.stringify({
      providers: [{ id: "azure_openai", label: "Azure OpenAI", enabled: true, models: azureModels }],
      workspaces: [{ id: "w", label: "Work", path: "/work" }], skills: [], resources: [], mcp_servers: [],
    }));
    if (url === "/api/settings") return new Response(JSON.stringify({ title_provider: "azure_openai", title_model: "new-luna", theme_color: "#25262A" }));
    if (url === "/api/conversations") return new Response(JSON.stringify([conversation]));
    if (url === "/api/conversations/c") return new Response(JSON.stringify({ ...conversation, runs: bound ? [previous] : [] }));
    if (url.includes("/events")) return new Response("");
    if (url === "/api/runs/r") return new Response(JSON.stringify(previous));
    return new Response(JSON.stringify([]));
  });
  render(<App />);
  await screen.findByRole("textbox", { name: "Message" });
  const model = screen.getByRole("button", MODEL_PICKER);
  await waitFor(() => expect(model).toHaveTextContent("GPT-5.6 Luna · 既存Azure"));
  openModelList();
  const options = screen.getAllByRole("option").map((option) => option.textContent);
  // The selected GPT-5.6 Luna is an older Luna, so "More models" opens with it shown.
  expect(options).toEqual(bound
    ? ["GPT-6 Astra · 既存Azure", "GPT-5.6 Luna · 既存Azure"]
    : ["GPT-6 Astra · 既存Azure", "GPT-6 Sol · 新リージョン", "GPT-6 Luna · 新リージョン", "More models1", "GPT-5.6 Luna · 既存Azure"]);
  if (bound) expect(screen.getByText("Start a new chat to use a model from a different connection.")).toBeInTheDocument();
  else expect(screen.queryByText("Start a new chat to use a model from a different connection.")).not.toBeInTheDocument();
  fireEvent.keyDown(screen.getByRole("listbox", { name: "Model" }), { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  const titles = screen.getByRole("combobox", { name: "Title model" }) as HTMLSelectElement;
  expect(titles).toHaveValue("new-luna");
  expect(Array.from(titles.options, (option) => option.value)).toEqual(["old-astra", "new-sol", "new-luna", "old-luna"]);
  expect(titles.selectedOptions[0].textContent).toBe("GPT-6 Luna · 新リージョン · new-luna-actual");
});

describe("Run timeline", () => {
  it.each([
    [{ type: "timeout", timeout_seconds: 60 }, 600, "Command timed out (limit: 60s)"],
    [{ type: "timeout" }, 60, "Command timed out (limit: 60s)"],
    [{ type: "timeout" }, undefined, "Command timed out"],
  ])("shows the applied command timeout, including older events: %j", (outcome, timeoutSeconds, label) => {
    render(<RunView run={{ ...run, status: "failed" }} timeline={[
      event(1, "command", { call_id: "call", index: 0, command: "grep -R pattern .", timeout_seconds: timeoutSeconds }),
      event(2, "command_done", { call_id: "call", index: 0, outcome }),
    ]} onApproval={vi.fn()} />);
    expect(screen.getByText(label)).toBeInTheDocument();
  });

  it("copies the user message and the combined assistant Markdown", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    render(
      <RunView
        run={{
          ...run,
          request: {
            ...run.request,
            input: "Review the attached report",
            attachment_ids: ["attachment-1"],
          },
        }}
        timeline={[
          event(1, "text_delta", { item_id: "first", text: "**Summary**" }),
          event(2, "text_delta", { item_id: "second", text: "`report.md`" }),
        ]}
        onApproval={vi.fn()}
      />,
    );

    const copyMessageButton = screen.getByRole("button", { name: "Copy message" });
    const copyResponseButton = screen.getByRole("button", { name: "Copy response" });
    expect(copyMessageButton).toHaveAttribute("data-tooltip", "Copy message");
    expect(copyResponseButton).toHaveAttribute("data-tooltip", "Copy response");

    fireEvent.click(copyMessageButton);
    await waitFor(() => expect(writeText).toHaveBeenNthCalledWith(1, "Review the attached report"));
    expect(screen.getByRole("button", { name: "Copied" })).toHaveAttribute("data-state", "copied");

    fireEvent.click(copyResponseButton);
    await waitFor(() => expect(writeText).toHaveBeenNthCalledWith(2, "**Summary**\n\n`report.md`"));
  });

  it("reports a message copy failure", async () => {
    Object.defineProperty(window.navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
    });

    render(<RunView run={run} timeline={[]} onApproval={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
    expect(await screen.findByRole("button", { name: "Copy failed" })).toHaveAttribute("data-state", "failed");
  });

  it("lets the user message take its direction from its own text", () => {
    render(<RunView run={{ ...run, request: { ...run.request, input: "شكراً جزيلاً!" } }} timeline={[]} onApproval={vi.fn()} />);
    expect(screen.getByText("شكراً جزيلاً!")).toHaveAttribute("dir", "auto");
  });

  it("keeps command output, errors and status after completion", () => {
    render(
      <RunView
        run={run}
        timeline={[
          event(1, "command", {
            call_id: "call",
            index: 0,
            command: "python analyze.py",
          }),
          event(2, "command_output", {
            call_id: "call",
            index: 0,
            channel: "stdout",
            text: "200 files analyzed",
          }),
          event(3, "command_done", {
            call_id: "call",
            index: 0,
            elapsed: 2,
            outcome: { type: "exit", exit_code: 0 },
          }),
          event(4, "text_delta", { text: "変更しました" }),
          event(5, "status", {
            status: "completed",
            label: "作業が完了しました",
          }),
        ]}
        onApproval={vi.fn()}
      />,
    );
    expect(screen.queryByText("YOU")).not.toBeInTheDocument();
    expect(screen.getByText("変更しました")).toBeInTheDocument();
    const details = document.querySelector("details");
    expect(details).not.toHaveAttribute("open");
    fireEvent.click(screen.getByText("Worked for 5s"));
    expect(details).toHaveAttribute("open");
    const work = document.querySelector("details.work-group")!;
    expect(work).not.toHaveAttribute("open");
    expect(screen.getByText("Ran commands")).toBeInTheDocument();
    fireEvent.click(work.querySelector("summary")!);
    expect(work).toHaveAttribute("open");
    expect(screen.getByText("200 files analyzed")).toBeInTheDocument();
    expect(document.querySelector(".activity-body")).not.toHaveTextContent("Work completed");
    expect(document.querySelector(".activity-body")).not.toHaveTextContent("2.0s");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Stop" }),
    ).not.toBeInTheDocument();
  });
  it("allows a pending MCP approval and a real stop", async () => {
    const approval = vi.fn().mockResolvedValue(undefined);
    render(
      <RunView
        run={{ ...run, status: "approval_wait" }}
        timeline={[
          event(1, "approval", {
            id: "approval_1",
            name: "search",
            server_label: "papers",
            arguments: "{}",
          }),
        ]}
        onApproval={approval}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));
    await waitFor(() =>
      expect(approval).toHaveBeenCalledWith("approval_1", true),
    );
    expect(screen.queryByRole("button", { name: "Stop" })).not.toBeInTheDocument();
  });

  it("never renders automatic file change notifications", () => {
    const { container } = render(
      <RunView
        run={run}
        timeline={[
          event(1, "artifacts", {
            label: "3 file changes",
            files: [
              { path: "created.md", change: "created" },
              { path: "updated.md", change: "modified" },
              { path: "deleted.md", change: "deleted" },
            ],
          }),
        ]}
        onApproval={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByText("Worked for 5s"));
    expect(container).not.toHaveTextContent("file changes");
    expect(container).not.toHaveTextContent("created.md");
    expect(container.querySelector(".artifact-list")).toBeNull();
  });
});

it("restores selected conversation and replays persistent events on reload", async () => {
  localStorage.setItem("workspace-conversation", "c");
  const config = {
    providers: [
      {
        id: "openai",
        label: "OpenAI",
        enabled: true,
        models: [
          {
            id: "gpt-5.6-sol",
            label: "GPT-5.6 Sol",
            model: "gpt-5.6-sol",
            efforts: ["medium"],
          },
          {
            id: "gpt-5.6-luna",
            label: "GPT-5.6 Luna",
            model: "gpt-5.6-luna",
            efforts: ["low", "medium", "high"],
          },
        ],
      },
    ],
    workspaces: [{ id: "w", label: "Research", path: "/research" }],
    skills: [],
    resources: [],
    mcp_servers: [],
  };
  const conversation = {
    id: "c",
    workspace_id: "w",
    title: "Existing task",
    updated_at: run.updated_at,
  };
  let configCalls = 0;
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes("/events?"))
      return new Response(
        JSON.stringify(event(1, "text_delta", { text: "保存された回答" })) +
          "\n" +
          JSON.stringify(
            event(2, "status", {
              status: "completed",
              label: "作業が完了しました",
            }),
          ) +
          "\n",
      );
    let body: unknown = {};
    if (url === "/api/config") {
      configCalls += 1;
      body = configCalls === 1
        ? config
        : { ...config, skills: [{ id: "academic-writing", label: "academic-writing", name: "academic-writing", description: "Review drafts" }] };
    }
    else if (url === "/api/conversations") body = [conversation];
    else if (url === "/api/conversations/c")
      body = { ...conversation, runs: [run] };
    else if (url.startsWith("/api/conversations/c/files"))
      body = [
        { name: "report.csv", path: "report.csv", directory: false, size: 100 },
      ];
    else if (url === "/api/runs/r") body = run;
    else if (url === "/api/runs") body = run;
    return new Response(JSON.stringify(body));
  });
  render(<App />);
  await screen.findByText("保存された回答");
  expect(screen.queryByText("元ファイルを直接編集")).not.toBeInTheDocument();
  // With history, the composer sits at the bottom without the new-chat greeting.
  expect(screen.queryByRole("heading", { name: "What should we work on?" })).not.toBeInTheDocument();
  expect(document.querySelector("main")).not.toHaveClass("is-new-chat");
  expect(screen.getByRole("textbox", { name: "Message" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Add attachments and tools" }));
  fireEvent.click(await screen.findByRole("button", { name: "academic-writing" }));
  fireEvent.click(screen.getByRole("button", { name: "Web Search" }));
  fireEvent.click(screen.getByRole("button", { name: "Add attachments and tools" }));
  expect(screen.getByRole("button", { name: "Remove academic-writing" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Remove Web Search" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Remove Web Search" }));
  expect(screen.queryByRole("button", { name: "Remove Web Search" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Add attachments and tools" }));
  fireEvent.click(screen.getByRole("button", { name: "Web Search" }));
  const modelSelector = screen.getByRole("button", MODEL_PICKER);
  const modelMenu = openModelList();
  fireEvent.keyDown(modelMenu, { key: "ArrowDown" });
  fireEvent.keyDown(modelMenu, { key: "Enter" });
  expect(modelSelector).toHaveTextContent("GPT-5.6 Luna");
  // Choosing a model returns to the effort view of the still-open panel.
  expect(screen.queryByRole("listbox", { name: "Model" })).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole("slider", { name: "Reasoning effort" }), { target: { value: "2" } });
  expect(modelSelector).toHaveTextContent("High");
  fireEvent.keyDown(screen.getByRole("slider", { name: "Reasoning effort" }), { key: "Escape" });
  expect(screen.queryByRole("dialog", MODEL_PICKER)).not.toBeInTheDocument();
  fireEvent.click(modelSelector);
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole("dialog", MODEL_PICKER)).not.toBeInTheDocument();
  openModelList();
  fireEvent.click(screen.getByRole("option", { name: "GPT-5.6 Sol" }));
  expect(modelSelector).toHaveTextContent("Medium");
  openModelList();
  fireEvent.click(screen.getByRole("option", { name: "GPT-5.6 Luna" }));
  fireEvent.change(screen.getByRole("slider", { name: "Reasoning effort" }), { target: { value: "2" } });
  fireEvent.keyDown(screen.getByRole("slider", { name: "Reasoning effort" }), { key: "Enter" });
  expect(screen.queryByRole("dialog", MODEL_PICKER)).not.toBeInTheDocument();
  const message = screen.getByRole("textbox", { name: "Message" });
  fireEvent.change(message, { target: { value: "Analyze the report" } });
  fireEvent.keyDown(message, { key: "Enter", shiftKey: true });
  expect(fetchMock.mock.calls.filter(([url, options]) => url === "/api/runs" && options?.method === "POST")).toHaveLength(0);
  fireEvent.keyDown(message, { key: "Enter" });
  await waitFor(() => expect(fetchMock.mock.calls.filter(([url, options]) => url === "/api/runs" && options?.method === "POST")).toHaveLength(1));
  const sent = fetchMock.mock.calls.find(([url, options]) => url === "/api/runs" && options?.method === "POST");
  expect(JSON.parse(String(sent?.[1]?.body))).toMatchObject({ model: "gpt-5.6-luna", reasoning_effort: "high", web_search: true, skill_ids: ["academic-writing"], input: "Analyze the report" });
  expect(screen.getByRole("button", { name: /report.csv/ })).toHaveAttribute("draggable", "true");
  expect(screen.getByRole("button", { name: /report.csv/ })).not.toHaveAttribute("href");
});

it.each(["unselected", "cleared"])("keeps configured skills automatic when %s", async (selection) => {
  localStorage.setItem("workspace-conversation", "c");
  const config = {
    providers: [{ id: "openai", label: "OpenAI", enabled: true, models: [{ id: "gpt-5.6-sol", label: "GPT-5.6 Sol", model: "gpt-5.6-sol", efforts: ["medium"] }] }],
    workspaces: [{ id: "w", label: "Work", path: "/work" }],
    skills: [{ id: "academic", label: "Academic review", name: "academic-writing", description: "Review drafts" }],
    resources: [], mcp_servers: [],
  };
  const conversation = { id: "c", workspace_id: "w", title: "Skill task", updated_at: run.updated_at };
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, options) => {
    const url = String(input);
    if (url === "/api/config") return new Response(JSON.stringify(config));
    if (url === "/api/settings") return new Response(JSON.stringify({ title_provider: "openai", title_model: "gpt-5.6-sol", theme_color: "#25262A" }));
    if (url === "/api/conversations") return new Response(JSON.stringify([conversation]));
    if (url === "/api/conversations/c") return new Response(JSON.stringify({ ...conversation, runs: [] }));
    if (url.startsWith("/api/conversations/c/files")) return new Response(JSON.stringify([]));
    if (url === "/api/runs" && options?.method === "POST") return new Response(JSON.stringify(run));
    if (url.includes("/events")) return new Response("");
    if (url === "/api/runs/r") return new Response(JSON.stringify(run));
    return new Response(JSON.stringify({}));
  });
  render(<App />);
  const message = await screen.findByRole("textbox", { name: "Message" });
  await waitFor(() => expect(message).not.toBeDisabled());
  fireEvent.click(screen.getByRole("button", { name: "Add attachments and tools" }));
  const skillButton = await screen.findByRole("button", { name: "Academic review" });
  expect(skillButton).toHaveAttribute("aria-pressed", "false");
  if (selection === "cleared") {
    fireEvent.click(skillButton);
    expect(skillButton).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Remove Academic review" }));
    expect(skillButton).toHaveAttribute("aria-pressed", "false");
  }
  fireEvent.click(screen.getByRole("button", { name: "Add attachments and tools" }));
  expect(screen.queryByRole("button", { name: "Remove Academic review" })).not.toBeInTheDocument();
  fireEvent.change(message, { target: { value: "Review my draft" } });
  fireEvent.keyDown(message, { key: "Enter" });
  await waitFor(() => expect(fetchMock.mock.calls.some(([url, options]) => url === "/api/runs" && options?.method === "POST")).toBe(true));
  const sent = fetchMock.mock.calls.find(([url, options]) => url === "/api/runs" && options?.method === "POST");
  expect(JSON.parse(String(sent?.[1]?.body))).toMatchObject({ input: "Review my draft", skill_ids: [] });
});

it("selects configured skills with an @ mention and sends their ids without the mention text", async () => {
  localStorage.setItem("workspace-conversation", "c");
  const config = {
    providers: [{ id: "openai", label: "OpenAI", enabled: true, models: [{ id: "gpt-5.6-sol", label: "GPT-5.6 Sol", model: "gpt-5.6-sol", efforts: ["medium"] }] }],
    workspaces: [{ id: "w", label: "Research", path: "/research" }],
    skills: [
      { id: "academic", label: "Academic review", name: "academic-writing", description: "Review drafts" },
      { id: "morning", label: "Morning brief", name: "morning-brief", description: "Prepare a brief" },
    ],
    resources: [],
    mcp_servers: [],
  };
  const conversation = { id: "c", workspace_id: "w", title: "Skill task", updated_at: run.updated_at };
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, options) => {
    const url = String(input);
    if (url === "/api/config") return new Response(JSON.stringify(config));
    if (url === "/api/settings") return new Response(JSON.stringify({ title_provider: "openai", title_model: "gpt-5.6-sol", theme_color: "#25262A" }));
    if (url === "/api/conversations") return new Response(JSON.stringify([conversation]));
    if (url === "/api/conversations/c") return new Response(JSON.stringify({ ...conversation, runs: [] }));
    if (url.startsWith("/api/conversations/c/files")) return new Response(JSON.stringify([]));
    if (url === "/api/runs" && options?.method === "POST") return new Response(JSON.stringify(run));
    if (url.includes("/events")) return new Response("");
    if (url === "/api/runs/r") return new Response(JSON.stringify(run));
    return new Response(JSON.stringify({}));
  });

  render(<App />);
  const message = await screen.findByRole("textbox", { name: "Message" });
  await waitFor(() => expect(message).not.toBeDisabled());

  fireEvent.change(message, { target: { value: "@" } });
  fireEvent.keyDown(message, { key: "ArrowDown" });
  expect(screen.getByRole("option", { name: /@morning-brief/ })).toHaveAttribute("aria-selected", "true");
  fireEvent.keyDown(message, { key: "Escape" });
  expect(screen.queryByRole("listbox", { name: "Skills" })).not.toBeInTheDocument();

  fireEvent.change(message, { target: { value: "@acad" } });
  expect(screen.getByRole("listbox", { name: "Skills" })).toBeInTheDocument();
  expect(screen.getByRole("option", { name: /@academic-writing/ })).toHaveAttribute("aria-selected", "true");
  fireEvent.keyDown(message, { key: "Enter" });
  expect(message).toHaveValue("");
  expect(screen.getByRole("button", { name: "Remove Academic review" })).toBeInTheDocument();

  fireEvent.change(message, { target: { value: "@morning-brief" } });
  fireEvent.keyDown(message, { key: " " });
  expect(message).toHaveValue("");
  expect(screen.getByRole("button", { name: "Remove Morning brief" })).toBeInTheDocument();

  fireEvent.change(message, { target: { value: "Prepare today's update" } });
  fireEvent.keyDown(message, { key: "Enter" });
  await waitFor(() => expect(fetchMock.mock.calls.some(([url, options]) => url === "/api/runs" && options?.method === "POST")).toBe(true));
  const sent = fetchMock.mock.calls.find(([url, options]) => url === "/api/runs" && options?.method === "POST");
  expect(JSON.parse(String(sent?.[1]?.body))).toMatchObject({
    input: "Prepare today's update",
    skill_ids: ["academic", "morning"],
  });
});

it("uses the composer button as the only stop control for an active run", async () => {
  localStorage.setItem("workspace-conversation", "c");
  const activeRun = { ...run, status: "model_wait" };
  const conversation = { id: "c", workspace_id: "w", title: "Active task", updated_at: run.updated_at };
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes("/events?")) return new Response("");
    const body = url === "/api/config"
      ? { providers: [{ id: "openai", label: "OpenAI", enabled: true, models: [{ id: "gpt-5.6-sol", label: "GPT-5.6 Sol", model: "gpt-5.6-sol", efforts: ["medium"] }] }], workspaces: [{ id: "w", label: "Research", path: "/research" }], skills: [], resources: [], mcp_servers: [] }
      : url === "/api/conversations" ? [conversation]
      : url === "/api/conversations/c" ? { ...conversation, runs: [activeRun] }
      : url === "/api/runs/r" ? activeRun : [];
    return new Response(JSON.stringify(body));
  });
  const { container } = render(<App />);
  const stop = await screen.findByRole("button", { name: "Stop" });
  expect(screen.getAllByRole("status").some((element) => /^Working for /.test(element.textContent || ""))).toBe(true);
  expect(screen.queryByRole("button", { name: "Send" })).not.toBeInTheDocument();
  fireEvent.dragEnter(container.querySelector(".main")!, {
    dataTransfer: { types: ["Files"], files: [new File(["x"], "x.txt")], items: [] },
  });
  expect(screen.queryByText("Drop files to attach")).not.toBeInTheDocument();
  fireEvent.click(stop);
  await waitFor(() => expect(fetchMock.mock.calls.some(([url, options]) => url === "/api/runs/r/stop" && options?.method === "POST")).toBe(true));
});

it("closes Activity at final-answer start and streams the answer outside it", async () => {
  const initial = [event(1, "round", { number: 1 }), event(2, "text_delta", { item_id: "a", text: "Checking files" })];
  const { container, rerender } = render(<RunView run={{ ...run, status: "model_wait" }} timeline={initial} onApproval={vi.fn()} />);
  const details = container.querySelector("details")!;
  expect(details).toHaveAttribute("open");
  expect(container.querySelector(".activity-label")).not.toHaveClass("activity-shimmer");
  expect(container.querySelector(".activity-message")).toHaveTextContent("Checking files");
  expect(container.querySelector(".answer-block")).toBeNull();
  fireEvent.click(details.querySelector("summary")!);
  expect(details).not.toHaveAttribute("open");

  const continued = [...initial, event(3, "response", { round: 1, continues: true, final_item_ids: [] }),
    event(4, "command", { call_id: "call", index: 0, command: "npm test" })];
  rerender(<RunView run={{ ...run, status: "command_running" }} timeline={continued} onApproval={vi.fn()} />);
  expect(details).not.toHaveAttribute("open");
  const work = container.querySelector("details.work-group")!;
  expect(work).not.toHaveAttribute("open");
  expect(work).toHaveTextContent("Running commands");
  expect(work.querySelector("summary .work-command-preview")).toHaveTextContent("npm test");
  expect(screen.getByText("Running commands")).toHaveClass("activity-shimmer");
  expect(container.querySelector(".activity-label")).not.toHaveClass("activity-shimmer");
  fireEvent.click(details.querySelector("summary")!);
  expect(details).toHaveAttribute("open");

  const beforeAnswer = [...continued, event(5, "command_done", { call_id: "call", index: 0, elapsed: 1, outcome: { type: "exit", exit_code: 0 } }),
    event(6, "round", { number: 2 }), event(7, "message_phase", { item_id: "b", round: 2, phase: "final_answer" })];
  rerender(<RunView run={{ ...run, status: "model_wait" }} timeline={beforeAnswer} onApproval={vi.fn()} />);
  await waitFor(() => expect(details).not.toHaveAttribute("open"));
  expect(container.querySelector(".activity-label")).not.toHaveClass("activity-shimmer");
  expect(screen.getByText("Ran commands")).not.toHaveClass("activity-shimmer");
  expect(work.querySelector(".work-command-preview")).toBeNull();
  expect(container.querySelector(".answer-block")).toBeNull();
  const streaming = [...beforeAnswer, event(8, "text_delta", { item_id: "b", round: 2, text: "**Final" })];
  rerender(<RunView run={{ ...run, status: "model_wait" }} timeline={streaming} onApproval={vi.fn()} />);
  expect(container.querySelectorAll(".answer-block")).toHaveLength(1);
  expect(container.querySelector(".answer-block")).toHaveTextContent("Final");
  expect(container.querySelector(".activity-message")).toHaveTextContent("Checking files");
  fireEvent.click(details.querySelector("summary")!);
  expect(details).toHaveAttribute("open");
  const finished = [...streaming, event(9, "text_delta", { item_id: "b", round: 2, text: " result**" }),
    event(10, "response", { round: 2, final_item_ids: ["b"], continues: false })];
  rerender(<RunView run={run} timeline={finished} onApproval={vi.fn()} />);
  expect(details).toHaveAttribute("open");
  expect(container.querySelector(".answer-block strong")).toHaveTextContent("Final result");
  expect(container.querySelectorAll(".activity-shimmer")).toHaveLength(0);
});

it("highlights only pending categories in a mixed work group", () => {
  const timeline = [
    event(1, "command", { call_id: "done", index: 0, command: "pwd" }),
    event(2, "command_done", { call_id: "done", index: 0 }),
    event(3, "tool", { id: "web", type: "web_search_call" }),
    event(4, "tool", { id: "mcp", type: "mcp_call", name: "lookup" }),
  ];
  const { container, rerender } = render(<RunView run={{ ...run, status: "model_wait" }} timeline={timeline} onApproval={vi.fn()} />);
  expect(screen.getByText("Ran commands")).not.toHaveClass("activity-shimmer");
  expect(screen.getByText("Searching web")).toHaveClass("activity-shimmer");
  expect(screen.getByText("Using external tools")).toHaveClass("activity-shimmer");
  expect(container.querySelector(".activity-body")).toHaveTextContent("Ran commands, Searching web, Using external tools");

  rerender(<RunView run={{ ...run, status: "model_wait" }} timeline={[...timeline,
    event(5, "tool_result", { id: "web", status: "completed" }),
    event(6, "tool_result", { id: "mcp", output: "record" }),
    event(7, "round", { number: 2 }),
  ]} onApproval={vi.fn()} />);
  expect(screen.getByText("Searched web")).not.toHaveClass("activity-shimmer");
  expect(screen.getByText("Used external tools")).not.toHaveClass("activity-shimmer");
  expect(container.querySelector(".activity-label")).not.toHaveClass("activity-shimmer");
});

it("pauses highlights for approval events or approval status and resumes after resolution", () => {
  const timeline = [event(1, "command", { call_id: "call", index: 0, command: "npm test" })];
  const { container, rerender } = render(<RunView run={{ ...run, status: "preparing" }} timeline={[]} onApproval={vi.fn()} />);
  expect(container.querySelector(".activity-label")).not.toHaveClass("activity-shimmer");
  rerender(<RunView run={{ ...run, status: "approval_wait" }} timeline={timeline} onApproval={vi.fn()} />);
  expect(container.querySelectorAll(".activity-shimmer")).toHaveLength(0);
  const waiting = [...timeline, event(2, "approval", { id: "approval", name: "lookup" })];
  rerender(<RunView run={{ ...run, status: "model_wait" }} timeline={waiting} onApproval={vi.fn()} />);
  expect(container.querySelectorAll(".activity-shimmer")).toHaveLength(0);
  rerender(<RunView run={{ ...run, status: "command_running" }} timeline={[...waiting,
    event(3, "approval_resolved", { request_id: "approval" }),
  ]} onApproval={vi.fn()} />);
  expect(container.querySelector(".activity-label")).not.toHaveClass("activity-shimmer");
  expect(screen.getByText("Running commands")).toHaveClass("activity-shimmer");
  expect(screen.getByText("Requested approval")).not.toHaveClass("activity-shimmer");
});

it.each(["completed", "failed", "stopped"])("removes all highlights on %s even with unmatched operations", (status) => {
  const timeline = [event(1, "command", { call_id: "call", index: 0, command: "npm test" }),
    event(2, "tool", { id: "web", type: "web_search_call" })];
  const { container, rerender } = render(<RunView run={{ ...run, status: "command_running" }} timeline={timeline} onApproval={vi.fn()} />);
  expect(container.querySelectorAll(".activity-shimmer")).toHaveLength(2);
  rerender(<RunView run={{ ...run, status }} timeline={timeline} onApproval={vi.fn()} />);
  expect(container.querySelectorAll(".activity-shimmer")).toHaveLength(0);
  expect(container.querySelector(".work-command-preview")).toBeNull();
});

it("previews the latest unfinished command on one line and retains the full command in its tooltip", () => {
  const command = "python -m pytest\n  --verbose\tbackend/tests/test_api.py";
  const timeline = [
    event(1, "command", { call_id: "batch", index: 0, command: "pwd" }),
    event(2, "command", { call_id: "batch", index: 1, command }),
    event(3, "command", { call_id: "other", index: 0, command: "ls" }),
    event(4, "command_done", { call_id: "other", index: 0 }),
  ];
  const { container, rerender } = render(<RunView run={{ ...run, status: "command_running" }} timeline={timeline} onApproval={vi.fn()} />);
  const group = container.querySelector(".work-group")!;
  expect(group).not.toHaveAttribute("open");
  expect(group.querySelector("summary .work-command-preview")).toHaveTextContent("python -m pytest --verbose backend/tests/test_api.py");
  expect(group.querySelector(".work-command-preview")).toHaveAttribute("title", command);
  // Completing a different index must not hide another command from the same call.
  rerender(<RunView run={{ ...run, status: "command_running" }} timeline={[...timeline,
    event(5, "command_done", { call_id: "batch", index: 1 }),
  ]} onApproval={vi.fn()} />);
  expect(group.querySelector(".work-command-preview")).toHaveTextContent("pwd");
  rerender(<RunView run={{ ...run, status: "model_wait" }} timeline={[...timeline,
    event(5, "command_done", { call_id: "batch", index: 1 }),
    event(6, "command_done", { call_id: "batch", index: 0 }),
  ]} onApproval={vi.fn()} />);
  expect(group.querySelector(".work-command-preview")).toBeNull();
  expect(container.querySelectorAll(".activity-shimmer")).toHaveLength(0);
});

it("shows one expandable work line per report interval without process noise", () => {
  const timeline = [event(1, "status", { label: "Preparing" }),
    event(2, "round", { number: 1 }),
    event(3, "text_delta", { item_id: "report", round: 1, text: "Checking the project" }),
    event(4, "response", { round: 1, continues: true, final_item_ids: [] }),
    event(5, "command", { call_id: "one", index: 0, command: "pwd" }),
    event(6, "command_output", { call_id: "one", index: 0, text: "/workspace" }),
    event(7, "command_done", { call_id: "one", index: 0, elapsed: 0.1, outcome: { type: "exit", exit_code: 0 } }),
    event(8, "command", { call_id: "two", index: 0, command: "ls" }),
    event(9, "command_done", { call_id: "two", index: 0, elapsed: 0.1, outcome: { type: "exit", exit_code: 0 } }),
    event(10, "tool", { id: "web", type: "web_search_call" }),
    event(11, "tool_result", { id: "web", type: "web_search_call", status: "completed" }),
    event(12, "text_delta", { item_id: "next", round: 2, text: "Found the files" }),
    event(13, "tool", { id: "mcp", type: "mcp_call", name: "lookup" }),
    event(14, "tool_result", { id: "mcp", type: "mcp_call", output: "record" })];
  const { container } = render(<RunView run={{ ...run, status: "model_wait" }} timeline={timeline} onApproval={vi.fn()} />);
  const history = container.querySelector(".activity-body")!;
  expect(history.querySelectorAll(".activity-message")).toHaveLength(2);
  expect(history.querySelectorAll(".work-group")).toHaveLength(2);
  expect(history).toHaveTextContent("Ran commands, Searched web");
  expect(history).toHaveTextContent("Used external tools");
  for (const noise of ["Preparing", "Model turn", "Response received", "0.1s"]) expect(history).not.toHaveTextContent(noise);
  const first = history.querySelector(".work-group")!;
  fireEvent.click(first.querySelector("summary")!);
  expect(first).toHaveTextContent("$ pwd");
  expect(first).toHaveTextContent("$ ls");
  expect(first).toHaveTextContent("/workspace");
});

it("waits for response IDs when phase is absent, then closes before terminal status", async () => {
  const start = [event(1, "text_delta", { item_id: "final", round: 1, text: "Answer" })];
  const { container, rerender } = render(<RunView run={{ ...run, status: "model_wait" }} timeline={start} onApproval={vi.fn()} />);
  const details = container.querySelector("details.activity")!;
  expect(details).toHaveAttribute("open");
  expect(container.querySelector(".answer-block")).toBeNull();
  rerender(<RunView run={{ ...run, status: "model_wait" }} timeline={[...start,
    event(2, "response", { round: 1, final_item_ids: ["final"], continues: false })]} onApproval={vi.fn()} />);
  await waitFor(() => expect(details).not.toHaveAttribute("open"));
  expect(container.querySelector(".answer-block")).toHaveTextContent("Answer");
});

it("keeps a phased partial answer and visible error if the run fails", async () => {
  const timeline = [event(1, "message_phase", { item_id: "final", round: 1, phase: "final_answer" }),
    event(2, "text_delta", { item_id: "final", round: 1, text: "Partial answer" }),
    event(3, "error", { message: "Cleanup failed" })];
  const { container, rerender } = render(<RunView run={{ ...run, status: "model_wait" }} timeline={timeline} onApproval={vi.fn()} />);
  expect(container.querySelector(".answer-block")).toHaveTextContent("Partial answer");
  rerender(<RunView run={{ ...run, status: "failed" }} timeline={timeline} onApproval={vi.fn()} />);
  await waitFor(() => expect(container.querySelector("details.activity")).toHaveAttribute("open"));
  expect(container.querySelector(".answer-block")).toHaveTextContent("Partial answer");
  expect(screen.getByRole("alert")).toHaveTextContent("Cleanup failed");
});

it("opens Activity when an active run fails and when a stopped run is restored", async () => {
  const timeline = [event(1, "text_delta", { item_id: "a", text: "Checking before failure" })];
  const { container, rerender } = render(<RunView run={{ ...run, status: "model_wait" }} timeline={timeline} onApproval={vi.fn()} />);
  const details = container.querySelector("details")!;
  fireEvent.click(details.querySelector("summary")!);
  expect(details).not.toHaveAttribute("open");

  rerender(<RunView run={{ ...run, status: "failed" }} timeline={timeline} onApproval={vi.fn()} />);
  await waitFor(() => expect(details).toHaveAttribute("open"));
  expect(container.querySelector(".activity-message")).toHaveTextContent("Checking before failure");
  expect(container.querySelector(".answer-block")).toBeNull();

  const restored = render(<RunView run={{ ...run, status: "stopped" }} timeline={timeline} onApproval={vi.fn()} />);
  expect(restored.container.querySelector("details")).toHaveAttribute("open");
});

it("searches with debounce, ignores stale responses, preserves the open chat, and rolls back failed pinning", async () => {
  const c = { id: "c", title: "Current chat", workspace_id: "w", updated_at: run.updated_at, pinned: false };
  const other = { ...c, id: "other", title: "Matched by body" };
  localStorage.setItem("workspace-conversation", "c");
  let finishOld: ((response: Response) => void) | undefined;
  let failPin = false;
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, options) => {
    const url = String(input);
    let body: unknown = {};
    if (url === "/api/config") body = { providers: [], workspaces: [{ id: "w", label: "Work" }], skills: [], resources: [], mcp_servers: [] };
    else if (url === "/api/conversations") body = [c, other];
    else if (url === "/api/conversations?q=old") return new Promise<Response>((resolve) => { finishOld = resolve; });
    else if (url === "/api/conversations?q=new") body = [other];
    else if (url === "/api/conversations/c" && options?.method === "PATCH") {
      if (failPin) return new Response(JSON.stringify({ detail: "Pin failed" }), { status: 500 });
      body = { ...c, pinned: true };
    }
    else if (url === "/api/conversations/c") body = { ...c, runs: [] };
    else if (url.includes("/files")) body = [];
    return new Response(JSON.stringify(body));
  });
  render(<App />);
  await screen.findByRole("button", { name: "Current chat" });
  await screen.findByRole("textbox", { name: "Message" });
  expect(screen.getByRole("heading", { name: "Current chat" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Pin Current chat" }));
  await waitFor(() => expect(screen.getAllByRole("button", { name: "Unpin Current chat" })).toHaveLength(2));
  failPin = true;
  fireEvent.click(screen.getAllByRole("button", { name: "Unpin Current chat" })[0]);
  await screen.findByText(/Pin failed/);
  expect(screen.getAllByRole("button", { name: "Unpin Current chat" })).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  const search = screen.getByRole("searchbox", { name: "Search history" });
  fireEvent.change(search, { target: { value: "old" } });
  expect(fetchMock.mock.calls.some(([url]) => url === "/api/conversations?q=old")).toBe(false);
  await waitFor(() => expect(finishOld).toBeDefined());
  fireEvent.change(search, { target: { value: "new" } });
  await screen.findByRole("button", { name: "Matched by body" });
  finishOld!(new Response(JSON.stringify([c])));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Current chat" })).not.toBeInTheDocument());
  expect(localStorage.getItem("workspace-conversation")).toBe("c");
  expect(screen.getByRole("textbox", { name: "Message" })).toBeInTheDocument();
  fireEvent.change(search, { target: { value: "" } });
  await waitFor(() => expect(screen.getAllByRole("button", { name: "Current chat" })).toHaveLength(2));
  fireEvent.keyDown(search, { key: "Escape" });
  expect(screen.queryByRole("searchbox", { name: "Search history" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Search" })).toBeInTheDocument();
});

it("groups chats by project and creates from the recent or chosen project", async () => {
  const alpha = { id: "a", title: "Alpha chat", workspace_id: "alpha", updated_at: "2026-09-16T00:00:00Z", pinned: false };
  const beta = { id: "b", title: "Beta chat", workspace_id: "beta", updated_at: "2026-09-17T00:00:00Z", pinned: true };
  const created = { id: "new", title: "New chat", workspace_id: "beta", updated_at: "2026-09-18T00:00:00Z", pinned: false };
  localStorage.setItem("workspace-conversation", "b");
  localStorage.setItem("workspace-last-project", "beta");
  const posts: string[] = [];
  let conversations = [alpha, beta];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, options) => {
    const url = String(input);
    if (url === "/api/config") return new Response(JSON.stringify({
      providers: [],
      workspaces: [
        { id: "alpha", label: "Alpha", path: "/alpha" },
        { id: "beta", label: "Beta", path: "/beta" },
      ],
      skills: [], resources: [], mcp_servers: [],
    }));
    if (url === "/api/conversations" && options?.method === "POST") {
      const projectId = JSON.parse(String(options.body)).workspace_id as string;
      posts.push(projectId);
      const next = { ...created, id: `new-${posts.length}`, workspace_id: projectId };
      conversations = [...conversations, next];
      return new Response(JSON.stringify(next));
    }
    if (url === "/api/conversations") return new Response(JSON.stringify(conversations));
    if (url.startsWith("/api/conversations/") && !url.includes("/files")) {
      const id = url.split("/").pop();
      const conversation = conversations.find((item) => item.id === id);
      return new Response(JSON.stringify({ ...conversation, runs: [] }));
    }
    if (url.includes("/files")) return new Response(JSON.stringify([]));
    return new Response(JSON.stringify({}));
  });

  render(<App />);
  const betaToggle = await screen.findByRole("button", { name: "Collapse Beta" });
  const alphaToggle = screen.getByRole("button", { name: "Expand Alpha" });
  expect(betaToggle.querySelector('[data-icon="folder-open"]')).toBeInTheDocument();
  expect(alphaToggle.querySelector('[data-icon="folder"]')).toBeInTheDocument();
  fireEvent.click(alphaToggle);
  const expandedAlpha = screen.getByRole("button", { name: "Collapse Alpha" });
  const alphaConversations = expandedAlpha.closest(".project-group")?.querySelector(".project-conversations");
  expect(expandedAlpha.querySelector('[data-icon="folder-open"]')).toBeInTheDocument();
  expect(alphaConversations).toHaveClass("is-expanded");
  expect(alphaConversations).toHaveAttribute("aria-hidden", "false");
  fireEvent.click(expandedAlpha);
  expect(alphaConversations).not.toHaveClass("is-expanded");
  expect(alphaConversations).toHaveAttribute("aria-hidden", "true");
  const betaTitles = screen.getAllByRole("button", { name: "Beta chat" });
  expect(betaTitles).toHaveLength(2);
  expect(betaTitles[0]).toHaveClass("history-title");
  expect(screen.queryByText("Recents")).not.toBeInTheDocument();

  const sidebarResize = screen.getByRole("separator", { name: "Resize sidebar" });
  expect(sidebarResize).toHaveAttribute("aria-valuenow", "236");
  fireEvent.keyDown(sidebarResize, { key: "ArrowRight" });
  expect(sidebarResize).toHaveAttribute("aria-valuenow", "246");
  expect(localStorage.getItem("workspace-sidebar-width")).toBe("246");

  fireEvent.click(screen.getByRole("button", { name: "New chat" }));
  await waitFor(() => expect(posts).toEqual(["beta"]));
  fireEvent.click(screen.getByRole("button", { name: "New chat in Alpha" }));
  await waitFor(() => expect(posts).toEqual(["beta", "alpha"]));
  expect(localStorage.getItem("workspace-last-project")).toBe("alpha");
});

it("starts New chat from the start screen in the project the user opened in the sidebar", async () => {
  localStorage.setItem("workspace-last-project", "beta");
  const posts: string[] = [];
  const created: object[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, options) => {
    const url = String(input);
    if (url === "/api/config") return new Response(JSON.stringify({
      providers: [],
      workspaces: [{ id: "alpha", label: "Alpha", path: "/alpha" }, { id: "beta", label: "Beta", path: "/beta" }],
      skills: [], resources: [], mcp_servers: [],
    }));
    if (url === "/api/conversations" && options?.method === "POST") {
      const workspace_id = JSON.parse(String(options.body)).workspace_id as string;
      posts.push(workspace_id);
      created.push({ id: "new", title: "New chat", workspace_id, updated_at: run.updated_at });
      return new Response(JSON.stringify(created[0]));
    }
    if (url === "/api/conversations") return new Response(JSON.stringify(created));
    if (url === "/api/conversations/new") return new Response(JSON.stringify({ ...created[0], runs: [] }));
    return new Response(JSON.stringify([]));
  });
  render(<App />);
  const create = screen.getByRole("button", { name: "New chat" });
  await waitFor(() => expect(create).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Expand Alpha" }));
  fireEvent.click(create);
  await waitFor(() => expect(posts).toEqual(["alpha"]));
});

it("opens and closes Files from the same panel icon even before selecting a chat", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => new Response(JSON.stringify(
    String(input) === "/api/config"
      ? { providers: [], workspaces: [], skills: [], resources: [], mcp_servers: [] }
      : [],
  )));
  const { container } = render(<App />);
  const toggle = screen.getByRole("button", { name: /files panel/ });
  expect(toggle).toHaveAttribute("aria-controls", "files-panel");
  expect(screen.queryByRole("button", { name: "Close" })).not.toBeInTheDocument();
  expect(container.querySelector(".composer .panel-toggle")).toBeNull();
  if (toggle.getAttribute("aria-expanded") === "true") fireEvent.click(toggle);
  expect(toggle).toHaveAccessibleName("Show files panel");
  fireEvent.click(toggle);
  expect(screen.getByRole("button", { name: "Hide files panel" })).toBe(toggle);
  expect(container.querySelector("#files-panel")).toHaveClass("is-open");
  const filesResize = screen.getByRole("separator", { name: "Resize files panel" });
  expect(filesResize).toHaveAttribute("aria-valuenow", "270");
  fireEvent.keyDown(filesResize, { key: "ArrowLeft" });
  expect(filesResize).toHaveAttribute("aria-valuenow", "280");
  expect(localStorage.getItem("workspace-files-width")).toBe("280");
  expect(container.querySelector(".app-shell")).toHaveStyle("--files-width: 280px");
  let captured = false;
  Object.assign(filesResize, {
    setPointerCapture: () => { captured = true; },
    hasPointerCapture: () => captured,
    releasePointerCapture: () => { captured = false; },
  });
  fireEvent(filesResize, new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
  fireEvent(filesResize, new MouseEvent("pointermove", { bubbles: true, clientX: 704 }));
  fireEvent(filesResize, new MouseEvent("pointerup", { bubbles: true }));
  expect(filesResize).toHaveAttribute("aria-valuenow", "320");
  expect(localStorage.getItem("workspace-files-width")).toBe("320");
  fireEvent.keyDown(container.querySelector("#files-panel")!, { key: "Escape" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(toggle).toHaveFocus();
  fireEvent.click(toggle);
  fireEvent.click(toggle);
  expect(container.querySelector("#files-panel")).not.toHaveClass("is-open");
  await waitFor(() => expect(screen.getByText("Explore, analyze, create.")).toBeInTheDocument());
  expect(await screen.findByText(/Copy runtime\.example\.toml to runtime\.toml/)).toBeInTheDocument();
});

it("explains that project files appear once a chat is open on the start screen", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => new Response(JSON.stringify(
    String(input) === "/api/config"
      ? { providers: [], workspaces: [{ id: "w", label: "Work", path: "/work" }], skills: [], resources: [], mcp_servers: [] }
      : [],
  )));
  render(<App />);
  await screen.findByText("Explore, analyze, create.");
  const toggle = screen.getByRole("button", { name: /files panel/ });
  if (toggle.getAttribute("aria-expanded") !== "true") fireEvent.click(toggle);
  expect(await screen.findByText("/work")).toBeInTheDocument();
  expect(screen.getByText("Start a chat to see this project's files.")).toBeInTheDocument();
});

it("keeps the terminal mounted when the chat changes", async () => {
  const conversation = { id: "new", workspace_id: "w", title: "New chat", updated_at: run.updated_at };
  let created = false;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, options) => {
    const url = String(input);
    if (url === "/api/config") return new Response(JSON.stringify({
      providers: [], workspaces: [{ id: "w", label: "Work", path: "/work" }],
      skills: [], resources: [], mcp_servers: [],
    }));
    if (url === "/api/settings") return new Response(JSON.stringify({
      title_provider: "openai", title_model: "gpt-6-luna", theme_color: "#25262A",
    }));
    if (url === "/api/conversations" && options?.method === "POST") {
      created = true;
      return new Response(JSON.stringify(conversation));
    }
    if (url === "/api/conversations") return new Response(JSON.stringify(created ? [conversation] : []));
    if (url === "/api/conversations/new") return new Response(JSON.stringify({ ...conversation, runs: [] }));
    return new Response(JSON.stringify([]));
  });
  const { container } = render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Show host terminal" }));
  expect(await screen.findByTestId("host-terminal-mock")).toHaveTextContent("/work");
  const shell = container.querySelector(".app-shell");
  expect(shell).toHaveClass("has-terminal");
  expect(shell?.querySelector(":scope > .sidebar")).toBeInTheDocument();
  expect(shell?.querySelector(":scope > .terminal-grid-cell")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /files panel/ }));
  expect(shell).toHaveClass("with-files");
  expect(screen.getByTestId("host-terminal-mock")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "New chat" }));
  await waitFor(() => expect(screen.getByTestId("host-terminal-mock")).toHaveTextContent("/work"));
  expect(screen.getByTestId("host-terminal-mock")).toHaveAttribute("data-visible", "true");
  expect(shell).toHaveClass("has-terminal");
});

it("toggles the host terminal with Cmd+J without unmounting it", async () => {
  const conversation = { id: "new", workspace_id: "w", title: "New chat", updated_at: run.updated_at };
  let created = false;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, options) => {
    const url = String(input);
    if (url === "/api/config") return new Response(JSON.stringify({
      providers: [], workspaces: [{ id: "w", label: "Work", path: "/work" }],
      skills: [], resources: [], mcp_servers: [],
    }));
    if (url === "/api/settings") return new Response(JSON.stringify({
      title_provider: "openai", title_model: "gpt-6-luna", theme_color: "#25262A",
    }));
    if (url === "/api/conversations" && options?.method === "POST") {
      created = true;
      return new Response(JSON.stringify(conversation));
    }
    if (url === "/api/conversations") return new Response(JSON.stringify(created ? [conversation] : []));
    if (url === "/api/conversations/new") return new Response(JSON.stringify({ ...conversation, runs: [] }));
    return new Response(JSON.stringify([]));
  });

  const { container } = render(<App />);
  await screen.findByRole("button", { name: "Show host terminal" });
  fireEvent.keyDown(document, { key: "j", metaKey: true });
  expect(await screen.findByTestId("host-terminal-mock")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Hide host terminal" })).toHaveAttribute("aria-keyshortcuts", "Meta+J");

  fireEvent.keyDown(document, { key: "j", metaKey: true });
  await waitFor(() => expect(screen.getByTestId("host-terminal-mock")).toHaveAttribute("data-visible", "false"));
  expect(container.querySelector(".app-shell")).not.toHaveClass("has-terminal");
});

it("explains why the project's files could not be loaded", async () => {
  localStorage.setItem("workspace-conversation", "c");
  const conversation = { id: "c", workspace_id: "w", title: "Trip", updated_at: run.updated_at };
  const config = {
    providers: [],
    workspaces: [{ id: "w", label: "Paris trip", path: "/trips/paris" }],
    skills: [], resources: [], mcp_servers: [],
  };
  const detail = "The folder for Paris trip (/trips/paris) can't be found.";
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url === "/api/config") return new Response(JSON.stringify(config));
    if (url === "/api/settings") return new Response(JSON.stringify({ title_provider: "openai", title_model: "gpt-5.6-luna", theme_color: "#25262A" }));
    if (url === "/api/conversations") return new Response(JSON.stringify([conversation]));
    if (url === "/api/conversations/c") return new Response(JSON.stringify({ ...conversation, runs: [] }));
    if (url.startsWith("/api/conversations/c/files")) return new Response(JSON.stringify({ detail }), { status: 400 });
    return new Response(JSON.stringify({}));
  });

  render(<App />);
  expect(await screen.findByText(`Couldn’t load files. ${detail}`)).toBeInTheDocument();
});

it("renders a lazy file tree with typed icons, caching, refresh, empty and retry states", async () => {
  localStorage.setItem("workspace-conversation", "c");
  const conversation = { id: "c", workspace_id: "w", title: "File tree", updated_at: run.updated_at };
  const config = {
    providers: [],
    workspaces: [{ id: "w", label: "Work", path: "/work" }],
    skills: [], resources: [], mcp_servers: [],
  };
  const calls: Record<string, number> = {};
  let brokenAttempts = 0;
  let savedContent = "";
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, options) => {
    const url = String(input);
    if (url === "/api/config") return new Response(JSON.stringify(config));
    if (url === "/api/settings") return new Response(JSON.stringify({ title_provider: "openai", title_model: "gpt-5.6-luna", theme_color: "#25262A" }));
    if (url === "/api/conversations") return new Response(JSON.stringify([conversation]));
    if (url === "/api/conversations/c") return new Response(JSON.stringify({ ...conversation, runs: [] }));
    if (url === "/api/conversations/c/file?path=broken%2Ffixed.py") {
      if (options?.method === "PUT") savedContent = JSON.parse(String(options.body)).content;
      return new Response(JSON.stringify({ path: "broken/fixed.py", content: savedContent || "print('hello')", revision: "a".repeat(64), size: 12 }));
    }
    if (url.startsWith("/api/conversations/c/files")) {
      const path = decodeURIComponent(url.split("path=")[1] || "");
      calls[path] = (calls[path] || 0) + 1;
      if (path === "documents") return new Response(JSON.stringify([
        { name: "report.pdf", path: "documents/report.pdf", directory: false, size: 1536 },
      ]));
      if (path === "empty") return new Response(JSON.stringify([]));
      if (path === "broken") {
        brokenAttempts += 1;
        if (brokenAttempts === 1) return new Response(JSON.stringify({ detail: "Unavailable" }), { status: 500 });
        return new Response(JSON.stringify([{ name: "fixed.py", path: "broken/fixed.py", directory: false, size: 12 }]));
      }
      return new Response(JSON.stringify([
        { name: "documents", path: "documents", directory: true, size: 0 },
        { name: "empty", path: "empty", directory: true, size: 0 },
        { name: "broken", path: "broken", directory: true, size: 0 },
        { name: "photo.png", path: "photo.png", directory: false, size: 2 * 1024 * 1024 },
        { name: "data.csv", path: "data.csv", directory: false, size: 100 },
        { name: ".DS_Store", path: ".DS_Store", directory: false, size: 6 },
      ]));
    }
    return new Response(JSON.stringify({}));
  });

  const { container } = render(<App />);
  const documents = await screen.findByRole("button", { name: "documents" });
  expect(documents).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByRole("button", { name: /photo.png/ }).querySelector('[data-icon="file-image"]')).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /data.csv/ }).querySelector('[data-icon="file-spreadsheet"]')).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /photo.png/ })).toHaveTextContent("2.0 MB");
  expect(screen.getByRole("button", { name: /.DS_Store/ })).toBeInTheDocument();

  fireEvent.click(documents);
  expect(documents).toHaveAttribute("aria-expanded", "true");
  const report = await screen.findByRole("button", { name: /report.pdf/ });
  expect(report).toHaveAttribute("draggable", "true");
  expect(report).not.toHaveAttribute("href");
  expect(report).toHaveTextContent("1.5 KB");
  expect(report.querySelector('[data-icon="file-pdf"]')).toBeInTheDocument();
  fireEvent.click(documents);
  fireEvent.click(documents);
  expect(calls.documents).toBe(1);

  fireEvent.click(screen.getByRole("button", { name: "empty" }));
  expect(await screen.findByText("Empty folder")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "broken" }));
  expect(await screen.findByText("Couldn’t load folder.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Retry loading broken" }));
  expect(await screen.findByRole("button", { name: /fixed.py/ })).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Refresh files" }));
  await waitFor(() => expect(calls[""]).toBe(2));
  await waitFor(() => expect(calls.documents).toBe(2));
  expect(container.querySelector('.file-tree-chevron.is-expanded')).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "documents" })).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(screen.getByRole("button", { name: /fixed.py/ }));
  const editor = await screen.findByRole("textbox", { name: "File content" });
  fireEvent.change(editor, { target: { value: "print('updated')" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(calls[""]).toBe(3));
  expect(savedContent).toBe("print('updated')");
  fireEvent.click(screen.getByRole("button", { name: "Close file editor" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("uploads dropped files, reports errors, and keeps nested drag state stable", async () => {
  localStorage.setItem("workspace-conversation", "c");
  const conversation = {
    id: "c",
    workspace_id: "w",
    title: "Drop files",
    updated_at: run.updated_at,
  };
  const config = {
    providers: [{
      id: "openai",
      label: "OpenAI",
      enabled: true,
      models: [{
        id: "gpt-5.6-sol",
        label: "GPT-5.6 Sol",
        model: "gpt-5.6-sol",
        efforts: ["medium"],
      }],
    }],
    workspaces: [{ id: "w", label: "Work", path: "/work" }],
    skills: [],
    resources: [],
    mcp_servers: [],
  };
  let uploaded: FormData | undefined;
  let uploadAttempts = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, options) => {
    const url = String(input);
    if (url === "/api/config") return new Response(JSON.stringify(config));
    if (url === "/api/conversations")
      return new Response(JSON.stringify([conversation]));
    if (url === "/api/conversations/c")
      return new Response(JSON.stringify({ ...conversation, runs: [] }));
    if (url.startsWith("/api/conversations/c/files"))
      return new Response(JSON.stringify([]));
    if (url === "/api/attachments" && options?.method === "POST") {
      uploadAttempts += 1;
      uploaded = options.body as FormData;
      if (uploadAttempts === 1)
        return new Response(JSON.stringify({ detail: "Attachment too large" }), { status: 400 });
      return new Response(JSON.stringify([
        { id: "a1", name: "notes.txt", size: 5, content_type: "text/plain" },
        { id: "a2", name: "figure.png", size: 4, content_type: "image/png" },
      ]));
    }
    return new Response(JSON.stringify({}));
  });

  const { container } = render(<App />);
  await screen.findByRole("textbox", { name: "Message" });
  const pane = container.querySelector(".main")!;
  const files = [
    new File(["notes"], "notes.txt", { type: "text/plain" }),
    new File(["png!"], "figure.png", { type: "image/png" }),
  ];
  const dataTransfer = { types: ["Files"], files, items: [] };

  fireEvent.dragEnter(pane, { dataTransfer });
  fireEvent.dragEnter(pane, { dataTransfer });
  expect(screen.getByText("Drop files to attach")).toBeInTheDocument();
  fireEvent.dragLeave(pane, { dataTransfer });
  expect(screen.getByText("Drop files to attach")).toBeInTheDocument();
  fireEvent.drop(pane, { dataTransfer });

  expect(await screen.findByRole("alert")).toHaveTextContent("Attachment too large");
  expect(screen.queryByText("Drop files to attach")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss error" }));
  fireEvent.dragEnter(pane, { dataTransfer });
  fireEvent.drop(pane, { dataTransfer });

  await waitFor(() => expect(uploadAttempts).toBe(2));
  expect(uploaded?.get("conversation_id")).toBe("c");
  expect((uploaded?.getAll("files") as File[]).map((file) => file.name)).toEqual([
    "notes.txt",
    "figure.png",
  ]);
  expect(await screen.findByText("notes.txt")).toBeInTheDocument();
  expect(screen.getByText("figure.png")).toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: "Send directly to model" })).not.toBeChecked();
  expect(screen.queryByText("Drop files to attach")).not.toBeInTheDocument();
});

it("navigates settings, saves the title model and theme, and shows monthly cost", async () => {
  const config = {
    providers: [{
      id: "openai", label: "OpenAI", enabled: true,
      models: [
        { id: "gpt-5.6-sol", label: "GPT-5.6 Sol", model: "gpt-5.6-sol", efforts: ["low"] },
        { id: "gpt-5.6-luna", label: "GPT-5.6 Luna", model: "gpt-5.6-luna", efforts: ["low"] },
      ],
    }],
    workspaces: [{ id: "w", label: "Work", path: "/work" }],
    skills: [], resources: [], mcp_servers: [],
  };
  let settings = { title_provider: "openai", title_model: "gpt-5.6-luna", theme_color: "#25262A" };
  const patches: Record<string, unknown>[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, options) => {
    const url = String(input);
    if (url === "/api/config") return new Response(JSON.stringify(config));
    if (url === "/api/conversations") return new Response(JSON.stringify([]));
    if (url === "/api/settings" && options?.method === "PATCH") {
      const change = JSON.parse(String(options.body));
      patches.push(change);
      settings = { ...settings, ...change };
      return new Response(JSON.stringify(settings));
    }
    if (url === "/api/settings") return new Response(JSON.stringify(settings));
    if (url === "/api/costs/monthly") return new Response(JSON.stringify({
      currency: "USD", estimated: true, timezone: "UTC", exclusions: ["tool_fees"],
      months: [{ month: new Date().toISOString().slice(0, 7), usd: 0.012345 }],
    }));
    return new Response(JSON.stringify({}));
  });

  const { container } = render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  expect(screen.getByRole("heading", { name: "Settings" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Appearance" }), { target: { value: "dark" } });
  expect(document.documentElement.dataset.theme).toBe("dark");
  fireEvent.change(screen.getByRole("combobox", { name: "Appearance" }), { target: { value: "system" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Title model" }), { target: { value: "gpt-5.6-sol" } });
  await waitFor(() => expect(patches).toContainEqual({ title_provider: "openai", title_model: "gpt-5.6-sol" }));

  fireEvent.click(screen.getByRole("button", { name: /Theme color/ }));
  fireEvent.click(screen.getByRole("button", { name: "Use #315C47" }));
  await waitFor(() => expect(container.querySelector(".app-shell")).toHaveStyle("--theme-color: #315C47"));
  expect(patches).toContainEqual({ theme_color: "#315C47" });

  fireEvent.click(screen.getByRole("button", { name: "← Settings" }));
  fireEvent.click(screen.getByRole("button", { name: /Cost/ }));
  expect((await screen.findAllByText("$0.012345")).length).toBe(2);
  expect(screen.getByText("Tool fees excluded")).toBeInTheDocument();
});

it("starts new conversations with GPT-6.1 Sol and offers registered Azure GPT-6 for titles", async () => {
  localStorage.setItem("workspace-conversation", "c");
  const config = {
    providers: [
      { id: "openai", label: "OpenAI", enabled: true, models: [
        { id: "gpt-6-sol", model: "gpt-6-sol", label: "GPT-6 Sol", efforts: ["none", "medium"] },
        { id: "gpt-6-luna", model: "gpt-6-luna", label: "GPT-6 Luna", efforts: ["none", "medium"] },
        { id: "gpt-5.6-sol", model: "gpt-5.6-sol", label: "GPT-5.6 Sol", efforts: ["medium"] },
        { id: "gpt-5.6-terra", model: "gpt-5.6-terra", label: "GPT-5.6 Terra", efforts: ["medium"] },
        { id: "gpt-5.6-luna", model: "gpt-5.6-luna", label: "GPT-5.6 Luna", efforts: ["medium"] },
        { id: "gpt-6-astra", model: "gpt-6-astra", label: "GPT-6 Astra", efforts: ["medium"] },
        { id: "gpt-6.1-sol", model: "gpt-6.1-sol", label: "GPT-6.1 Sol", efforts: ["low", "medium", "high", "xhigh", "max"] },
      ] },
      { id: "azure_openai", label: "Azure OpenAI", enabled: true, models: [
        { id: "azure-old-luna", model: "gpt-5.6-luna", label: "GPT-5.6 Luna", efforts: ["medium"] },
        { id: "azure-new-luna", model: "gpt-6-luna", label: "GPT-6 Luna", efforts: ["none", "medium"] },
        { id: "azure-sol-61", model: "gpt-6.1-sol", label: "GPT-6.1 Sol", efforts: ["low", "medium", "high", "xhigh", "max"] },
      ] },
    ],
    workspaces: [{ id: "w", label: "Work", path: "/work" }],
    skills: [], resources: [], mcp_servers: [],
  };
  const conversation = { id: "c", workspace_id: "w", title: "New task", updated_at: "2026-09-23T00:00:00Z" };
  let settings = { title_provider: "openai", title_model: "gpt-6-luna", theme_color: "#25262A" };
  const patches: Record<string, string>[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, options) => {
    const url = String(input);
    if (url === "/api/config") return new Response(JSON.stringify(config));
    if (url === "/api/conversations") return new Response(JSON.stringify([conversation]));
    if (url === "/api/conversations/c") return new Response(JSON.stringify({ ...conversation, runs: [] }));
    if (url.startsWith("/api/conversations/c/files")) return new Response(JSON.stringify([]));
    if (url === "/api/settings" && options?.method === "PATCH") {
      const change = JSON.parse(String(options.body));
      patches.push(change);
      settings = { ...settings, ...change };
      return new Response(JSON.stringify(settings));
    }
    if (url === "/api/settings") return new Response(JSON.stringify(settings));
    return new Response(JSON.stringify({}));
  });

  render(<App />);
  const modelSelect = await screen.findByRole("button", MODEL_PICKER);
  await waitFor(() => expect(modelSelect).toHaveTextContent("GPT-6.1 Sol"));
  // Name and effort only: no model family mark beside them.
  expect(modelSelect.querySelectorAll("svg")).toHaveLength(1);
  const expectedOrder = [
    "gpt-6-astra", "gpt-6.1-sol", "gpt-6-sol", "gpt-6-luna",
    "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna",
  ];
  openModelList();
  const menu = () => screen.getByRole("listbox", { name: "Model" });
  // The default GPT-6.1 Sol is the newest Sol, so only each family's newest model is listed.
  const more = () => screen.getByRole("option", { name: /More models/ });
  expect(more()).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByRole("option", { name: "GPT-6.1 Sol" })).toHaveAttribute("aria-selected", "true");
  expect(Array.from(screen.getAllByRole("option"), (option) => option.textContent)).toEqual([
    "GPT-6 Astra", "GPT-6.1 Sol", "GPT-6 Luna", "GPT-5.6 Terra", "More models3",
  ]);
  // Expanding keeps the menu open; End and Enter reach the disclosure from the keyboard.
  fireEvent.click(more());
  expect(menu()).toBeInTheDocument();
  expect(Array.from(screen.getAllByRole("option"), (option) => option.textContent).slice(5)).toEqual([
    "GPT-6 Sol", "GPT-5.6 Sol", "GPT-5.6 Luna",
  ]);
  fireEvent.keyDown(menu(), { key: "Home" });
  fireEvent.keyDown(menu(), { key: "ArrowDown" });
  fireEvent.keyDown(menu(), { key: "ArrowDown" });
  fireEvent.keyDown(menu(), { key: "ArrowDown" });
  fireEvent.keyDown(menu(), { key: "ArrowDown" });
  fireEvent.keyDown(menu(), { key: "Enter" });
  expect(more()).toHaveAttribute("aria-expanded", "false");
  fireEvent.keyDown(menu(), { key: "Enter" });
  expect(more()).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(screen.getByRole("option", { name: "GPT-6 Sol" }));
  expect(modelSelect).toHaveTextContent("GPT-6 Sol");
  // A model from "More models" reopens the list already expanded around it.
  openModelList();
  expect(more()).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("option", { name: "GPT-6 Sol" })).toHaveAttribute("aria-selected", "true");
  fireEvent.keyDown(menu(), { key: "Escape" });
  expect(screen.queryByRole("dialog", MODEL_PICKER)).not.toBeInTheDocument();

  expect(modelSelect).toHaveTextContent("Medium");
  fireEvent.click(modelSelect);
  const slider = screen.getByRole("slider", { name: "Reasoning effort" });
  expect(slider).toHaveAttribute("max", "1");
  expect(slider).toHaveAttribute("aria-valuetext", "Medium");
  const stops = () => screen.getByRole("dialog", MODEL_PICKER).querySelectorAll(".effort-stop");
  expect(stops()).toHaveLength(2);
  const reset = screen.getByRole("button", { name: "Reset reasoning effort" });
  expect(reset).toBeDisabled();
  fireEvent.change(slider, { target: { value: "0" } });
  expect(modelSelect).toHaveTextContent("Instant");
  fireEvent.click(reset);
  expect(modelSelect).toHaveTextContent("Medium");
  expect(reset).toBeDisabled();
  fireEvent.keyDown(slider, { key: "Escape" });

  openModelList();
  fireEvent.click(screen.getByRole("option", { name: "GPT-6.1 Sol" }));
  expect(modelSelect).toHaveTextContent("Medium");
  expect(stops()).toHaveLength(5);
  fireEvent.change(screen.getByRole("slider", { name: "Reasoning effort" }), { target: { value: "3" } });
  expect(modelSelect).toHaveTextContent("Extra High");
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole("dialog", MODEL_PICKER)).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  const titleModelSelect = screen.getByRole("combobox", { name: "Title model" });
  expect(titleModelSelect).toHaveValue("gpt-6-luna");
  expect(Array.from((titleModelSelect as HTMLSelectElement).options, (option) => option.value)).toEqual(expectedOrder);
  fireEvent.change(screen.getByRole("combobox", { name: "Title provider" }), { target: { value: "azure_openai" } });
  await waitFor(() => expect(patches).toContainEqual({ title_provider: "azure_openai", title_model: "azure-old-luna" }));
  expect(Array.from((titleModelSelect as HTMLSelectElement).options, (option) => option.value)).toEqual([
    "azure-sol-61", "azure-new-luna", "azure-old-luna",
  ]);
  fireEvent.change(screen.getByRole("combobox", { name: "Title model" }), { target: { value: "azure-new-luna" } });
  await waitFor(() => expect(patches).toContainEqual({ title_provider: "azure_openai", title_model: "azure-new-luna" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Title model" }), { target: { value: "azure-sol-61" } });
  await waitFor(() => expect(patches).toContainEqual({ title_provider: "azure_openai", title_model: "azure-sol-61" }));
});

it("shows five recent chats per project and reveals ten more at a time", async () => {
  const conversations = Array.from({ length: 17 }, (_, index) => ({
    id: `history-${index}`,
    title: `History ${index + 1}`,
    workspace_id: "w",
    updated_at: `2026-09-${String(23 - index).padStart(2, "0")}T00:00:00Z`,
    pinned: index === 16,
  }));
  localStorage.setItem("workspace-conversation", conversations[0].id);
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url === "/api/config") return new Response(JSON.stringify({
      providers: [],
      workspaces: [{ id: "w", label: "Work", path: "/work" }],
      skills: [], resources: [], mcp_servers: [],
    }));
    if (url === "/api/conversations") return new Response(JSON.stringify(conversations));
    if (url === `/api/conversations/${conversations[0].id}`) return new Response(JSON.stringify({ ...conversations[0], runs: [] }));
    if (url.includes("/files")) return new Response(JSON.stringify([]));
    if (url === "/api/settings") return new Response(JSON.stringify({ title_provider: "openai", title_model: "gpt-6-luna", theme_color: "#25262A" }));
    return new Response(JSON.stringify({}));
  });

  render(<App />);
  await screen.findByRole("button", { name: "History 1" });
  expect(screen.getByText("Sandboxed: network access is disabled; only files in the mounted workspace can be modified.")).toBeInTheDocument();
  const project = screen.getByRole("button", { name: "Collapse Work" }).closest(".project-group")!;
  const projectHistory = () => project.querySelectorAll(".project-conversations .history-title");
  expect(projectHistory()).toHaveLength(6);
  expect(screen.getByRole("button", { name: "Show more" })).toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: "History 17" })).toHaveLength(2);
  expect(screen.queryByRole("button", { name: "History 6" })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Show more" }));
  await waitFor(() => expect(projectHistory()).toHaveLength(16));
  expect(screen.getByRole("button", { name: "Show more" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "History 16" })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Show more" }));
  await waitFor(() => expect(projectHistory()).toHaveLength(17));
  expect(screen.getByRole("button", { name: "History 16" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Show more" })).not.toBeInTheDocument();
});


const uxConfig = {
  providers: [{ id: "openai", label: "OpenAI", enabled: true, models: [{ id: "gpt-5.6-sol", model: "gpt-5.6-sol", label: "Sol", efforts: ["medium"], default_effort: "medium" }] }],
  workspaces: [{ id: "w", label: "Work", path: "/work" }], skills: [], resources: [], mcp_servers: [],
};
const uxConversation = { id: "c", workspace_id: "w", title: "UX chat", updated_at: run.updated_at };
const fileMime = "application/x-chat-workspace-file";
function workspaceDrag(conversationId = "c", path = "資料/結果 report.csv") {
  const data: Record<string, string> = { [fileMime]: JSON.stringify({ conversationId, path }) };
  return { types: [fileMime], setData: vi.fn((type: string, value: string) => { data[type] = value; }), getData: vi.fn((type: string) => data[type] || ""), effectAllowed: "", dropEffect: "" };
}
function mockUxApi(extra?: (url: string, options?: RequestInit) => Response | Promise<Response> | undefined) {
  localStorage.setItem("workspace-conversation", "c");
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, options) => {
    const url = String(input);
    const override = extra?.(url, options);
    if (override) return override;
    const body = url === "/api/config" ? uxConfig
      : url === "/api/settings" ? { title_provider: "openai", title_model: "gpt-5.6-sol", theme_color: "#25262A" }
      : url === "/api/conversations" ? [uxConversation]
      : url === "/api/conversations/c" ? { ...uxConversation, runs: [] }
      : url.includes("/files") ? [{ name: "結果 report.csv", path: "資料/結果 report.csv", directory: false, size: 10 }]
      : {};
    return new Response(JSON.stringify(body));
  });
}

it("inserts workspace paths at the caret and replaces selections without uploading or downloading", async () => {
  const fetchMock = mockUxApi();
  const { container } = render(<App />);
  const file = await screen.findByRole("button", { name: /結果 report.csv/ });
  const message = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
  await waitFor(() => expect(message).toBeEnabled());
  const transfer = workspaceDrag();
  fireEvent.dragStart(file, { dataTransfer: transfer });
  expect(transfer.setData).toHaveBeenCalledWith(fileMime, JSON.stringify({ conversationId: "c", path: "資料/結果 report.csv" }));
  expect(transfer.effectAllowed).toBe("copy");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(file).not.toHaveAttribute("href");
  fireEvent.change(message, { target: { value: "この を編集して" } });
  message.setSelectionRange(3, 3);
  fireEvent.dragEnter(message, { dataTransfer: transfer });
  expect(screen.getByRole("status")).toHaveTextContent("Drop to insert relative path");
  fireEvent.drop(message, { dataTransfer: transfer });
  expect(message).toHaveValue("この 資料/結果 report.csvを編集して");
  expect(message).toHaveFocus();
  expect(message.selectionStart).toBe(3 + "資料/結果 report.csv".length);
  fireEvent.change(message, { target: { value: "この旧パスを編集して" } });
  message.setSelectionRange(2, 5);
  fireEvent.drop(message, { dataTransfer: transfer });
  expect(message).toHaveValue("この資料/結果 report.csvを編集して");
  fireEvent.drop(container.querySelector(".chat-scroll")!, { dataTransfer: transfer });
  expect(message).toHaveValue("この資料/結果 report.csvを編集して");
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/download") || url === "/api/attachments")).toBe(false);
});

it("rejects paths from other conversations and malformed drag data", async () => {
  mockUxApi();
  render(<App />);
  await screen.findByRole("button", { name: /結果 report.csv/ });
  const message = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
  fireEvent.change(message, { target: { value: "keep" } });
  for (const transfer of [workspaceDrag("other"), workspaceDrag("c", "../outside"), workspaceDrag("c", "/absolute"), { types: [fileMime], getData: () => "bad json" }]) {
    fireEvent.drop(message, { dataTransfer: transfer });
    expect(message).toHaveValue("keep");
  }
});

it("keeps old messages and their DOM across second and third sends, subscribing only to new runs", async () => {
  let next = 1;
  const createdRuns: Record<string, Run> = { r: run };
  const fetchMock = mockUxApi((url, options) => {
    if (url === "/api/conversations/c") return new Response(JSON.stringify({ ...uxConversation, runs: [run] }));
    if (url === "/api/runs" && options?.method === "POST") {
      const request = JSON.parse(String(options.body));
      const created = { ...run, id: `r${++next}`, status: "running", request };
      createdRuns[created.id] = created;
      return new Response(JSON.stringify(created));
    }
    if (url.includes("/events?")) return new Response(
      JSON.stringify(event(1, "command", { call_id: "cmd", index: 0, command: "ls" })) + "\n" +
      JSON.stringify(event(2, "message_phase", { phase: "final_answer", item_id: "answer" })) + "\n" +
      JSON.stringify(event(3, "text_delta", { item_id: "answer", text: url.includes("/r/events") ? "Original answer" : "Next answer" })) + "\n" +
      JSON.stringify(event(4, "status", { status: "completed" })) + "\n",
    );
    if (/^\/api\/runs\/r/.test(url)) return new Response(JSON.stringify({ ...createdRuns[url.split("/").pop()!], status: "completed" }));
  });
  render(<App />);
  const originalAnswer = await screen.findByText("Original answer");
  const activity = screen.getByText(/^Worked/).closest("details")!;
  fireEvent.click(activity.querySelector("summary")!);
  const message = screen.getByRole("textbox", { name: "Message" });
  for (const input of ["Second turn", "Third turn"]) {
    await waitFor(() => expect(message).toBeEnabled());
    fireEvent.change(message, { target: { value: input } });
    fireEvent.keyDown(message, { key: "Enter" });
    await screen.findByText(input);
    expect(screen.getByText("Original answer")).toBe(originalAnswer);
    expect(activity).toHaveAttribute("open");
  }
  await waitFor(() => expect(message).toHaveValue(""));
  expect(fetchMock.mock.calls.filter(([url]) => url === "/api/conversations/c")).toHaveLength(1);
  for (const id of ["r", "r2", "r3"]) {
    expect(fetchMock.mock.calls.filter(([url]) => url === `/api/runs/${id}/events?after=0`)).toHaveLength(1);
  }
});

it("keeps the newly selected chat and its draft when a previous chat deletion finishes", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const other = { ...uxConversation, id: "other", title: "Other chat" };
  let deleted = false;
  let finishDelete!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => { finishDelete = resolve; });
  const fetchMock = mockUxApi((url, options) => {
    if (url === "/api/conversations") return new Response(JSON.stringify(deleted ? [other] : [uxConversation, other]));
    if (url === "/api/conversations/other") return new Response(JSON.stringify({ ...other, runs: [] }));
    if (url === "/api/conversations/c" && options?.method === "DELETE") return pending;
  });
  render(<App />);
  await screen.findByRole("heading", { name: "UX chat" });
  fireEvent.click(screen.getByRole("button", { name: "Delete UX chat" }));
  await waitFor(() => expect(fetchMock.mock.calls.some(([url, options]) => url === "/api/conversations/c" && options?.method === "DELETE")).toBe(true));
  expect(screen.getByRole("button", { name: "Delete UX chat" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "UX chat" })).toBeDisabled();
  expect(screen.getByRole("textbox", { name: "Message" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Delete UX chat" }));
  expect(fetchMock.mock.calls.filter(([url, options]) => url === "/api/conversations/c" && options?.method === "DELETE")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Other chat" }));
  await screen.findByRole("heading", { name: "Other chat" });
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "Keep this new draft" } });
  deleted = true;
  await act(async () => finishDelete(new Response(JSON.stringify({ ok: true }))));
  await waitFor(() => expect(screen.queryByRole("button", { name: "UX chat" })).not.toBeInTheDocument());
  expect(screen.getByRole("heading", { name: "Other chat" })).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("Keep this new draft");
  expect(localStorage.getItem("workspace-conversation")).toBe("other");
});

it("retains the draft and attachments when sending fails", async () => {
  mockUxApi((url, options) => {
    if (url === "/api/attachments") return new Response(JSON.stringify([{ id: "a", name: "input.txt", path: "input.txt", size: 1 }]));
    if (url === "/api/runs" && options?.method === "POST") return new Response(JSON.stringify({ detail: "Send failed" }), { status: 500 });
  });
  const { container } = render(<App />);
  await screen.findByRole("button", { name: /結果 report.csv/ });
  fireEvent.drop(container.querySelector(".main")!, { dataTransfer: { types: ["Files"], files: [new File(["x"], "input.txt")], items: [] } });
  await screen.findByRole("button", { name: "Remove input.txt" });
  const message = screen.getByRole("textbox", { name: "Message" });
  await waitFor(() => expect(message).toBeEnabled());
  fireEvent.change(message, { target: { value: "Keep my draft" } });
  fireEvent.keyDown(message, { key: "Enter" });
  await screen.findByText(/Send failed/);
  expect(message).toHaveValue("Keep my draft");
  expect(screen.getByRole("button", { name: "Remove input.txt" })).toBeInTheDocument();
});

it("keeps each chat's draft and attachments in memory and clears only a successfully sent draft", async () => {
  const other = { ...uxConversation, id: "other", title: "Other chat" };
  let rejectSend = true;
  const fetchMock = mockUxApi((url, options) => {
    if (url === "/api/conversations") return new Response(JSON.stringify([uxConversation, other]));
    if (url === "/api/conversations/other") return new Response(JSON.stringify({ ...other, runs: [] }));
    if (url === "/api/attachments") return new Response(JSON.stringify([{ id: "a", name: "input.pdf", size: 1 }]));
    if (url === "/api/runs" && options?.method === "POST") {
      if (rejectSend) return new Response(JSON.stringify({ detail: "Send failed" }), { status: 500 });
      return new Response(JSON.stringify({ ...run, request: JSON.parse(String(options.body)) }));
    }
    if (url.includes("/events?")) return new Response(JSON.stringify(event(1, "status", { status: "completed" })) + "\n");
    if (url === "/api/runs/r") return new Response(JSON.stringify(run));
  });
  const view = render(<App />);
  await screen.findByRole("button", { name: /結果 report.csv/ });
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "First draft" } });
  await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
  fireEvent.drop(view.container.querySelector(".main")!, { dataTransfer: { types: ["Files"], files: [new File(["x"], "input.pdf")], items: [] } });
  await screen.findByRole("button", { name: "Remove input.pdf" });
  fireEvent.click(screen.getByRole("checkbox", { name: "Send directly to model" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Other chat" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Other chat" }));
  await screen.findByRole("heading", { name: "Other chat" });
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");
  expect(screen.queryByRole("button", { name: "Remove input.pdf" })).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "Second draft" } });
  fireEvent.click(screen.getByRole("button", { name: "UX chat" }));
  await screen.findByRole("heading", { name: "UX chat" });
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("First draft");
  expect(screen.getByRole("checkbox", { name: "Send directly to model" })).toBeChecked();
  await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByText(/Send failed/);
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("First draft");
  expect(screen.getByRole("checkbox", { name: "Send directly to model" })).toBeChecked();
  rejectSend = false;
  await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(""));
  expect(screen.queryByRole("button", { name: "Remove input.pdf" })).not.toBeInTheDocument();
  const sent = fetchMock.mock.calls.filter(([url]) => url === "/api/runs").pop()!;
  expect(JSON.parse(String(sent[1]?.body))).toMatchObject({ input: "First draft", attachment_ids: ["a"], direct_attachment_ids: ["a"] });
  await waitFor(() => expect(screen.getByRole("button", { name: "Other chat" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Other chat" }));
  await screen.findByRole("heading", { name: "Other chat" });
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("Second draft");
  view.unmount();
  render(<App />);
  await screen.findByRole("heading", { name: "Other chat" });
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");
});

it("reconnects from the last event sequence and aborts subscriptions when switching conversations", async () => {
  let firstSignal: AbortSignal | undefined;
  let reconnectSignal: AbortSignal | undefined;
  const other = { ...uxConversation, id: "other", title: "Other chat" };
  const fetchMock = mockUxApi((url, options) => {
    if (url === "/api/conversations") return new Response(JSON.stringify([uxConversation, other]));
    if (url === "/api/conversations/c") return new Response(JSON.stringify({ ...uxConversation, runs: [{ ...run, status: "running" }] }));
    if (url === "/api/conversations/other") return new Response(JSON.stringify({ ...other, runs: [] }));
    if (url === "/api/runs/r/events?after=0") {
      firstSignal = options?.signal as AbortSignal;
      return new Response(JSON.stringify(event(7, "text_delta", { text: "Before disconnect" })) + "\n");
    }
    if (url === "/api/runs/r") return new Response(JSON.stringify({ ...run, status: "running" }));
    if (url === "/api/runs/r/events?after=7") {
      reconnectSignal = options?.signal as AbortSignal;
      return new Promise<Response>((_, reject) => options?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true }));
    }
  });
  render(<App />);
  await screen.findByText("Before disconnect");
  await screen.findByText("Reconnecting. The run continues on the server.");
  await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url === "/api/runs/r/events?after=7")).toBe(true), { timeout: 2500 });
  const message = screen.getByRole("textbox", { name: "Message" });
  fireEvent.drop(message, { dataTransfer: workspaceDrag() });
  expect(message).toHaveValue("");
  fireEvent.click(screen.getByRole("button", { name: "Other chat" }));
  await waitFor(() => expect(screen.queryByText("Before disconnect")).not.toBeInTheDocument());
  expect(firstSignal?.aborted).toBe(true);
  expect(reconnectSignal?.aborted).toBe(true);
  expect(screen.queryByText("Reconnecting. The run continues on the server.")).not.toBeInTheDocument();
});

it("follows content and viewport resizing but keeps the position when the user scrolls up", async () => {
  let notifyResize: () => void = () => {};
  const OriginalObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    callback: () => void;
    constructor(callback: () => void) { this.callback = callback; }
    observe(element: Element) { if (element.classList.contains("chat-scroll")) notifyResize = this.callback; }
    disconnect() {} unobserve() {}
  } as unknown as typeof ResizeObserver;
  try {
    mockUxApi();
    const { container } = render(<App />);
    await screen.findByRole("button", { name: /結果 report.csv/ });
    const scroll = container.querySelector(".chat-scroll") as HTMLElement;
    let height = 2000, viewport = 500;
    Object.defineProperties(scroll, { scrollHeight: { configurable: true, get: () => height }, clientHeight: { configurable: true, get: () => viewport } });
    act(() => notifyResize());
    expect(scroll.scrollTop).toBe(1500);
    height = 2200;
    act(() => notifyResize());
    expect(scroll.scrollTop).toBe(1700);
    viewport = 400;
    act(() => notifyResize());
    expect(scroll.scrollTop).toBe(1800);
    fireEvent.wheel(scroll, { deltaY: -100 });
    scroll.scrollTop = 1200;
    fireEvent.scroll(scroll);
    height = 2400;
    act(() => notifyResize());
    expect(scroll.scrollTop).toBe(1200);
    scroll.scrollTop = 2000;
    fireEvent.scroll(scroll);
    height = 2600;
    act(() => notifyResize());
    expect(scroll.scrollTop).toBe(2200);
    height = 2100; // Activity collapses at answer start.
    act(() => notifyResize());
    expect(scroll.scrollTop).toBe(1700);
  } finally { globalThis.ResizeObserver = OriginalObserver; }
});


it("inserts collapsed, expanded and nested folder paths while keeping click-to-toggle behavior", async () => {
  const fetchMock = mockUxApi((url) => {
    if (url.startsWith("/api/conversations/c/files")) {
      const path = new URL(url, "http://localhost").searchParams.get("path");
      return new Response(JSON.stringify(path === "資料"
        ? [{ name: "下書き folder", path: "資料/下書き folder", directory: true, size: 0 }]
        : [{ name: "資料", path: "資料", directory: true, size: 0 }]));
    }
  });
  render(<App />);
  const folder = await screen.findByRole("button", { name: "資料" });
  const message = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
  await waitFor(() => expect(message).toBeEnabled());
  const transfer = workspaceDrag();
  expect(folder).toHaveAttribute("draggable", "true");
  fireEvent.dragStart(folder, { dataTransfer: transfer });
  expect(folder).toHaveAttribute("aria-expanded", "false");
  expect(transfer.getData(fileMime)).toBe(JSON.stringify({ conversationId: "c", path: "資料" }));
  fireEvent.drop(message, { dataTransfer: transfer });
  expect(message).toHaveValue("資料");
  expect(message).toHaveFocus();

  fireEvent.click(folder);
  const nested = await screen.findByRole("button", { name: "下書き folder" });
  expect(folder).toHaveAttribute("aria-expanded", "true");
  fireEvent.dragStart(folder, { dataTransfer: transfer });
  expect(folder).toHaveAttribute("aria-expanded", "true");
  fireEvent.change(message, { target: { value: "この を編集して" } });
  message.setSelectionRange(3, 3);
  fireEvent.dragStart(nested, { dataTransfer: transfer });
  expect(nested).toHaveAttribute("aria-expanded", "false");
  fireEvent.drop(message, { dataTransfer: transfer });
  expect(message).toHaveValue("この 資料/下書き folderを編集して");
  expect(message.selectionStart).toBe(3 + "資料/下書き folder".length);
  fireEvent.click(folder);
  expect(folder).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("button", { name: "下書き folder" })).not.toBeInTheDocument();
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/download") || url === "/api/attachments")).toBe(false);
});

describe("file edits and checkpoints", () => {
  afterEach(() => vi.restoreAllMocks());
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  it("shows apply_patch edits with their diff in Activity", () => {
    const { container } = render(<RunView run={run} timeline={[
      event(1, "patch", { call_id: "p1", operation: "update_file", path: "src/a.py" }),
      event(2, "patch_done", { call_id: "p1", status: "completed", path: "src/a.py", output: "Updated src/a.py (+1 -1)",
        diff: "--- a/src/a.py\n+++ b/src/a.py\n@@ -1 +1 @@\n-x = 1\n+x = 2" }),
      event(3, "patch", { call_id: "p2", operation: "update_file", path: "b.py" }),
      event(4, "patch_done", { call_id: "p2", status: "failed", path: "b.py", output: "Hunk 1: context not found" }),
    ]} onApproval={vi.fn()} />);
    expect(screen.getByText("Edited files")).toBeInTheDocument();
    expect(screen.getByText("Edit · src/a.py")).toBeInTheDocument();
    expect(container.querySelector(".diff-add")?.textContent).toContain("+x = 2");
    expect(container.querySelector(".diff-del")?.textContent).toContain("-x = 1");
    expect(container.textContent).not.toContain("+++ b/src/a.py");
    expect(screen.getByText("Failed: Hunk 1: context not found")).toBeInTheDocument();
  });

  it("shows the image the model viewed and failed views", () => {
    const { container } = render(<RunView run={run} timeline={[
      event(1, "image_view", { call_id: "i1", path: "plot.png" }),
      event(2, "image_view_done", { call_id: "i1", status: "completed", path: "/workspace/plot.png",
        mime: "image/png", width: 640, height: 480, thumbnail: "data:image/jpeg;base64,AA==" }),
      event(3, "image_view", { call_id: "i2", path: "x.png" }),
      event(4, "image_view_done", { call_id: "i2", status: "failed", path: "x.png", output: "Image not found: x.png" }),
    ]} onApproval={vi.fn()} />);
    expect(screen.getByText("Viewed images")).toBeInTheDocument();
    expect(screen.getByText("View image · /workspace/plot.png")).toBeInTheDocument();
    expect(container.querySelector("img.image-view-thumbnail")?.getAttribute("src")).toBe("data:image/jpeg;base64,AA==");
    expect(screen.getByText("640×480 · image/png")).toBeInTheDocument();
    expect(screen.getByText("Failed: Image not found: x.png")).toBeInTheDocument();
  });

  it("lists run changes, loads a diff and undoes after confirming conflicts", async () => {
    let reverted = false;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, options) => {
      const url = String(input);
      if (url === "/api/runs/r/changes") return json({ available: true, reverted, skipped_count: 1, files: [
        { path: "a.txt", status: "modified", added: 2, removed: 1, binary: false },
        { path: "img.png", status: "added", added: null, removed: null, binary: true },
      ] });
      if (url.startsWith("/api/runs/r/diff")) return json({ diff: "@@ -1 +1 @@\n-old\n+new" });
      if (url === "/api/runs/r/revert") {
        const force = JSON.parse(String(options?.body)).force;
        if (!force) return json({ detail: { message: "changed", conflicts: ["a.txt"] } }, 409);
        reverted = true;
        return json({ restored: ["a.txt", "img.png"], overwritten: ["a.txt"] });
      }
      throw new Error(url);
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const onFilesChanged = vi.fn();
    const { container } = render(<RunView run={run} timeline={[event(1, "checkpoint", { name: "after", files: 2 })]} onApproval={vi.fn()} onFilesChanged={onFilesChanged} />);
    expect(await screen.findByText("2 files changed")).toBeInTheDocument();
    expect(screen.getByText("1 file was not fully saved in both checkpoints. Undo will leave it unchanged.")).toBeInTheDocument();
    const details = container.querySelector(".run-changes li details") as HTMLDetailsElement;
    details.open = true;
    fireEvent(details, new Event("toggle"));
    await waitFor(() => expect(container.querySelector(".run-changes .diff-add")?.textContent).toContain("+new"));
    expect(fetchMock.mock.calls.some(([url]) => String(url) === "/api/runs/r/diff?path=a.txt")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByText("Reverted")).toBeInTheDocument();
    expect(onFilesChanged).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm.mock.calls[1][0]).toContain("a.txt");
  });

  it("does not request changes without a completed checkpoint", () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    render(<RunView run={run} timeline={[event(1, "checkpoint", { name: "after", error: "git missing" })]} onApproval={vi.fn()} />);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows exclusions even when there are no reversible files and offers no Undo", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(json({
      available: true, files: [], skipped_count: 2, undo_available: false,
    }));
    render(<RunView run={run} timeline={[event(1, "checkpoint", { name: "after" })]} onApproval={vi.fn()} />);
    expect(await screen.findByRole("status")).toHaveTextContent("2 files were not fully saved");
    expect(screen.queryByRole("region", { name: "Changed files" })).not.toBeInTheDocument();
    expect(screen.queryByText("0 files changed")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  });

  it("explains why older incomplete checkpoints cannot be undone", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(json({
      available: true, files: [], undo_available: false, undo_warning: "Undo is unavailable because this older checkpoint has incomplete exclusion records.",
    }));
    render(<RunView run={run} timeline={[event(1, "checkpoint", { name: "after" })]} onApproval={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("incomplete exclusion records");
    expect(screen.queryByRole("region", { name: "Changed files" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  });
});


describe("message attachments and context ring", () => {
  it("lists attachment names, sizes and direct inputs with download links", () => {
    const { container } = render(<RunView run={{
      ...run,
      request: { ...run.request, attachment_ids: ["a1", "a2", "gone"], direct_attachment_ids: ["a2"] },
      attachments: [
        { id: "a1", name: "売上 2026.xlsx", size: 2048, content_type: "application/vnd.ms-excel", direct: false },
        { id: "a2", name: "figure.png", size: 500, content_type: "image/png", direct: true },
      ],
    }} timeline={[]} onApproval={vi.fn()} />);
    const links = screen.getAllByRole("link");
    expect(links[0]).toHaveAttribute("href", "/api/conversations/c/attachments/a1");
    expect(links[0]).toHaveTextContent("売上 2026.xlsx");
    expect(links[0]).toHaveTextContent("2.0 KB");
    expect(links[0].querySelector('[data-icon="file-spreadsheet"]')).toBeInTheDocument();
    expect(links[1].querySelector("img")).toHaveAttribute("src", "/api/conversations/c/attachments/a2");
    expect(links[1]).toHaveTextContent("Sent to model");
    expect(screen.getByText("1 unavailable attachment")).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/\d+ attachments/);
  });

  it("shows context fill against the compaction threshold", () => {
    const { rerender } = render(<ContextRing tokens={45_000} compacted={false} threshold={100_000} modelLimit={922_000} />);
    const ring = screen.getByRole("img");
    expect(ring).toHaveAccessibleName("Context 45% used · 45.0K / 100K tokens before auto-compaction · model input limit 922K");
    rerender(<ContextRing tokens={260_000} compacted={false} compacting threshold={258_000} />);
    expect(screen.getByRole("img")).toHaveClass("is-compacting");
    expect(screen.getByRole("img")).toHaveTextContent("Compacting");
    rerender(<ContextRing tokens={45_000} compacted={false} threshold={100_000} modelLimit={922_000} />);
    expect(ring).toHaveClass("context-ring-low");
    rerender(<ContextRing tokens={95_000} compacted threshold={100_000} />);
    expect(screen.getByRole("img")).toHaveClass("context-ring-high");
    expect(screen.getByRole("img").getAttribute("aria-label")).toContain("compacted earlier");
    rerender(<ContextRing tokens={null} compacted threshold={100_000} />);
    expect(screen.getByRole("img")).toHaveTextContent("—");
  });
});


it("keeps a compaction notice visible after Activity collapses", () => {
  const { container } = render(<RunView run={run} timeline={[
    event(1, "compaction_start", { tokens: 260_000, threshold: 258_000 }),
    event(2, "compaction", { usage: { input_tokens: 260_000, output_tokens: 14_000 }, tokens_before: 260_000, threshold: 258_000 }),
    event(3, "response", { round: 1, continues: false, final_item_ids: ["m"], usage: { input_tokens: 21_000, output_tokens: 300 } }),
  ]} onApproval={vi.fn()} />);
  const notice = container.querySelector(".assistant-message > .compaction-notice");
  expect(notice).toHaveTextContent("Context automatically compacted · 260K → 21.0K tokens");
  expect(notice).toHaveAttribute("title", "Compacts when the context reaches 258K tokens");
});

it("waits for IME composition to finish before searching", async () => {
  const c = { id: "c", title: "売上の集計", workspace_id: "w", updated_at: run.updated_at, pinned: false };
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    let body: unknown = {};
    if (url === "/api/config") body = { providers: [], workspaces: [{ id: "w", label: "Work" }], skills: [], resources: [], mcp_servers: [] };
    else if (url === "/api/conversations") body = [c];
    else if (url.startsWith("/api/conversations?q=")) body = [c];
    else if (url === "/api/conversations/c") body = { ...c, runs: [] };
    else if (url.includes("/files")) body = [];
    return new Response(JSON.stringify(body));
  });
  localStorage.setItem("workspace-conversation", "c");
  render(<App />);
  await screen.findByRole("button", { name: "売上の集計" });
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  const search = screen.getByRole("searchbox", { name: "Search history" });
  const searched = () => fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith("/api/conversations?q="));
  fireEvent.compositionStart(search);
  fireEvent.change(search, { target: { value: "うりあげ" } });
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(searched()).toEqual([]);
  expect(screen.queryByText("No matching conversations")).not.toBeInTheDocument();
  fireEvent.change(search, { target: { value: "売上" } });
  fireEvent.compositionEnd(search, { target: { value: "売上" } });
  await waitFor(() => expect(searched()).toEqual([`/api/conversations?q=${encodeURIComponent("売上")}`]));
  vi.restoreAllMocks();
});


describe("new chat defaults, budget and storage settings", () => {
  afterEach(() => vi.restoreAllMocks());
  const models = [
    { id: "gpt-6.1-sol", model: "gpt-6.1-sol", label: "GPT-6.1 Sol", efforts: ["low", "medium", "high", "xhigh", "max"] },
    { id: "gpt-6-luna", model: "gpt-6-luna", label: "GPT-6 Luna", efforts: ["none", "low", "medium", "high"] },
  ];
  const config = {
    providers: [{ id: "openai", label: "OpenAI", enabled: true, models }, { id: "azure_openai", label: "Azure OpenAI", enabled: false, models: [] }],
    workspaces: [{ id: "w", label: "Work", path: "/w" }], skills: [], resources: [], mcp_servers: [], compact_token_threshold: 258000,
  };
  const base = {
    title_provider: "openai", title_model: "gpt-6-luna", theme_color: "#25262A",
    default_provider: null, default_model: null, default_effort: null, default_web_search: false, monthly_budget_usd: null,
  };

  it("resolves saved defaults and falls back when they are unavailable", () => {
    expect(newChatSelection(config, base)).toEqual({ provider: "openai", model: "gpt-6.1-sol", effort: "medium", web: false });
    expect(newChatSelection(config, { ...base, default_provider: "openai", default_model: "gpt-6-luna", default_effort: "none", default_web_search: true }))
      .toEqual({ provider: "openai", model: "gpt-6-luna", effort: "none", web: true });
    // A removed model or provider falls back to the app default model.
    expect(newChatSelection(config, { ...base, default_provider: "openai", default_model: "gone", default_effort: "high" })?.model).toBe("gpt-6.1-sol");
    expect(newChatSelection(config, { ...base, default_provider: "azure_openai", default_model: "x", default_effort: "high" })?.provider).toBe("openai");
  });

  it("reports budget levels for the current month", () => {
    const month = new Date().toISOString().slice(0, 7);
    const costs = (usd: number) => ({ currency: "USD" as const, estimated: true, timezone: "UTC" as const, exclusions: [], months: [{ month, usd }] });
    expect(budgetStatus(costs(10), null)).toBeNull();
    expect(budgetStatus(costs(10), 30)?.level).toBe("ok");
    expect(budgetStatus(costs(24), 30)?.level).toBe("near");
    expect(budgetStatus(costs(31), 30)?.level).toBe("over");
  });

  function mockServer(settings: Record<string, unknown>, spent = 0) {
    const month = new Date().toISOString().slice(0, 7);
    let saved = { ...base, ...settings };
    const calls: { url: string; method: string; body: unknown }[] = [];
    let usage = {
      checkpoints: { bytes: 5 * 1024 * 1024, runs: 4, oldest: "2026-08-01T00:00:00+00:00", orphaned_runs: 0 },
      attachments: { bytes: 2048, orphaned_bytes: 1024, orphaned_conversations: 1 },
      database: { bytes: 4096 },
    };
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, options) => {
      const url = String(input);
      const method = options?.method || "GET";
      const body = options?.body ? JSON.parse(String(options.body)) : undefined;
      calls.push({ url, method, body });
      let response: unknown = {};
      if (url === "/api/config") response = config;
      else if (url === "/api/conversations") response = [{ id: "c", title: "Fresh chat", workspace_id: "w", updated_at: run.updated_at, pinned: false }];
      else if (url === "/api/conversations/c") response = { id: "c", title: "Fresh chat", workspace_id: "w", runs: [] };
      else if (url === "/api/settings" && method === "PATCH") {
        const { reset_default_model, ...rest } = body as Record<string, unknown>;
        saved = { ...saved, ...rest, ...(reset_default_model ? { default_provider: null, default_model: null, default_effort: null } : {}) };
        if (rest.monthly_budget_usd === 0) saved.monthly_budget_usd = null;
        response = saved;
      } else if (url === "/api/settings") response = saved;
      else if (url === "/api/costs/monthly") response = { currency: "USD", estimated: true, timezone: "UTC", exclusions: [], months: [{ month, usd: spent }] };
      else if (url === "/api/storage") response = usage;
      else if (url.startsWith("/api/usage/dashboard")) {
        const totals = { responses: 42, input_tokens: 1_500_000, cached_input_tokens: 600_000, cache_write_tokens: 0, output_tokens: 82_000, usd: spent, runs: 30 };
        response = usageDashboard("2026-10-19", {
          month,
          totals,
          current_month: { ...totals, input_tokens: 200_000, cached_input_tokens: 150_000, output_tokens: 9_000 },
          models: [{ provider: "openai", model: "gpt-6-luna", ...totals }, { provider: "openai", model: "retired-model", ...totals, usd: 0 }],
          days: [
            { date: "2026-10-18", runs: 4, input_tokens: 1000, cached_input_tokens: 0, output_tokens: 500, usd: 1 },
            { date: "2026-10-19", runs: 1, input_tokens: 9000, cached_input_tokens: 0, output_tokens: 0, usd: 3 },
          ],
        });
      }
      else if (url === "/api/storage/checkpoints/prune") {
        usage = { ...usage, checkpoints: { ...usage.checkpoints, runs: 1, bytes: 1024 } };
        response = { removed_runs: 3, usage };
      } else if (url === "/api/storage/attachments/prune-orphans") {
        usage = { ...usage, attachments: { bytes: 1024, orphaned_bytes: 0, orphaned_conversations: 0 } };
        response = { freed_bytes: 1024, usage };
      } else if (url.includes("/files")) response = [];
      return new Response(JSON.stringify(response));
    });
    return { fetchMock, calls };
  }

  it("starts chats without history from the saved defaults", async () => {
    localStorage.setItem("workspace-conversation", "c");
    mockServer({ default_provider: "openai", default_model: "gpt-6-luna", default_effort: "high", default_web_search: true });
    render(<App />);
    const model = await screen.findByRole("button", MODEL_PICKER);
    await waitFor(() => expect(model).toHaveTextContent("GPT-6 Luna"));
    expect(model).toHaveTextContent("High");
    expect(screen.getByRole("button", { name: "Remove Web Search" })).toBeInTheDocument();
    // An empty chat centers the composer under a greeting.
    expect(screen.getByRole("heading", { name: "What should we work on?" })).toBeInTheDocument();
    expect(document.querySelector("main")).toHaveClass("is-new-chat");
    // The context ring is there from the start, before any response reports usage.
    expect(screen.getByRole("img", { name: /^Context 0% used · 0 \/ 258K tokens/ })).toHaveTextContent("0%");
    // Backspace in the empty message removes the last selected tool token, but not on key repeat.
    const message = screen.getByRole("textbox", { name: "Message" });
    fireEvent.keyDown(message, { key: "Backspace", repeat: true });
    expect(screen.getByRole("button", { name: "Remove Web Search" })).toBeInTheDocument();
    fireEvent.keyDown(message, { key: "Backspace" });
    expect(screen.queryByRole("button", { name: "Remove Web Search" })).not.toBeInTheDocument();
  });

  it("edits new chat defaults and the budget, and warns near the budget", async () => {
    localStorage.setItem("workspace-conversation", "c");
    const { calls } = mockServer({ monthly_budget_usd: 30 }, 25);
    render(<App />);
    const notice = await screen.findByText(/of your \$30\.00 monthly budget used \(83%\)/);
    expect(notice).toHaveClass("budget-near");
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: "General" }));
    expect(screen.getByRole("button", { name: /New chat defaults GPT-6.1 Sol · Medium/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Monthly budget \$30\.00 per month/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /New chat defaults/ }));
    fireEvent.change(screen.getByRole("combobox", { name: "Default model" }), { target: { value: "gpt-6-luna" } });
    await waitFor(() => expect(calls.some((call) => call.method === "PATCH" && (call.body as Record<string, unknown>).default_model === "gpt-6-luna")).toBe(true));
    expect(calls.find((call) => call.method === "PATCH")?.body).toEqual({ default_provider: "openai", default_model: "gpt-6-luna", default_effort: "medium" });
    fireEvent.change(screen.getByRole("combobox", { name: "Default reasoning effort" }), { target: { value: "none" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Enable Web Search by default" }));
    await waitFor(() => expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(3));
    fireEvent.click(await screen.findByRole("button", { name: "Use the app default model" }));
    await waitFor(() => expect(calls[calls.length - 1]?.body).toEqual({ reset_default_model: true }));

    fireEvent.click(screen.getByRole("button", { name: "← Settings" }));
    fireEvent.click(screen.getByRole("button", { name: /Monthly budget/ }));
    const amount = screen.getByRole("textbox", { name: "Monthly budget in USD" });
    expect(amount).toHaveValue("30");
    expect(screen.getByRole("meter", { name: "Budget used" })).toHaveAttribute("aria-valuenow", "83");
    fireEvent.change(amount, { target: { value: "abc" } });
    fireEvent.click(screen.getByRole("button", { name: "Save budget" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Enter an amount of at least $0.01.");
    fireEvent.change(amount, { target: { value: "0.004" } });
    fireEvent.click(screen.getByRole("button", { name: "Save budget" }));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    fireEvent.change(amount, { target: { value: "50.555" } });
    fireEvent.click(screen.getByRole("button", { name: "Save budget" }));
    await waitFor(() => expect(calls[calls.length - 1]?.body).toEqual({ monthly_budget_usd: 50.56 }));
    fireEvent.click(screen.getByRole("button", { name: "Remove budget" }));
    await waitFor(() => expect(calls[calls.length - 1]?.body).toEqual({ monthly_budget_usd: 0 }));
  });

  it("opens Settings on the usage dashboard", async () => {
    localStorage.setItem("workspace-conversation", "c");
    const { calls } = mockServer({ monthly_budget_usd: 30 }, 25);
    render(<App />);
    await screen.findByRole("button", MODEL_PICKER);
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.getByRole("button", { name: "Dashboard" })).toHaveAttribute("aria-current", "page");
    expect(await screen.findByRole("meter", { name: "Monthly budget used" })).toHaveAttribute("aria-valuenow", "83");
    expect(screen.getByText("of $30.00 monthly budget")).toBeInTheDocument();
    expect(screen.getByText("$5.00 remaining")).toBeInTheDocument();
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(calls.some((call) => call.url === `/api/usage/dashboard?tz=${encodeURIComponent(zone)}`)).toBe(true);

    const stat = (label: string) => screen.getByText(label, { selector: ".dashboard-stat span" }).parentElement!;
    expect(stat("Input tokens")).toHaveTextContent("1.5M200K this month");
    expect(stat("Output tokens")).toHaveTextContent("82K9K this month");
    expect(stat("Cache hit rate")).toHaveTextContent("40%75% this month");

    expect(screen.getByRole("img", { name: "5 runs across 2 active days in the last year" })).toBeInTheDocument();
    expect(screen.getByText("2 active days · Current streak 2 · Longest 2")).toBeInTheDocument();
    expect(document.querySelector('[data-date="2026-10-18"]')).toHaveClass("level-4");
    expect(document.querySelector('[data-date="2026-10-19"]')).toHaveClass("level-1");
    fireEvent.click(screen.getByRole("button", { name: "Tokens" }));
    expect(screen.getByText("10.5K tokens in the last year")).toBeInTheDocument();
    expect(document.querySelector('[data-date="2026-10-19"]')).toHaveClass("level-4");
    fireEvent.mouseEnter(document.querySelector('[data-date="2026-10-18"]')!);
    expect(screen.getByText("Oct 18, 2026 · 1.5K tokens")).toBeInTheDocument();

    const rows = screen.getAllByRole("row").slice(1).map((row) => row.textContent);
    expect(rows).toEqual(["GPT-6 Luna · OpenAI421.5M82K40%$25.00", "retired-model · OpenAI421.5M82K40%$0.00"]);

    fireEvent.click(screen.getByRole("button", { name: "General" }));
    expect(screen.getByRole("button", { name: /Monthly budget \$30\.00 per month/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Dashboard" }));
    expect(await screen.findByRole("meter", { name: "Monthly budget used" })).toBeInTheDocument();
  });

  it("offers to set a budget from the dashboard", async () => {
    localStorage.setItem("workspace-conversation", "c");
    mockServer({}, 2);
    render(<App />);
    await screen.findByRole("button", MODEL_PICKER);
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(await screen.findByText("spent this month")).toBeInTheDocument();
    expect(screen.queryByRole("meter")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Set a budget" }));
    expect(screen.getByRole("heading", { name: "Monthly budget" })).toBeInTheDocument();
  });

  it("shows storage usage and cleans up after confirmation", async () => {
    localStorage.setItem("workspace-conversation", "c");
    const { calls } = mockServer({});
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
    render(<App />);
    await screen.findByRole("button", MODEL_PICKER);
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: "General" }));
    fireEvent.click(screen.getByRole("button", { name: /Storage/ }));
    expect(await screen.findByText("4 runs · oldest 2026-08-01")).toBeInTheDocument();
    // Total and checkpoints both round to 5.0 MB here.
    expect(screen.getAllByText("5.0 MB")).toHaveLength(2);
    expect(screen.getByText("1.0 KB from deleted chats")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox", { name: "Checkpoints to delete" }), { target: { value: "90" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete checkpoints" }));
    expect(confirm.mock.calls[0][0]).toContain("older than 90 days");
    expect(calls.some((call) => call.url === "/api/storage/checkpoints/prune")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Delete checkpoints" }));
    expect(await screen.findByText("Deleted checkpoints for 3 runs.")).toBeInTheDocument();
    expect(calls.find((call) => call.url === "/api/storage/checkpoints/prune")?.body).toEqual({ older_than_days: 90 });
    expect(screen.getByText("1 runs · oldest 2026-08-01")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete unused attachments" }));
    expect(await screen.findByText("Freed 1.0 KB.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete unused attachments" })).toBeDisabled();
  });
});


it("retries startup until the server answers instead of staying stuck", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    let reachable = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/api/settings" && !reachable) return new Response("Bad Gateway", { status: 502 });
      return new Response(JSON.stringify(
        url === "/api/config" ? { providers: [], workspaces: [{ id: "w", label: "Work", path: "/work" }], skills: [], resources: [], mcp_servers: [] }
          : url === "/api/settings" ? { title_provider: "openai", title_model: "gpt-5.6-sol", theme_color: "#25262A" }
          : [],
      ));
    });
    render(<App />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Can't reach the Orchestrator server. Retrying…");
    expect(screen.queryByText(/runtime\.example\.toml/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New chat" })).toBeDisabled();
    reachable = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(screen.getByRole("button", { name: "New chat" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Expand Work" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  } finally { vi.useRealTimers(); }
});

it("does not delete a chat when confirmation is cancelled", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(false);
  const fetchMock = mockUxApi();
  render(<App />);
  await screen.findByRole("heading", { name: "UX chat" });
  fireEvent.click(screen.getByRole("button", { name: "Delete UX chat" }));
  expect(fetchMock.mock.calls.some(([, options]) => options?.method === "DELETE")).toBe(false);
});


it.each(["failed", "stopped"])("names the %s run outcome", (status) => {
  render(<RunView run={{ ...run, status }} timeline={[]} onApproval={vi.fn()} />);
  expect(screen.getByText(`${status === "failed" ? "Failed" : "Stopped"} after 5s`)).toBeInTheDocument();
  expect(screen.queryByText("Worked for 5s")).not.toBeInTheDocument();
});


it.each(["failed", "stopped"])("labels a %s run interrupted by a backend restart and shows why", (status) => {
  render(<RunView run={{ ...run, status }} timeline={[event(1, "status", { status, label: "Interrupted by a server restart. Check modified files." })]} onApproval={vi.fn()} />);
  expect(screen.getByText("Interrupted after 5s")).toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent("Interrupted by a server restart. Check modified files.");
});


it("explains provider setup when no provider is enabled", async () => {
  mockUxApi((url) => url === "/api/config" ? new Response(JSON.stringify({
    providers: [], workspaces: [{ id: "w", label: "Work", path: "/work" }], skills: [], resources: [], mcp_servers: [],
  })) : undefined);
  render(<App />);
  expect(await screen.findByText(/Set OPENAI_API_KEY in .env/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
});


it("names changed files excluded from Undo", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ available: true, files: [], skipped_count: 1, undo_available: false })));
  render(<RunView run={run} timeline={[
    event(1, "checkpoint", { name: "after" }),
    event(2, "artifacts", { files: [{ path: "large.bin", change: "modified" }] }),
  ]} onApproval={vi.fn()} />);
  expect(await screen.findByText(/Changed files without a complete backup: large.bin/)).toHaveTextContent("Undo cannot restore");
  expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
});


it("bounds initial file rendering and lets users reveal more", async () => {
  mockUxApi((url) => url.startsWith("/api/conversations/c/files") ? new Response(JSON.stringify(
    Array.from({ length: 4000 }, (_, i) => ({ name: `item-${i}.txt`, path: `item-${i}.txt`, directory: false, size: 1 })),
  )) : undefined);
  const { container } = render(<App />);
  await screen.findByRole("button", { name: "Show more files (3900 remaining)" });
  expect(container.querySelectorAll(".file-tree-file")).toHaveLength(100);
  fireEvent.click(screen.getByRole("button", { name: "Show more files (3900 remaining)" }));
  expect(container.querySelectorAll(".file-tree-file")).toHaveLength(200);
});


it("reuses an untouched new chat instead of creating another empty record", async () => {
  const fresh = { ...uxConversation, title: "New chat" };
  const fetchMock = mockUxApi((url) => url === "/api/conversations/c" ? new Response(JSON.stringify({ ...fresh, runs: [] })) : url === "/api/conversations" ? new Response(JSON.stringify([fresh])) : undefined);
  render(<App />);
  await screen.findByRole("textbox", { name: "Message" });
  fireEvent.click(screen.getAllByRole("button", { name: "New chat" })[0]);
  fireEvent.click(screen.getAllByRole("button", { name: "New chat" })[0]);
  expect(fetchMock.mock.calls.filter(([url, options]) => url === "/api/conversations" && options?.method === "POST")).toHaveLength(0);
});

it("returns to the project's untouched new chat after viewing another chat", async () => {
  const empty = { id: "e", workspace_id: "w", title: "New chat", updated_at: run.updated_at };
  const drafted = { id: "d", workspace_id: "w", title: "New chat", updated_at: run.updated_at };
  const fetchMock = mockUxApi((url) => url === "/api/conversations" ? new Response(JSON.stringify([uxConversation, drafted, empty]))
    : url === "/api/conversations/e" ? new Response(JSON.stringify({ ...empty, runs: [] }))
    : url === "/api/conversations/d" ? new Response(JSON.stringify({ ...drafted, runs: [] }))
    : undefined);
  localStorage.setItem("workspace-conversation", "d");
  render(<App />);
  const message = await screen.findByRole("textbox", { name: "Message" });
  await waitFor(() => expect(message).toBeEnabled());
  fireEvent.change(message, { target: { value: "Keep this draft" } });
  fireEvent.click(screen.getByRole("button", { name: "UX chat" }));
  await screen.findByRole("heading", { name: "UX chat" });
  fireEvent.click(screen.getAllByRole("button", { name: "New chat" })[0]);
  await waitFor(() => expect(localStorage.getItem("workspace-conversation")).toBe("e"));
  expect(await screen.findByRole("textbox", { name: "Message" })).toHaveValue("");
  expect(fetchMock.mock.calls.filter(([url, options]) => url === "/api/conversations" && options?.method === "POST")).toHaveLength(0);
});

it("focuses the message box after creating a new chat", async () => {
  const fresh = { id: "n", workspace_id: "w", title: "New chat", updated_at: run.updated_at };
  let created = false;
  mockUxApi((url, options) => url === "/api/conversations" && options?.method === "POST" ? (created = true, new Response(JSON.stringify(fresh)))
    : url === "/api/conversations" && created ? new Response(JSON.stringify([fresh, uxConversation]))
    : url === "/api/conversations/n" ? new Response(JSON.stringify({ ...fresh, runs: [] })) : undefined);
  render(<App />);
  await screen.findByRole("heading", { name: "UX chat" });
  await waitFor(() => expect(screen.getByRole("button", { name: "New chat" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "New chat" }));
  await screen.findByRole("heading", { name: "New chat" });
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus());
});


it("lets the message box take its direction from the typed text", async () => {
  mockUxApi();
  render(<App />);
  expect(await screen.findByRole("textbox", { name: "Message" })).toHaveAttribute("dir", "auto");
});

it("rejects oversized attachments before uploading", async () => {
  const fetchMock = mockUxApi((url) => url === "/api/config" ? new Response(JSON.stringify({
    providers: [], workspaces: [{ id: "w", label: "Work", path: "/work" }], skills: [], resources: [], mcp_servers: [], max_upload_bytes: 2,
  })) : undefined);
  const { container } = render(<App />);
  await screen.findByRole("textbox", { name: "Message" });
  fireEvent.drop(container.querySelector(".main")!, { dataTransfer: { types: ["Files"], files: [new File(["abc"], "large.txt")], items: [] } });
  expect(await screen.findByText(/Each attachment must be 2 bytes or smaller/)).toBeInTheDocument();
  expect(fetchMock.mock.calls.some(([url]) => url === "/api/attachments")).toBe(false);
});

it.each(["config", "conversations", "settings"])("waits for initial %s restoration before creating a chat", async (delayed) => {
  localStorage.setItem("workspace-conversation", "restored");
  localStorage.setItem("workspace-last-project", "w");
  const restored = { id: "restored", workspace_id: "w", title: "Restored chat", updated_at: run.updated_at };
  const fresh = { id: "fresh", workspace_id: "w", title: "New chat", updated_at: run.updated_at };
  const initial = {
    config: { providers: [], workspaces: [{ id: "w", label: "Research", path: "/research" }], skills: [], resources: [], mcp_servers: [] },
    conversations: [restored],
    settings: { title_provider: "openai", title_model: "gpt-6-luna", theme_color: "#25262A" },
  };
  let release!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => { release = resolve; });
  let delayedOnce = false;
  let created = false;
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    if (url === "/api/conversations" && init?.method === "POST") {
      created = true;
      return new Response(JSON.stringify(fresh));
    }
    if (url === `/api/${delayed}` && !delayedOnce) {
      delayedOnce = true;
      return pending;
    }
    if (url === "/api/config") return new Response(JSON.stringify(initial.config));
    if (url === "/api/settings") return new Response(JSON.stringify(initial.settings));
    if (url === "/api/conversations") return new Response(JSON.stringify(created ? [fresh, restored] : [restored]));
    if (url === "/api/conversations/restored") return new Response(JSON.stringify({ ...restored, runs: [] }));
    if (url === "/api/conversations/fresh") return new Response(JSON.stringify({ ...fresh, runs: [] }));
    return new Response(JSON.stringify([]));
  });
  render(<App />);
  const create = screen.getByRole("button", { name: "New chat" });
  expect(create).toBeDisabled();
  fireEvent.click(create);
  expect(created).toBe(false);
  await act(async () => { release(new Response(JSON.stringify(initial[delayed as keyof typeof initial]))); });
  await screen.findByRole("heading", { name: "Restored chat" });
  await waitFor(() => expect(create).toBeEnabled());
  fireEvent.click(create);
  await screen.findByRole("heading", { name: "New chat" });
  const message = await screen.findByRole("textbox", { name: "Message" });
  fireEvent.change(message, { target: { value: "Keep this new-chat draft" } });
  await waitFor(() => expect(localStorage.getItem("workspace-conversation")).toBe("fresh"));
  expect(message).toHaveValue("Keep this new-chat draft");
  expect(fetch.mock.calls.filter(([url, init]) => url === "/api/conversations" && init?.method === "POST")).toHaveLength(1);
});

it("shows a loading state instead of an empty chat until the restored chat is known", async () => {
  let release!: () => void;
  const settingsPending = new Promise<void>((resolve) => { release = resolve; });
  mockUxApi((url) => url === "/api/settings"
    ? settingsPending.then(() => new Response(JSON.stringify({ title_provider: "openai", title_model: "gpt-5.6-sol", theme_color: "#25262A" })))
    : undefined);
  render(<App />);
  expect(screen.getByText("Loading your chats…")).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "New chat" })).not.toBeInTheDocument();
  expect(screen.queryByRole("textbox", { name: "Message" })).not.toBeInTheDocument();
  await act(async () => { release(); });
  expect(await screen.findByRole("heading", { name: "UX chat" })).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Message" }).style.height).toBe("82px");
  expect(screen.queryByText("Loading your chats…")).not.toBeInTheDocument();
});
