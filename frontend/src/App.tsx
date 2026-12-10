import { useAppearance, type Appearance } from "./lib/appearance";
import { DragEvent as ReactDragEvent, FormEvent, KeyboardEvent, Suspense, lazy, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import {
  ArrowUp, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, File, FileArchive, FileCode, FileImage,
  FileSpreadsheet, FileText, Folder, FolderOpen, Globe, Paperclip, PanelRight, Pin, Plus,
  Presentation, RefreshCw, RotateCcw, Search, Settings, Shield, ShieldCheck, Sparkles, SquarePen, SquareTerminal, X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { api, events } from "./api";
import { MarkdownContent } from "./components/MarkdownContent";
import { TextFileEditor } from "./components/TextFileEditor";
import { ChatGPTConnection } from "./ChatGPTConnection";
import { ConversationIndicator, ProjectIndicators } from "./components/ConversationIndicator";
import { UsageDashboard } from "./components/UsageDashboard";
import {
  exactSkillMatch,
  findSkillMention,
  matchingSkills,
  replaceSkillMention,
  skillMentionName,
} from "./lib/skillMention";
import type { SkillMention } from "./lib/skillMention";
import {
  activityEntries, compactions, contextUsage, finalAnswerStart, messageBlocks, reasoningActive, reasoningBlocks, reasoningTitle,
  type Compaction, type ReasoningBlock,
} from "./lib/timeline";
import { terminal } from "./types";
import type {
  AgentEvent,
  AppSettings,
  AppSettingsChange,
  StorageUsage,
  Attachment,
  Config,
  Conversation,
  ConversationActivity,
  CostSummary,
  Model,
  Named,
  Run,
  WorkspaceFile,
} from "./types";

const LAST_PROJECT_KEY = "workspace-last-project";
const HostTerminalPanel = lazy(() => import("./components/HostTerminalPanel").then((module) => ({ default: module.HostTerminalPanel })));
const GuildBoard = lazy(() => import("./components/GuildBoard").then((module) => ({ default: module.GuildBoard })));
const AuditView = lazy(() => import("./components/AuditView").then((module) => ({ default: module.AuditView })));
const AUDIT_SKILL = "project-audit";
const SIDEBAR_WIDTH_KEY = "workspace-sidebar-width";
const MIN_SIDEBAR_WIDTH = 200;
const MAX_SIDEBAR_WIDTH = 400;
const FILES_WIDTH_KEY = "workspace-files-width";
const TERMINAL_HEIGHT_KEY = "workspace-terminal-height";
const MIN_FILES_WIDTH = 240;
const MAX_FILES_WIDTH = 520;
function clampTerminalHeight(value: number) {
  const available = window.innerHeight - (window.innerWidth <= 700 ? 300 : 220);
  const maximum = Math.max(120, Math.min(Math.round(window.innerHeight * 0.7), available));
  const minimum = Math.min(180, maximum);
  return Math.max(minimum, Math.min(maximum, Math.round(value)));
}
const text = (value: unknown) =>
  typeof value === "string" ? value : JSON.stringify(value ?? "");
const DEFAULT_APP_SETTINGS: AppSettings = {
  title_provider: "openai",
  title_model: "gpt-6-luna",
  theme_color: "#25262A",
  default_provider: null,
  default_model: null,
  default_effort: null,
  default_web_search: false,
  monthly_budget_usd: null,
};

const MODEL_ORDER = [
  "gpt-6.2-astra",
  "gpt-6-astra",
  "gpt-6.2-sol",
  "gpt-6.1-sol",
  "gpt-6-sol",
  "gpt-6.1-terra",
  "gpt-6-luna",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
  "gpt-5.6-luna",
];

/** Model preselected for new chats when the provider offers it (Azure: any deployment of it). */
const DEFAULT_MODEL = "gpt-6.1-sol";

function defaultModelId(models: Model[]) {
  return (models.find((item) => item.model === DEFAULT_MODEL) ?? models[0])?.id ?? "";
}

/** Selection for a chat with no history: saved defaults when still available, else app defaults. */
export function newChatSelection(config: Config, settings: AppSettings) {
  const enabled = config.providers.filter((item) => item.enabled && item.models.length);
  const provider = enabled.find((item) => item.id === settings.default_provider) ?? enabled[0];
  if (!provider) return null;
  const saved = provider.id === settings.default_provider
    ? provider.models.find((item) => item.id === settings.default_model)
    : undefined;
  const model = saved ?? provider.models.find((item) => item.id === defaultModelId(provider.models));
  const effort = saved && settings.default_effort && saved.efforts.includes(settings.default_effort)
    ? settings.default_effort
    : model?.efforts.includes("medium") ? "medium" : model?.efforts[0] ?? "medium";
  return { provider: provider.id, model: model?.id ?? "", effort, web: settings.default_web_search };
}

function formatBytes(value: number) {
  if (value < 1024) return `${value} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let size = value / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size >= 10 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`;
}

const HISTORY_INITIAL_COUNT = 5;
const HISTORY_PAGE_SIZE = 10;
const REASONING_EFFORT_LABELS: Record<string, string> = {
  none: "Instant",
  low: "Light",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
};

function modelFamily(model: string): string | undefined {
  return model.toLowerCase().match(/-(astra|sol|terra|luna)$/)?.[1];
}

function reasoningEffortLabel(value: string) {
  return REASONING_EFFORT_LABELS[value] || value;
}

function modelDisplayLabel(model: Model) {
  return model.connection_label ? `${model.label} · ${model.connection_label}` : model.label;
}

function orderedModels(models: Model[]): Model[] {
  const rank = (model: Model) => {
    const index = MODEL_ORDER.indexOf(model.model);
    return index < 0 ? MODEL_ORDER.length : index;
  };
  return [...models].sort((a, b) => rank(a) - rank(b));
}

/** The first model of each family (in display order) is shown; the rest go under "More models". */
function splitModelsByFamily(models: Model[]): { primary: Model[]; more: Model[] } {
  const seen = new Set<string>();
  const primary: Model[] = [];
  const more: Model[] = [];
  for (const model of orderedModels(models)) {
    const family = modelFamily(model.model) ?? model.model;
    (seen.has(family) ? more : primary).push(model);
    seen.add(family);
  }
  return { primary, more };
}

function themeVariables(color: string): CSSProperties {
  const match = /^#([0-9a-f]{6})$/i.exec(color);
  if (!match) return {};
  const value = Number.parseInt(match[1], 16);
  const rgb = [(value >> 16) & 255, (value >> 8) & 255, value & 255];
  const linear = rgb.map((channel) => {
    const normalized = channel / 255;
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  const foreground = luminance > 0.179 ? "#17181B" : "#FFFFFF";
  const target = luminance > 0.179 ? 0 : 255;
  const hover = `rgb(${rgb.map((channel) => Math.round(channel * 0.86 + target * 0.14)).join(" ")})`;
  return {
    "--theme-color": color,
    "--theme-foreground": foreground,
    "--theme-hover": hover,
  } as CSSProperties;
}

function elapsedLabel(seconds: number) {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder ? `${minutes}m ${remainder}s` : `${minutes}m`;
}

/** UI icons from Lucide (ISC License, https://lucide.dev); names are app-level aliases. */
const ICONS = {
  "panel-right": PanelRight,
  terminal: SquareTerminal,
  "chevron-right": ChevronRight,
  "chevron-down": ChevronDown,
  "chevron-left": ChevronLeft,
  compose: SquarePen,
  search: Search,
  folder: Folder,
  "folder-open": FolderOpen,
  pin: Pin,
  refresh: RefreshCw,
  reset: RotateCcw,
  paperclip: Paperclip,
  globe: Globe,
  check: Check,
  close: X,
  copy: Copy,
  spark: Sparkles,
  gear: Settings,
  plus: Plus,
  "arrow-up": ArrowUp,
} satisfies Record<string, LucideIcon>;

type IconName = keyof typeof ICONS;

function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  const Component = ICONS[name];
  return <Component aria-hidden="true" data-icon={name} size={size} strokeWidth={1.8} />;
}

function CopyButton({ content, tooltip }: { content: string; tooltip: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const label = state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : tooltip;

  async function copy() {
    try {
      await navigator.clipboard.writeText(content);
      setState("copied");
      window.setTimeout(() => setState("idle"), 1200);
    } catch {
      setState("failed");
      window.setTimeout(() => setState("idle"), 1200);
    }
  }

  return (
    <button
      className="message-copy"
      type="button"
      data-state={state}
      data-tooltip={label}
      aria-label={label}
      onClick={() => void copy()}
    >
      {state === "copied" ? <Icon name="check" size={18} /> : <Icon name="copy" size={18} />}
      <span className="sr-only">{label}</span>
    </button>
  );
}

type ModelOption = { value: string; label: string };
type ModelRow = { kind: "option"; option: ModelOption } | { kind: "more" };

/** Reset target for the effort slider: the saved default when this model offers it. */
function defaultEffortFor(levels: string[], saved: string | null) {
  if (saved && levels.includes(saved)) return saved;
  return levels.includes("medium") ? "medium" : levels[0] ?? "medium";
}

/**
 * Model listbox. `moreOptions` sit behind a "More …" row that expands in place; it
 * starts expanded when the current value is one of them.
 */
function ModelList({ value, options, moreOptions, moreLabel, onChange, onClose }: {
  value: string;
  options: ModelOption[];
  moreOptions: ModelOption[];
  moreLabel: string;
  onChange: (value: string) => void;
  onClose: () => void;
}) {
  const selectedInMore = moreOptions.some((option) => option.value === value);
  const [expanded, setExpanded] = useState(selectedInMore);
  const listRef = useRef<HTMLDivElement>(null);
  const menuId = `model-list-${useId().replace(/:/g, "")}`;
  const rows: ModelRow[] = [
    ...options.map((option) => ({ kind: "option" as const, option })),
    ...(moreOptions.length ? [{ kind: "more" as const }] : []),
    ...(expanded ? moreOptions.map((option) => ({ kind: "option" as const, option })) : []),
  ];
  const [activeIndex, setActiveIndex] = useState(() =>
    Math.max(0, rows.findIndex((row) => row.kind === "option" && row.option.value === value)));

  useEffect(() => {
    listRef.current?.focus();
  }, []);

  const revealMore = useRef(false);
  useEffect(() => {
    if (!expanded || !revealMore.current) return;
    revealMore.current = false;
    // Bring the newly listed models into view inside the height-capped menu.
    listRef.current?.querySelector<HTMLElement>(".model-list-more")?.scrollIntoView?.({ block: "start", behavior: "smooth" });
  }, [expanded]);

  function activate(index: number) {
    const row = rows[index];
    if (!row) return;
    if (row.kind === "more") {
      revealMore.current = !expanded;
      setExpanded((current) => !current);
      setActiveIndex(index);
      return;
    }
    onChange(row.option.value);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((index) => Math.max(0, Math.min(rows.length - 1, index + (event.key === "ArrowDown" ? 1 : -1))));
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      setActiveIndex(event.key === "Home" ? 0 : rows.length - 1);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      activate(activeIndex);
    }
  }

  return (
    <div
      ref={listRef}
      className="model-list"
      id={menuId}
      role="listbox"
      tabIndex={-1}
      aria-label="Model"
      aria-activedescendant={rows[activeIndex] ? `${menuId}-option-${activeIndex}` : undefined}
      onKeyDown={handleKeyDown}
    >
      {rows.map((row, index) => row.kind === "option" ? (
        <button
          className={`model-list-option ${index === activeIndex ? "is-active" : ""}`}
          id={`${menuId}-option-${index}`}
          key={row.option.value}
          type="button"
          role="option"
          tabIndex={-1}
          aria-selected={row.option.value === value}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => activate(index)}
        >
          <span>{row.option.label}</span>
          {row.option.value === value && <Icon name="check" size={15} />}
        </button>
      ) : (
        <button
          className={`model-list-option model-list-more ${index === activeIndex ? "is-active" : ""}`}
          id={`${menuId}-option-${index}`}
          key="more"
          type="button"
          role="option"
          tabIndex={-1}
          aria-selected={false}
          aria-expanded={expanded}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => activate(index)}
        >
          <span>{moreLabel}<small>{moreOptions.length}</small></span>
          <span className={`model-list-more-chevron ${expanded ? "is-expanded" : ""}`}><Icon name="chevron-right" size={14} /></span>
        </button>
      ))}
    </div>
  );
}

/**
 * Model and reasoning effort behind one quiet trigger ("GPT-6 Astra High"). The panel
 * opens on the effort slider; the model name in its header leads to the model list.
 */
export function ModelPicker({ model, options, moreOptions = [], onModelChange, effort, levels, defaultEffort, onEffortChange, disabled = false }: {
  model: string;
  options: ModelOption[];
  moreOptions?: ModelOption[];
  onModelChange: (value: string) => void;
  effort: string;
  levels: string[];
  defaultEffort: string;
  onEffortChange: (value: string) => void;
  disabled?: boolean;
}) {
  const [view, setView] = useState<"closed" | "effort" | "models">("closed");
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const sliderRef = useRef<HTMLInputElement>(null);
  const modelButtonRef = useRef<HTMLButtonElement>(null);
  const returnFromModels = useRef(false);
  const panelId = `model-picker-${useId().replace(/:/g, "")}`;
  const open = view !== "closed";
  const modelLabel = [...options, ...moreOptions].find((option) => option.value === model)?.label || model;
  const index = Math.max(0, levels.indexOf(effort));
  const ratio = levels.length > 1 ? index / (levels.length - 1) : 1;

  useEffect(() => {
    if (!open) return;
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setView("closed");
    };
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePointer);
  }, [open]);

  useEffect(() => {
    if (view !== "effort") return;
    // Coming back from the model list keeps focus on the control that led there.
    const target = returnFromModels.current ? modelButtonRef.current : sliderRef.current ?? modelButtonRef.current;
    returnFromModels.current = false;
    target?.focus();
  }, [view]);

  function close() {
    setView("closed");
    triggerRef.current?.focus();
  }

  function backToEffort() {
    returnFromModels.current = true;
    setView("effort");
  }

  return (
    <div className="model-picker" ref={rootRef}>
      <button
        ref={triggerRef}
        className="model-trigger"
        type="button"
        aria-label="Model and reasoning effort"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title={levels.length ? `${modelLabel} · ${reasoningEffortLabel(effort)}` : modelLabel}
        disabled={disabled || options.length + moreOptions.length === 0}
        onClick={() => (open ? close() : setView("effort"))}
      >
        <span className="model-trigger-name">{modelLabel}</span>
        {levels.length > 0 && <span className="model-trigger-effort">{reasoningEffortLabel(effort)}</span>}
        <Icon name="chevron-down" size={14} />
      </button>
      {open && (
        <div
          className={`model-panel is-${view}`}
          id={panelId}
          role="dialog"
          aria-label="Model and reasoning effort"
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            close();
          }}
        >
          {view === "models" ? (
            <>
              <div className="model-panel-nav">
                <button type="button" className="model-panel-icon" aria-label="Back to reasoning effort" onClick={backToEffort}>
                  <Icon name="chevron-left" size={16} />
                </button>
                <span>Model</span>
              </div>
              <ModelList
                value={model}
                options={options}
                moreOptions={moreOptions}
                moreLabel="More models"
                onChange={(value) => {
                  onModelChange(value);
                  backToEffort();
                }}
                onClose={close}
              />
            </>
          ) : (
            <>
              <div className="effort-head">
                <span className="model-panel-icon" aria-hidden="true" />
                <div className="effort-title">
                  <strong aria-live="polite">{levels.length ? reasoningEffortLabel(effort) : "Default effort"}</strong>
                  <button ref={modelButtonRef} type="button" className="effort-model" title="Change model" onClick={() => setView("models")}>
                    <span>{modelLabel}</span>
                    <Icon name="chevron-right" size={13} />
                  </button>
                </div>
                <button
                  type="button"
                  className="model-panel-icon"
                  aria-label="Reset reasoning effort"
                  title={`Reset to ${reasoningEffortLabel(defaultEffort)}`}
                  disabled={!levels.length || effort === defaultEffort}
                  onClick={() => onEffortChange(defaultEffort)}
                >
                  <Icon name="reset" size={15} />
                </button>
              </div>
              {levels.length > 0 && (
                <div className="effort-track" style={{ "--effort-fill": ratio } as CSSProperties}>
                  <span className="effort-track-fill" aria-hidden="true" />
                  {levels.map((item, position) => (
                    <span
                      key={item}
                      className={`effort-stop ${position <= index ? "is-filled" : ""}`}
                      aria-hidden="true"
                      style={{ "--stop": levels.length > 1 ? position / (levels.length - 1) : 0 } as CSSProperties}
                    />
                  ))}
                  <input
                    ref={sliderRef}
                    type="range"
                    min={0}
                    max={Math.max(0, levels.length - 1)}
                    step={1}
                    value={index}
                    aria-label="Reasoning effort"
                    aria-valuetext={reasoningEffortLabel(effort)}
                    onChange={(event) => onEffortChange(levels[Number(event.target.value)])}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter") return;
                      event.preventDefault();
                      close();
                    }}
                  />
                </div>
              )}
              {levels.length > 1 && <div className="effort-hint" aria-hidden="true"><span>Faster</span><span>Smarter</span></div>}
            </>
          )}
        </div>
      )}
    </div>
  );
}

type FileKind = "pdf" | "image" | "document" | "spreadsheet" | "presentation" | "code" | "archive" | "generic";

function fileKind(name: string): FileKind {
  const extension = name.toLowerCase().split(".").pop() || "";
  if (extension === "pdf") return "pdf";
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "heic", "bmp", "tif", "tiff"].includes(extension)) return "image";
  if (["doc", "docx", "odt", "rtf", "txt", "md"].includes(extension)) return "document";
  if (["xls", "xlsx", "ods", "csv", "tsv"].includes(extension)) return "spreadsheet";
  if (["ppt", "pptx", "odp", "key"].includes(extension)) return "presentation";
  if (["js", "jsx", "ts", "tsx", "py", "rb", "go", "rs", "java", "c", "cc", "cpp", "h", "hpp", "css", "html", "json", "yaml", "yml", "toml", "xml", "sql", "sh"].includes(extension)) return "code";
  if (["zip", "gz", "tgz", "tar", "bz2", "xz", "7z", "rar"].includes(extension)) return "archive";
  return "generic";
}

function formatFileSize(size: number) {
  if (size < 1024) return `${size} B`;
  const units = ["KB", "MB", "GB"];
  let value = size / 1024;
  let unit = units[0];
  for (let index = 1; index < units.length && value >= 1024; index += 1) {
    value /= 1024;
    unit = units[index];
  }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${unit}`;
}

const FILE_ICONS: Record<FileKind, LucideIcon> = {
  pdf: FileText,
  image: FileImage,
  document: FileText,
  spreadsheet: FileSpreadsheet,
  presentation: Presentation,
  code: FileCode,
  archive: FileArchive,
  generic: File,
};

function FileTypeIcon({ name }: { name: string }) {
  const kind = fileKind(name);
  const Component = FILE_ICONS[kind];
  return (
    <span className={`file-type-icon file-type-${kind}`}>
      <Component aria-hidden="true" data-icon={`file-${kind}`} size={16} strokeWidth={1.8} />
    </span>
  );
}

const WORKSPACE_FILE_MIME = "application/x-chat-workspace-file";

function FileTree({ entries, childrenByPath, expanded, loading, errors, onToggle, onRetry, onOpen, conversationId, depth = 0 }: {
  entries: WorkspaceFile[];
  childrenByPath: Record<string, WorkspaceFile[]>;
  expanded: string[];
  loading: string[];
  errors: Record<string, string>;
  onToggle: (entry: WorkspaceFile) => void;
  onRetry: (path: string) => void;
  onOpen: (path: string) => void;
  conversationId: string;
  depth?: number;
}) {
  const [visibleCount, setVisibleCount] = useState(100);
  useEffect(() => setVisibleCount(100), [entries, conversationId]);
  function startDrag(event: ReactDragEvent<HTMLButtonElement>, entry: WorkspaceFile) {
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.setData(WORKSPACE_FILE_MIME, JSON.stringify({ conversationId, path: entry.path }));
  }
  return (
    <ul className={depth ? "file-tree file-tree-children" : "file-tree"}>
      {entries.slice(0, visibleCount).map((entry) => {
        const isExpanded = expanded.includes(entry.path);
        if (!entry.directory) return (
          <li key={entry.path}>
            <button className="file-tree-row file-tree-file" type="button" draggable title={`${entry.path} — Click to open; drag to the message input`}
              onClick={() => onOpen(entry.path)}
              onDragStart={(event) => startDrag(event, entry)}>
              <span className="file-tree-spacer" />
              <FileTypeIcon name={entry.name} />
              <span className="file-tree-name">{entry.name}</span>
              <small>{formatFileSize(entry.size)}</small>
            </button>
          </li>
        );
        const children = childrenByPath[entry.path];
        const isLoading = loading.includes(entry.path);
        const error = errors[entry.path];
        return (
          <li key={entry.path}>
            <button className="file-tree-row file-tree-directory" type="button" draggable aria-expanded={isExpanded} onClick={() => onToggle(entry)} title={`${entry.path} — Click to expand or collapse; drag to the message input`} onDragStart={(event) => startDrag(event, entry)}>
              <span className={`file-tree-chevron ${isExpanded ? "is-expanded" : ""}`}><Icon name="chevron-right" size={13} /></span>
              <span className="folder-icon"><Icon name={isExpanded ? "folder-open" : "folder"} size={17} /></span>
              <span className="file-tree-name">{entry.name}</span>
            </button>
            {isExpanded && (
              <div className="file-tree-branch" aria-busy={isLoading || undefined}>
                {isLoading && <div className="file-tree-state" role="status"><span className="file-tree-spinner" />Loading…</div>}
                {!isLoading && error && <div className="file-tree-state file-tree-error" role="alert"><span>Couldn’t load folder.</span><button type="button" aria-label={`Retry loading ${entry.name}`} onClick={() => onRetry(entry.path)}>Retry</button></div>}
                {!isLoading && !error && children?.length === 0 && <div className="file-tree-state">Empty folder</div>}
                {!isLoading && !error && children && <FileTree entries={children} childrenByPath={childrenByPath} expanded={expanded} loading={loading} errors={errors} onToggle={onToggle} onRetry={onRetry} onOpen={onOpen} conversationId={conversationId} depth={depth + 1} />}
              </div>
            )}
          </li>
        );
      })}
      {entries.length > visibleCount && <li><button type="button" onClick={() => setVisibleCount((count) => count + 100)}>Show more files ({entries.length - visibleCount} remaining)</button></li>}
    </ul>
  );
}

type SettingsPage = "chat" | "guild" | "audit" | "dashboard" | "settings" | "cost" | "theme" | "defaults" | "budget" | "storage" | "chatgpt";

const CHECKPOINT_AGES = [
  { days: 7, label: "Older than 7 days" },
  { days: 30, label: "Older than 30 days" },
  { days: 90, label: "Older than 90 days" },
  { days: 0, label: "All checkpoints" },
];

/** Budget status for the current UTC month; null when no budget is set. */
export function budgetStatus(costs: CostSummary | null, budget: number | null) {
  if (!budget || budget <= 0) return null;
  const month = new Date().toISOString().slice(0, 7);
  const spent = costs?.months?.find((item) => item.month === month)?.usd ?? 0;
  const ratio = spent / budget;
  return { spent, budget, ratio, level: ratio >= 1 ? "over" : ratio >= 0.8 ? "near" : "ok" } as const;
}

const usdCents = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usdSmall = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 4 });
/** Cents for normal amounts; sub-dollar amounts keep up to four decimals so they don't read as $0.00. */
const usd = { format: (value: number) => (Math.abs(value) > 0 && Math.abs(value) < 1 ? usdSmall : usdCents).format(value) };

function DefaultsPage({ config, settings, onNavigate, onChange }: {
  config: Config | null;
  settings: AppSettings;
  onNavigate: (page: SettingsPage) => void;
  onChange: (changes: AppSettingsChange) => Promise<void>;
}) {
  const selection = config ? newChatSelection(config, settings) : null;
  const providers = config?.providers.filter((item) => item.enabled && item.models.length) ?? [];
  const provider = providers.find((item) => item.id === selection?.provider);
  const model = provider?.models.find((item) => item.id === selection?.model);
  const save = (providerId: string, modelId: string, effort: string) =>
    onChange({ default_provider: providerId, default_model: modelId, default_effort: effort });
  return (
    <section className="settings-page">
      <button className="settings-back" type="button" onClick={() => onNavigate("settings")}>← Settings</button>
      <h1>New chat defaults</h1>
      <p className="settings-description">Used when you start a new chat. Existing chats keep the model and options they last used.</p>
      {!selection ? <p className="settings-description">No model provider is available.</p> : (
        <div className="settings-form">
          <label>Provider<select aria-label="Default provider" value={selection.provider} onChange={(event) => {
            const next = providers.find((item) => item.id === event.target.value);
            if (!next) return;
            const nextModel = next.models.find((item) => item.id === defaultModelId(next.models));
            void save(next.id, nextModel?.id ?? "", nextModel?.efforts.includes("medium") ? "medium" : nextModel?.efforts[0] ?? "medium");
          }}>{providers.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
          <label>Model<select aria-label="Default model" value={selection.model} onChange={(event) => {
            const next = provider?.models.find((item) => item.id === event.target.value);
            if (!next) return;
            void save(selection.provider, next.id, next.efforts.includes(selection.effort) ? selection.effort : next.efforts.includes("medium") ? "medium" : next.efforts[0]);
          }}>{orderedModels(provider?.models ?? []).map((item) => <option key={item.id} value={item.id}>{modelDisplayLabel(item)}</option>)}</select></label>
          <label>Reasoning effort<select aria-label="Default reasoning effort" value={selection.effort}
            onChange={(event) => void save(selection.provider, selection.model, event.target.value)}>
            {(model?.efforts ?? []).map((item) => <option key={item} value={item}>{reasoningEffortLabel(item)}</option>)}
          </select></label>
          <label className="settings-checkbox"><input type="checkbox" aria-label="Enable Web Search by default" checked={settings.default_web_search}
            onChange={(event) => void onChange({ default_web_search: event.target.checked })} />Web Search on by default</label>
          {settings.default_model && (
            <button className="settings-secondary" type="button" onClick={() => void onChange({ reset_default_model: true })}>
              Use the app default model
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function BudgetPage({ settings, costs, onNavigate, onChange }: {
  settings: AppSettings;
  costs: CostSummary | null;
  onNavigate: (page: SettingsPage) => void;
  onChange: (changes: AppSettingsChange) => Promise<void>;
}) {
  const [draft, setDraft] = useState(settings.monthly_budget_usd ? String(settings.monthly_budget_usd) : "");
  const [invalid, setInvalid] = useState(false);
  const status = budgetStatus(costs, settings.monthly_budget_usd);
  const month = new Date().toISOString().slice(0, 7);
  const spent = costs?.months?.find((item) => item.month === month)?.usd ?? 0;
  function save(event: FormEvent) {
    event.preventDefault();
    const value = Math.round(Number(draft) * 100) / 100;
    // Saved in cents; 0 would clear the budget, so require at least one cent.
    if (!draft.trim() || !Number.isFinite(value) || value < 0.01) {
      setInvalid(true);
      return;
    }
    void onChange({ monthly_budget_usd: value });
  }
  return (
    <section className="settings-page">
      <button className="settings-back" type="button" onClick={() => onNavigate("settings")}>← Settings</button>
      <h1>Monthly budget</h1>
      <p className="settings-description">Shows a notice above the message box at 80% and 100% of this amount. Runs are never blocked. Estimated LLM token costs, UTC months.</p>
      <form className="settings-form budget-form" onSubmit={save}>
        <label>Budget (USD)<span className="budget-input"><span aria-hidden="true">$</span>
          <input aria-label="Monthly budget in USD" inputMode="decimal" placeholder="30" value={draft}
            onChange={(event) => { setDraft(event.target.value); setInvalid(false); }} /></span></label>
        {invalid && <p className="error" role="alert">Enter an amount of at least $0.01.</p>}
        <div className="settings-actions">
          <button className="settings-primary" type="submit">Save budget</button>
          {settings.monthly_budget_usd && (
            <button className="settings-secondary" type="button" onClick={() => { setDraft(""); void onChange({ monthly_budget_usd: 0 }); }}>Remove budget</button>
          )}
        </div>
      </form>
      <div className="budget-summary">
        <div className="cost-current"><span>This month</span><strong>{usd.format(spent)}</strong></div>
        {status && (
          <div className={`budget-bar budget-${status.level}`} role="meter" aria-label="Budget used"
            aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(status.ratio * 100)}>
            <span style={{ width: `${Math.min(100, status.ratio * 100)}%` }} />
          </div>
        )}
        {status && <small>{Math.round(status.ratio * 100)}% of {usd.format(status.budget)}</small>}
      </div>
    </section>
  );
}

function StoragePage({ onNavigate }: { onNavigate: (page: SettingsPage) => void }) {
  const [usage, setUsage] = useState<StorageUsage | null>(null);
  const [age, setAge] = useState(30);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    api<StorageUsage>("/storage").then(setUsage).catch((e) => setError(String(e)));
  }, []);
  async function run(path: string, body: unknown, confirmation: string, describe: (result: { usage: StorageUsage } & Record<string, number>) => string) {
    if (!window.confirm(confirmation)) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await api<{ usage: StorageUsage } & Record<string, number>>(path, { method: "POST", body: JSON.stringify(body) });
      setUsage(result.usage);
      setMessage(describe(result));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const total = usage ? usage.checkpoints.bytes + usage.attachments.bytes + usage.database.bytes : 0;
  const ageLabel = CHECKPOINT_AGES.find((item) => item.days === age)?.label.toLowerCase() ?? "";
  return (
    <section className="settings-page">
      <button className="settings-back" type="button" onClick={() => onNavigate("settings")}>← Settings</button>
      <h1>Storage</h1>
      <p className="settings-description">App data on this computer. Your workspace files are not counted or changed here.</p>
      {!usage && !error && <p className="settings-description" role="status">Loading…</p>}
      {usage && (
        <div className="storage-list">
          <div className="storage-total"><span>Total</span><strong>{formatBytes(total)}</strong></div>
          <div className="storage-item">
            <div><strong>Checkpoints</strong><small>{usage.checkpoints.runs} runs{usage.checkpoints.oldest ? ` · oldest ${usage.checkpoints.oldest.slice(0, 10)}` : ""}</small></div>
            <span>{formatBytes(usage.checkpoints.bytes)}</span>
            <p>Used for each run’s file changes and Undo. Deleting them removes Undo and diffs for those runs.</p>
            <div className="storage-action">
              <select aria-label="Checkpoints to delete" value={age} onChange={(event) => setAge(Number(event.target.value))}>
                {CHECKPOINT_AGES.map((item) => <option key={item.days} value={item.days}>{item.label}</option>)}
              </select>
              <button type="button" disabled={busy || usage.checkpoints.runs === 0} onClick={() => void run(
                "/storage/checkpoints/prune", { older_than_days: age },
                `Delete checkpoints (${ageLabel})? Undo and diffs for those runs will no longer be available.`,
                (result) => `Deleted checkpoints for ${result.removed_runs} ${result.removed_runs === 1 ? "run" : "runs"}.`,
              )}>Delete checkpoints</button>
            </div>
          </div>
          <div className="storage-item">
            <div><strong>Attachments</strong><small>{usage.attachments.orphaned_conversations ? `${formatBytes(usage.attachments.orphaned_bytes)} from deleted chats` : "No files from deleted chats"}</small></div>
            <span>{formatBytes(usage.attachments.bytes)}</span>
            <p>Uploaded originals. Only files from chats you already deleted can be removed here.</p>
            <div className="storage-action">
              <button type="button" disabled={busy || usage.attachments.orphaned_conversations === 0} onClick={() => void run(
                "/storage/attachments/prune-orphans", {},
                `Delete ${formatBytes(usage.attachments.orphaned_bytes)} of attachments from deleted chats?`,
                (result) => `Freed ${formatBytes(result.freed_bytes)}.`,
              )}>Delete unused attachments</button>
            </div>
          </div>
          <div className="storage-item">
            <div><strong>Chat history</strong><small>Conversations, events and costs</small></div>
            <span>{formatBytes(usage.database.bytes)}</span>
          </div>
        </div>
      )}
      {message && <p className="settings-message" role="status">{message}</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

/** Shared heading of the two Settings landing tabs. */
function SettingsHeader({ page, onNavigate }: { page: SettingsPage; onNavigate: (page: SettingsPage) => void }) {
  return (
    <>
      <button className="settings-back" type="button" onClick={() => onNavigate("chat")}>← Back to chat</button>
      <h1>Settings</h1>
      <nav className="settings-tabs" aria-label="Settings sections">
        <button type="button" aria-current={page === "dashboard" ? "page" : undefined} onClick={() => onNavigate("dashboard")}>Dashboard</button>
        <button type="button" aria-current={page === "settings" ? "page" : undefined} onClick={() => onNavigate("settings")}>General</button>
      </nav>
    </>
  );
}

function SettingsPanel({
  appearance,
  onAppearanceChange,
  page,
  config,
  settings,
  costs,
  refreshKey,
  onNavigate,
  onChange,
  onRefresh,
}: {
  appearance: Appearance;
  onAppearanceChange: (value: Appearance) => void;
  page: SettingsPage;
  config: Config | null;
  settings: AppSettings;
  costs: CostSummary | null;
  /** Changes when a run finishes, so the dashboard reloads its totals. */
  refreshKey: number;
  onNavigate: (page: SettingsPage) => void;
  onChange: (changes: AppSettingsChange) => Promise<void>;
  onRefresh: () => Promise<void>;
}) {
  if (page === "dashboard") return (
    <section className="settings-page">
      <SettingsHeader page={page} onNavigate={onNavigate} />
      <UsageDashboard
        budget={budgetStatus(costs, settings.monthly_budget_usd)}
        refreshKey={refreshKey}
        labelFor={(providerId, modelId) => {
          const provider = config?.providers.find((item) => item.id === providerId);
          const model = provider?.models.find((item) => item.id === modelId);
          return `${model ? modelDisplayLabel(model) : modelId}${provider ? ` · ${provider.label}` : ""}`;
        }}
        onSetBudget={() => onNavigate("budget")}
      />
    </section>
  );
  if (page === "chatgpt") return <ChatGPTConnection onRefresh={onRefresh} onBack={() => onNavigate("settings")} />;
  if (page === "defaults") return <DefaultsPage config={config} settings={settings} onNavigate={onNavigate} onChange={onChange} />;
  if (page === "budget") return <BudgetPage settings={settings} costs={costs} onNavigate={onNavigate} onChange={onChange} />;
  if (page === "storage") return <StoragePage onNavigate={onNavigate} />;
  const provider = config?.providers.find((item) => item.id === settings.title_provider);
  const presets = ["#25262A", "#315C47", "#315B7A", "#5B4B8A", "#8A493D", "#B78A2B"];
  const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 4, maximumFractionDigits: 6 });
  const currentMonth = new Date().toISOString().slice(0, 7);
  const current = costs?.months?.find((item) => item.month === currentMonth)?.usd || 0;
  if (page === "cost") return (
    <section className="settings-page">
      <button className="settings-back" type="button" onClick={() => onNavigate("settings")}>← Settings</button>
      <h1>Cost</h1>
      <p className="settings-description">Monthly estimated LLM token costs in USD.</p>
      <div className="cost-current"><span>This month</span><strong>{money.format(current)}</strong></div>
      <div className="cost-notes"><span>Estimated</span><span>LLM token costs only</span><span>Tool fees excluded</span><span>ChatGPT plan usage excluded</span><span>UTC</span></div>
      <div className="cost-list" aria-label="Monthly costs">
        {(costs?.months || []).map((item) => <div className="cost-row" key={item.month}><span>{item.month}</span><strong>{money.format(item.usd)}</strong></div>)}
      </div>
    </section>
  );
  if (page === "theme") return (
    <section className="settings-page">
      <button className="settings-back" type="button" onClick={() => onNavigate("settings")}>← Settings</button>
      <h1>Theme color</h1>
      <p className="settings-description">Applied to your message boxes and the send button.</p>
      <div className="theme-swatches" aria-label="Theme color presets">
        {presets.map((color) => <button key={color} type="button" aria-label={`Use ${color}`} aria-pressed={settings.theme_color === color} style={{ backgroundColor: color }} onClick={() => void onChange({ theme_color: color })} />)}
      </div>
      <label className="custom-color">Custom color<input type="color" aria-label="Custom theme color" value={settings.theme_color} onChange={(event) => void onChange({ theme_color: event.target.value.toUpperCase() })} /><code>{settings.theme_color}</code></label>
      <div className="theme-preview"><div className="user-message"><p>Theme preview</p></div><button className="send" type="button" aria-label="Theme preview send"><Icon name="arrow-up" size={17} /></button></div>
    </section>
  );
  return (
    <section className="settings-page">
      <SettingsHeader page={page} onNavigate={onNavigate} />
      <div className="appearance-setting">
        <label htmlFor="appearance">Appearance</label>
        <p className="settings-description" id="appearance-description">Choose how Orchestrator looks in this browser.</p>
        <select id="appearance" aria-describedby="appearance-description" value={appearance} onChange={(event) => onAppearanceChange(event.target.value as Appearance)}>
          <option value="system">System</option>
          <option value="light">Light</option>
          <option value="dark">Dark</option>
        </select>
      </div>
      <div className="title-model-setting">
        <h2>Title model</h2>
        <p className="settings-description">Generates a concise title from the first message.</p>
        <div className="title-model-controls">
          <label>Provider<select aria-label="Title provider" value={settings.title_provider} onChange={(event) => {
            const nextProvider = config?.providers.find((item) => item.id === event.target.value);
            const nextModel = nextProvider?.models[0]?.id;
            if (nextModel) void onChange({ title_provider: event.target.value, title_model: nextModel });
          }}>{config?.providers.map((item) => <option key={item.id} value={item.id} disabled={!item.enabled}>{item.label}{!item.enabled ? " (unavailable)" : ""}</option>)}</select></label>
          <label>Model<select aria-label="Title model" value={settings.title_model} onChange={(event) => void onChange({ title_provider: settings.title_provider, title_model: event.target.value })}>{orderedModels(provider?.models || []).map((item) => <option key={item.id} value={item.id}>{modelDisplayLabel(item)}{item.id !== item.model ? ` · ${item.deployment || item.id}` : ""}</option>)}</select></label>
        </div>
      </div>
      <div className="settings-links">
        {(() => {
          const selection = config ? newChatSelection(config, settings) : null;
          const chosen = config?.providers.find((item) => item.id === selection?.provider)?.models.find((item) => item.id === selection?.model);
          const summary = chosen ? `${modelDisplayLabel(chosen)} · ${reasoningEffortLabel(selection!.effort)}${settings.default_web_search ? " · Web Search" : ""}` : "App default";
          return <button type="button" onClick={() => onNavigate("defaults")}><span><strong>New chat defaults</strong><small>{summary}</small></span><Icon name="chevron-right" /></button>;
        })()}
        {config?.providers.some((item) => item.id === "chatgpt") && <button type="button" onClick={() => onNavigate("chatgpt")}><span><strong>ChatGPT connection</strong><small>{config.providers.find((item) => item.id === "chatgpt")?.enabled ? "Connected · Uses your ChatGPT plan" : "Connect your ChatGPT account"}</small></span><Icon name="chevron-right" /></button>}
        <button type="button" onClick={() => onNavigate("budget")}><span><strong>Monthly budget</strong><small>{settings.monthly_budget_usd ? `${usd.format(settings.monthly_budget_usd)} per month` : "Not set"}</small></span><Icon name="chevron-right" /></button>
        <button type="button" onClick={() => onNavigate("cost")}><span><strong>Cost</strong><small>Monthly estimated usage</small></span><Icon name="chevron-right" /></button>
        <button type="button" onClick={() => onNavigate("storage")}><span><strong>Storage</strong><small>Checkpoints, attachments and history</small></span><Icon name="chevron-right" /></button>
        <button type="button" onClick={() => onNavigate("theme")}><span><strong>Theme color</strong><small>{settings.theme_color}</small></span><Icon name="chevron-right" /></button>
      </div>
    </section>
  );
}

function Choices({
  label,
  items,
  selected,
  change,
  disabled,
}: {
  label: string;
  items: Named[];
  selected: string[];
  change: (ids: string[]) => void;
  disabled: boolean;
}) {
  if (!items.length) return null;
  return (
    <fieldset disabled={disabled}>
      <legend>{label}</legend>
      {items.map((item) => (
        <button
          className={`tool-option ${selected.includes(item.id) ? "is-selected" : ""}`}
          key={item.id}
          type="button"
          aria-pressed={selected.includes(item.id)}
          disabled={disabled}
          onClick={() => change(selected.includes(item.id)
            ? selected.filter((id) => id !== item.id)
            : [...selected, item.id])}
        >
          <Icon name="spark" />
          <span>{item.label}</span>
          {selected.includes(item.id) && <Icon name="check" size={16} />}
        </button>
      ))}
    </fieldset>
  );
}

function WorkGroup({ actions, timeline, status, active }: {
  actions: AgentEvent[];
  timeline: AgentEvent[];
  status: string;
  active: boolean;
}) {
  const category = (action: AgentEvent) => action.type === "command" ? "command" :
    action.type === "patch" ? "edit" :
    action.type === "image_view" ? "image" :
    action.type === "approval" ? "approval" :
      action.data.type === "web_search_call" ? "web" : "tool";
  const categories = [...new Set(actions.map(category))];
  const commandDone = (action: AgentEvent) => timeline.find((event) =>
    event.type === "command_done" && event.data.call_id === action.data.call_id &&
    event.data.index === action.data.index);
  const toolResult = (action: AgentEvent) => timeline.find((event) =>
    event.type === "tool_result" && event.data.id === action.data.id);
  const patchDone = (action: AgentEvent) => timeline.find((event) =>
    event.type === "patch_done" && event.data.call_id === action.data.call_id);
  const imageDone = (action: AgentEvent) => timeline.find((event) =>
    event.type === "image_view_done" && event.data.call_id === action.data.call_id);
  const runningCommand = !terminal(status) ? [...actions].reverse().find((action) =>
    action.type === "command" && !commandDone(action)) : undefined;
  const labels = categories.map((kind) => {
    const matching = actions.filter((action) => category(action) === kind);
    const running = !terminal(status) && matching.some((action) =>
      kind === "command" ? !commandDone(action) : kind === "edit" ? !patchDone(action) :
        kind === "image" ? !imageDone(action) :
        kind !== "approval" && !toolResult(action));
    const label = kind === "command" ? (running ? "Running commands" : "Ran commands") :
      kind === "edit" ? (running ? "Editing files" : "Edited files") :
      kind === "image" ? (running ? "Viewing images" : "Viewed images") :
      kind === "web" ? (running ? "Searching web" : "Searched web") :
        kind === "tool" ? (running ? "Using external tools" : "Used external tools") : "Requested approval";
    return { kind, label, running };
  });
  return (
    <details className="work-group">
      <summary>
        <span className="work-chevron" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>
        <span className="work-summary-content">
          {labels.map(({ kind, label, running }, index) => (
            <span key={kind}>
              {index > 0 && ", "}
              <span className={active && running ? "activity-shimmer" : undefined}>{label}</span>
            </span>
          ))}
          {runningCommand && (
            <span className="work-command-preview" title={text(runningCommand.data.command)}>
              {" "}{text(runningCommand.data.command).replace(/\s+/g, " ").trim()}
            </span>
          )}
        </span>
      </summary>
      <div className="work-details">
        {actions.map((action) => {
          if (action.type === "command") {
            const output = timeline.filter((event) => event.type === "command_output" &&
              event.data.call_id === action.data.call_id && event.data.index === action.data.index);
            const done = commandDone(action);
            const outcome = done?.data.outcome as Record<string, unknown> | undefined;
            const timeoutSeconds = outcome?.timeout_seconds ?? action.data.timeout_seconds;
            const result = outcome?.type === "exit" ? `Exit code ${text(outcome.exit_code)}` :
              outcome?.type === "timeout" ? `Command timed out${timeoutSeconds != null ? ` (limit: ${text(timeoutSeconds)}s)` : ""}` :
              outcome?.type ? text(outcome.type) : done ? "Completed" : terminal(status) ? "Interrupted" : "Running…";
            return (
              <div className="work-detail" key={action.seq}>
                <div className="work-detail-title">Command</div>
                <pre className="command-code">$ {text(action.data.command)}</pre>
                {output.length > 0 && <pre className="command-output">{output.map((event) => text(event.data.text)).join("")}</pre>}
                <small>{result}</small>
              </div>
            );
          }
          if (action.type === "patch") {
            const done = patchDone(action);
            const operation = text(action.data.operation);
            const verb = operation === "create_file" ? "Create" : operation === "delete_file" ? "Delete" : "Edit";
            return (
              <div className="work-detail" key={action.seq}>
                <div className="work-detail-title">{verb} · {text(done?.data.path || action.data.path)}</div>
                {Boolean(done?.data.diff) && <DiffView diff={text(done?.data.diff)} dark />}
                <small>
                  {done ? (done.data.status === "completed" ? text(done.data.output) : `Failed: ${text(done.data.output)}`) :
                    terminal(status) ? "Interrupted" : "Applying…"}
                </small>
              </div>
            );
          }
          if (action.type === "image_view") {
            const done = imageDone(action);
            const thumbnail = text(done?.data.thumbnail);
            const size = done?.data.width ? `${text(done.data.width)}×${text(done.data.height)}` : "";
            return (
              <div className="work-detail" key={action.seq}>
                <div className="work-detail-title">View image · {text(done?.data.path || action.data.path)}</div>
                {thumbnail.startsWith("data:image/") && (
                  <img className="image-view-thumbnail" src={thumbnail} alt={`Image viewed by the model: ${text(done?.data.path)}`} />
                )}
                <small>
                  {done ? (done.data.status === "completed" ? [size, text(done.data.mime)].filter(Boolean).join(" · ") :
                    `Failed: ${text(done.data.output)}`) : terminal(status) ? "Interrupted" : "Loading…"}
                </small>
              </div>
            );
          }
          if (action.type === "tool") {
            const result = toolResult(action);
            const title = action.data.type === "web_search_call" ? "Web search" :
              text(action.data.name || action.data.server_label || "External tool");
            return (
              <div className="work-detail" key={action.seq}>
                <div className="work-detail-title">{title}</div>
                {Boolean(result?.data.output || result?.data.error) &&
                  <pre className="command-output">{text(result?.data.output || result?.data.error)}</pre>}
                {Boolean(result?.data.status) && <small>{text(result?.data.status)}</small>}
              </div>
            );
          }
          return (
            <div className="work-detail" key={action.seq}>
              <div className="work-detail-title">Approval requested</div>
              <small>{text(action.data.server_label || "External tool")} / {text(action.data.name)}</small>
            </div>
          );
        })}
      </div>
    </details>
  );
}

/** Unified diff with per-line coloring; file headers are omitted. */
export function DiffView({ diff, dark = false }: { diff: string; dark?: boolean }) {
  const lines = diff.split("\n").filter((line) =>
    !/^(diff --git|index |--- |\+\+\+ |new file mode|deleted file mode|old mode|new mode)/.test(line));
  return (
    <pre className={`diff-view${dark ? " diff-dark" : ""}`}>
      {lines.map((line, index) => (
        <span key={index} className={line.startsWith("@@") ? "diff-hunk" : line.startsWith("+") ? "diff-add" :
          line.startsWith("-") ? "diff-del" : undefined}>{line || " "}{"\n"}</span>
      ))}
    </pre>
  );
}

interface ChangedFile { path: string; status: string; added: number | null; removed: number | null; binary: boolean }
interface RunChangesState { available: boolean; reverted?: boolean; files: ChangedFile[]; skipped_count?: number; undo_available?: boolean; undo_warning?: string }

/** Files changed by a finished run, with per-file diffs and checkpoint undo. */
export function RunChanges({ runId, timeline, onFilesChanged }: { runId: string; timeline: AgentEvent[]; onFilesChanged?: () => void }) {
  const ready = timeline.some((event) => event.type === "checkpoint" && event.data.name === "after" && !event.data.error);
  const [state, setState] = useState<RunChangesState | null>(null);
  const [diffs, setDiffs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    api<RunChangesState>(`/runs/${runId}/changes`).then((value) => { if (!cancelled) setState(value); })
      .catch((e) => { if (!cancelled) setError(String(e)); });
    return () => { cancelled = true; };
  }, [ready, runId]);
  if (!ready || !state?.available || (state.files.length === 0 && !state.skipped_count && !state.undo_warning)) return error ? <p role="alert" className="error">{error}</p> : null;
  const unbackedChanges = state.skipped_count ? timeline
    .filter((event) => event.type === "artifacts")
    .flatMap((event) => Array.isArray(event.data.files) ? event.data.files as { path: string }[] : [])
    .filter((file) => !state.files.some((covered) => covered.path === file.path)) : [];
  const warnings = <>
    {unbackedChanges.length > 0 && <p className="run-changes-note" role="status">Changed files without a complete backup: {[...new Set(unbackedChanges.map((file) => file.path))].join(", ")}. Undo cannot restore these files.</p>}
    {Boolean(state.skipped_count) && (
      <small className="run-changes-note" role="status">{state.skipped_count} {state.skipped_count === 1 ? "file was" : "files were"} not fully saved in both checkpoints. Undo will leave {state.skipped_count === 1 ? "it" : "them"} unchanged.</small>
    )}
    {state.undo_warning && <p role="alert" className="run-changes-note">{state.undo_warning}</p>}
  </>;
  if (state.files.length === 0) return warnings;
  const added = state.files.reduce((sum, file) => sum + (file.added ?? 0), 0);
  const removed = state.files.reduce((sum, file) => sum + (file.removed ?? 0), 0);
  async function toggle(path: string, open: boolean) {
    if (!open || diffs[path] !== undefined) return;
    try {
      const result = await api<{ diff: string }>(`/runs/${runId}/diff?path=${encodeURIComponent(path)}`);
      setDiffs((current) => ({ ...current, [path]: result.diff }));
    } catch (e) {
      setDiffs((current) => ({ ...current, [path]: `Could not load diff: ${String(e)}` }));
    }
  }
  async function revert() {
    if (!window.confirm(`Undo this run's changes to ${state!.files.length} ${state!.files.length === 1 ? 'file' : 'files'}?`)) return;
    setBusy(true);
    setError("");
    try {
      let response = await fetch(`/api/runs/${runId}/revert`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}),
      });
      if (response.status === 409) {
        const body = await response.json();
        const conflicts: string[] = body.detail?.conflicts ?? [];
        if (!window.confirm(`These files changed after the run:\n${conflicts.slice(0, 10).join("\n")}\n\nOverwrite them with the state before the run?`)) return;
        response = await fetch(`/api/runs/${runId}/revert`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ force: true }),
        });
      }
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(typeof body.detail === "string" ? body.detail : `Request failed (${response.status})`);
      }
      onFilesChanged?.();
      setState(await api<RunChangesState>(`/runs/${runId}/changes`));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="run-changes" aria-label="Changed files">
      <header>
        <strong>{state.files.length} {state.files.length === 1 ? "file" : "files"} changed</strong>
        <span className="diff-count-add">+{added}</span>
        <span className="diff-count-del">−{removed}</span>
        {state.reverted ? <span className="run-changes-reverted">Reverted</span> : state.undo_available !== false && state.files.length > 0 && (
          <button type="button" className="run-changes-undo" disabled={busy} onClick={() => void revert()}>
            {busy ? "Undoing…" : "Undo"}
          </button>
        )}
      </header>
      <ul>
        {state.files.map((file) => (
          <li key={file.path}>
            <details onToggle={(event) => void toggle(file.path, event.currentTarget.open)}>
              <summary>
                <span className={`change-status change-${file.status}`}>{file.status === "added" ? "A" : file.status === "deleted" ? "D" : "M"}</span>
                <span className="change-path" title={file.path}>{file.path}</span>
                {file.binary ? <small>binary</small> : (
                  <small><span className="diff-count-add">+{file.added}</span> <span className="diff-count-del">−{file.removed}</span></small>
                )}
              </summary>
              {diffs[file.path] === undefined ? <p className="change-loading">Loading…</p> :
                file.binary ? <p className="change-loading">Binary file</p> : <DiffView diff={diffs[file.path]} />}
            </details>
          </li>
        ))}
      </ul>
      {warnings}
      {error && <p role="alert" className="error">{error}</p>}
    </section>
  );
}

function formatTokens(value: number) {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 2)}M`;
  if (value >= 1000) return `${(value / 1000).toFixed(value >= 100_000 ? 0 : 1)}K`;
  return String(value);
}

/** Context fill relative to the auto-compaction threshold, with the model limit in the tooltip. */
/** Shown both in Activity and, once finished, as a persistent divider in the turn. */
function CompactionNotice({ compaction, active }: { compaction: Compaction; active: boolean }) {
  const sizes = compaction.before && compaction.after
    ? ` · ${formatTokens(compaction.before)} → ${formatTokens(compaction.after)} tokens`
    : compaction.before ? ` · ${formatTokens(compaction.before)} tokens` : "";
  const label = compaction.done ? "Context automatically compacted" : active ? "Compacting context…" : "Context compaction interrupted";
  return (
    <div className={`compaction-notice${compaction.done ? "" : " is-running"}`} role={compaction.done ? undefined : "status"}
      title={compaction.threshold ? `Compacts when the context reaches ${formatTokens(compaction.threshold)} tokens` : undefined}>
      <span className="compaction-line" aria-hidden="true" />
      <span className={active && !compaction.done ? "activity-shimmer" : undefined}>{label}{sizes}</span>
      <span className="compaction-line" aria-hidden="true" />
    </div>
  );
}

export function ContextRing({ tokens, compacted, compacting = false, threshold, modelLimit }: {
  tokens: number | null;
  compacted: boolean;
  compacting?: boolean;
  threshold: number;
  modelLimit?: number;
}) {
  const limit = Math.min(threshold, modelLimit ?? threshold);
  const ratio = tokens === null ? 0 : Math.min(1, tokens / limit);
  const percent = Math.round(ratio * 100);
  const level = ratio >= 0.9 ? "high" : ratio >= 0.7 ? "medium" : "low";
  const radius = 7;
  const circumference = 2 * Math.PI * radius;
  const label = compacting
    ? "Compacting the conversation context…"
    : tokens === null
    ? "Context compacted; usage updates after the next response"
    : `Context ${percent}% used · ${formatTokens(tokens)} / ${formatTokens(limit)} tokens before auto-compaction` +
      (modelLimit ? ` · model input limit ${formatTokens(modelLimit)}` : "") +
      (compacted ? " · compacted earlier" : "");
  return (
    <span className={`context-ring context-ring-${level}${compacting ? " is-compacting" : ""}`} role="img" aria-label={label} data-tooltip={label} tabIndex={0}>
      <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
        <circle className="context-ring-track" cx="10" cy="10" r={radius} />
        <circle className="context-ring-value" cx="10" cy="10" r={radius}
          strokeDasharray={circumference} strokeDashoffset={circumference * (1 - ratio)} />
      </svg>
      <span className="context-ring-text">{compacting ? "Compacting" : tokens === null ? "—" : `${percent}%`}</span>
    </span>
  );
}

const PREVIEWABLE_IMAGE = /^image\/(png|jpeg|gif|webp)$/;

/** Files sent with a message; each chip downloads the original upload. */
function RunAttachments({ run }: { run: Run }) {
  const attachments = run.attachments ?? [];
  const missing = run.request.attachment_ids.length - attachments.length;
  if (!attachments.length && missing <= 0) return null;
  return (
    <ul className="message-attachments" aria-label="Attachments">
      {attachments.map((attachment) => {
        const url = `/api/conversations/${encodeURIComponent(run.conversation_id)}/attachments/${encodeURIComponent(attachment.id)}`;
        return (
          <li key={attachment.id}>
            <a className="message-attachment" href={url} download={attachment.name} title={`${attachment.name} — Download`}>
              {PREVIEWABLE_IMAGE.test(attachment.content_type)
                ? <img className="message-attachment-preview" src={url} alt="" loading="lazy" />
                : <FileTypeIcon name={attachment.name} />}
              <span className="message-attachment-text">
                <span className="message-attachment-name">{attachment.name}</span>
                <small>
                  {formatFileSize(attachment.size)}
                  {attachment.direct && <span className="message-attachment-direct"> · Sent to model</span>}
                </small>
              </span>
            </a>
          </li>
        );
      })}
      {missing > 0 && <li className="message-attachment-missing">{missing} unavailable {missing === 1 ? "attachment" : "attachments"}</li>}
    </ul>
  );
}

function ReasoningGroup({ block, active }: { block: ReasoningBlock; active: boolean }) {
  const latest = reasoningTitle(block.parts[block.parts.length - 1]);
  return (
    <details className="work-group reasoning-group">
      <summary>
        <span className="work-chevron" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>
        <span className="work-summary-content">
          <span className={active ? "activity-shimmer" : undefined}>{active ? "Thinking" : "Thought"}</span>
          {latest && <span className="work-command-preview" title={latest}>{latest}</span>}
        </span>
      </summary>
      <div className="reasoning-details">
        {block.parts.map((part, index) => (
          <MarkdownContent key={index} content={part} />
        ))}
      </div>
    </details>
  );
}

export function RunView({
  run,
  timeline,
  onApproval,
  onFilesChanged,
}: {
  run: Run;
  timeline: AgentEvent[];
  onApproval: (id: string, approve: boolean) => Promise<void>;
  onFilesChanged?: () => void;
}) {
  const [clock, setClock] = useState(Date.now());
  const [pending, setPending] = useState<string | null>(null);
  const [approvalError, setApprovalError] = useState("");
  const finalStart = finalAnswerStart(timeline);
  const [activityOpen, setActivityOpen] = useState(run.status !== "completed" && finalStart === null);
  const autoClosedFor = useRef<number | null>(finalStart);
  useEffect(() => {
    if (terminal(run.status)) return;
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [run.status]);
  useLayoutEffect(() => {
    if (finalStart !== null && autoClosedFor.current !== finalStart) {
      autoClosedFor.current = finalStart;
      setActivityOpen(false);
    }
  }, [finalStart]);
  useEffect(() => {
    if (run.status === "completed" && finalStart === null) setActivityOpen(false);
    else if (["failed", "stopped"].includes(run.status)) setActivityOpen(true);
  }, [run.status, finalStart]);
  const blocks = messageBlocks(timeline, run.status);
  const activity = activityEntries(timeline, blocks, run.status, reasoningBlocks(timeline));
  const answerBlocks = blocks.filter((block) => block.final || (run.status === "completed" && !block.progress));
  const userMessage = run.request.input || "Work with attached files";
  const interruption = timeline.find((event) => event.type === "status" && text(event.data.label).startsWith("Interrupted by"));
  const assistantMessage = answerBlocks.map((block) => block.content).join("\n\n");
  const approvals = timeline.filter(
    (e) =>
      e.type === "approval" &&
      !timeline.some(
        (r) =>
          r.type === "approval_resolved" && r.data.request_id === e.data.id,
      ),
  );
  const active = !terminal(run.status) && run.status !== "approval_wait" && approvals.length === 0;
  const seconds = Math.max(
    0,
    Math.round(
      ((terminal(run.status) ? Date.parse(run.updated_at) : clock) -
        Date.parse(run.created_at)) /
        1000,
    ),
  );
  async function approve(id: string, yes: boolean) {
    setPending(id);
    setApprovalError("");
    try {
      await onApproval(id, yes);
    } catch (e) {
      setApprovalError(String(e));
    } finally {
      setPending(null);
    }
  }
  return (
    <article className="turn">
      <div className="user-message-wrap">
        <RunAttachments run={run} />
        <div className="user-message">
          <p dir="auto">{userMessage}</p>
        </div>
        <CopyButton content={userMessage} tooltip="Copy message" />
      </div>
      <div className="assistant-message">
        <details
          className="activity"
          open={activityOpen}
        >
          <summary onClick={(event) => {
            event.preventDefault();
            setActivityOpen((open) => !open);
          }}>
            <span className="activity-label" role={terminal(run.status) ? undefined : "status"}>
              {interruption ? "Interrupted after" : run.status === "failed" ? "Failed after" : run.status === "stopped" ? "Stopped after" : run.status === "completed" ? "Worked for" : "Working for"} {elapsedLabel(seconds)}
            </span>
            <span className="activity-chevron" aria-hidden="true"><Icon name="chevron-right" size={15} /></span>
          </summary>
          <div className="activity-body">
            {activity.map((entry) => entry.kind === "message" ? (
              <div className="activity-message" key={entry.block.key}>
                <MarkdownContent conversationId={run.conversation_id} content={entry.block.content} />
              </div>
            ) : entry.kind === "compaction" ? (
              <CompactionNotice key={`compaction-${entry.seq}`} compaction={entry.compaction} active={active} />
            ) : entry.kind === "reasoning" ? (
              <ReasoningGroup key={`reasoning-${entry.block.key}`} block={entry.block}
                active={active && reasoningActive(entry.block, timeline, run.status)} />
            ) : (
              <WorkGroup key={entry.seq} actions={entry.actions} timeline={timeline} status={run.status} active={active} />
            ))}
          </div>
        </details>
        {!activityOpen && compactions(timeline).filter((item) => item.done).map((item) => (
          <CompactionNotice key={`compaction-summary-${item.seq}`} compaction={item} active={false} />
        ))}
        {answerBlocks.map((block) => (
          <div className="answer-block" key={block.key}><MarkdownContent conversationId={run.conversation_id} content={block.content} /></div>
        ))}
        {assistantMessage && <CopyButton content={assistantMessage} tooltip="Copy response" />}
        {terminal(run.status) && <RunChanges runId={run.id} timeline={timeline} onFilesChanged={onFilesChanged} />}
        {!terminal(run.status) &&
          approvals.map((e) => (
            <div className="approval" key={e.seq}>
              <strong>Approve external tool</strong>
              <p>
                {text(e.data.server_label)} / {text(e.data.name)}
              </p>
              <pre>{text(e.data.arguments)}</pre>
              <button
                disabled={pending !== null}
                onClick={() => void approve(text(e.data.id), true)}
              >
                Allow
              </button>
              <button
                disabled={pending !== null}
                onClick={() => void approve(text(e.data.id), false)}
              >
                Deny
              </button>
            </div>
          ))}
        {approvalError && (
          <p role="alert" className="error">
            {approvalError}
          </p>
        )}
        {interruption && <p role="alert" className="error">{text(interruption.data.label)}</p>}
        {timeline
          .filter((e) => e.type === "error")
          .map((e) => (
            <p role="alert" className="error" key={e.seq}>
              {text(e.data.message)}
            </p>
          ))}
      </div>
    </article>
  );
}

export function App() {
  const [appearance, changeAppearance] = useAppearance();
  const [config, setConfig] = useState<Config | null>(null);
  const latestConfig = useRef(config);
  latestConfig.current = config;
  const [appSettings, setAppSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const latestSettings = useRef(appSettings);
  latestSettings.current = appSettings;
  const [settingsPage, setSettingsPage] = useState<SettingsPage>("chat");
  const [auditProject, setAuditProject] = useState("");
  // Per project: the chat that receives audit decision drafts.
  const [auditChats, setAuditChats] = useState<Record<string, string>>({});
  // Per conversation: a Skill to select once its history has loaded.
  const pendingSkills = useRef<Record<string, string>>({});
  const [costs, setCosts] = useState<CostSummary | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const conversationRefresh = useRef<AbortController | null>(null);
  const readRequests = useRef(new Map<string, AbortController>());
  const pendingPins = useRef(new Map<string, boolean>());
  const pendingDeletes = useRef(new Set<string>());
  const [deletingIds, setDeletingIds] = useState<string[]>([]);
  const readRetryTimer = useRef<ReturnType<typeof setTimeout>>();
  const [readRetry, setReadRetry] = useState(0);
  const [foreground, setForeground] = useState(() => document.visibilityState === "visible" && document.hasFocus());
  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState<Conversation[] | null>(null);
  // IME composition (Japanese input) must not search unconverted kana or romaji.
  const [searchComposing, setSearchComposing] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [expandedProjects, setExpandedProjects] = useState<string[]>([]);
  const [historyVisibleCounts, setHistoryVisibleCounts] = useState<Record<string, number>>({});
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const stored = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
    return Number.isFinite(stored) && stored >= MIN_SIDEBAR_WIDTH && stored <= MAX_SIDEBAR_WIDTH
      ? stored
      : 236;
  });
  const [resizingSidebar, setResizingSidebar] = useState(false);
  const [filesWidth, setFilesWidth] = useState(() => {
    const stored = Number(localStorage.getItem(FILES_WIDTH_KEY));
    return Number.isFinite(stored) && stored >= MIN_FILES_WIDTH && stored <= MAX_FILES_WIDTH
      ? stored
      : window.innerWidth >= 1500 ? 310 : 270;
  });
  const [resizingFiles, setResizingFiles] = useState(false);
  const [pinPending, setPinPending] = useState<string[]>([]);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [cid, setCid] = useState(
    localStorage.getItem("workspace-conversation") || "",
  );
  const [workspace, setWorkspace] = useState(
    localStorage.getItem(LAST_PROJECT_KEY) || "",
  );
  const [provider, setProvider] = useState("openai");
  const [model, setModel] = useState(DEFAULT_MODEL);
  const [effort, setEffort] = useState("medium");
  const [skills, setSkills] = useState<string[]>([]);
  const [resources, setResources] = useState<string[]>([]);
  const [mcps, setMcps] = useState<string[]>([]);
  const [web, setWeb] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, { input: string; attachments: Attachment[]; direct: string[] }>>({});
  const emptyDraft = { input: "", attachments: [] as Attachment[], direct: [] as string[] };
  const { input, attachments, direct } = drafts[cid] || emptyDraft;
  function setInput(value: string) {
    setDrafts((old) => ({ ...old, [cid]: { ...(old[cid] || emptyDraft), input: value } }));
  }
  function setAttachments(value: Attachment[] | ((old: Attachment[]) => Attachment[])) {
    setDrafts((old) => {
      const draft = old[cid] || emptyDraft;
      return { ...old, [cid]: { ...draft, attachments: typeof value === "function" ? value(draft.attachments) : value } };
    });
  }
  function setDirect(value: string[] | ((old: string[]) => string[])) {
    setDrafts((old) => {
      const draft = old[cid] || emptyDraft;
      return { ...old, [cid]: { ...draft, direct: typeof value === "function" ? value(draft.direct) : value } };
    });
  }
  const [skillMention, setSkillMention] = useState<SkillMention | null>(null);
  const [skillOption, setSkillOption] = useState(0);
  const [runs, setRuns] = useState<Run[]>([]);
  const [timelines, setTimelines] = useState<Record<string, AgentEvent[]>>({});
  const [filesByPath, setFilesByPath] = useState<Record<string, WorkspaceFile[]>>({});
  const [expandedFolders, setExpandedFolders] = useState<string[]>([]);
  const [loadingFolders, setLoadingFolders] = useState<string[]>([]);
  const [fileErrors, setFileErrors] = useState<Record<string, string>>({});
  const [showFiles, setShowFiles] = useState(() => window.innerWidth > 1100);
  const [editingFile, setEditingFile] = useState<{ conversationId: string; path: string } | null>(null);
  const [terminalMounted, setTerminalMounted] = useState(false);
  const [terminalVisible, setTerminalVisible] = useState(false);
  const [terminalHeight, setTerminalHeight] = useState(() => {
    const stored = Number(localStorage.getItem(TERMINAL_HEIGHT_KEY));
    return clampTerminalHeight(stored > 0 ? stored : 300);
  });
  const [fileRevision, setFileRevision] = useState(0);
  const [error, setError] = useState("");
  const [connection, setConnection] = useState("");
  const [busy, setBusy] = useState(false);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [draggingPath, setDraggingPath] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const [loadedCid, setLoadedCid] = useState("");
  const filesToggle = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const messageInput = useRef<HTMLTextAreaElement>(null);
  const composerBox = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const fileConversation = useRef("");
  const fileRequestIds = useRef<Record<string, number>>({});
  const dragDepth = useRef(0);
  const plusWrap = useRef<HTMLDivElement>(null);
  const runSubscription = useRef<{ conversationId: string; start: (run: Run) => void } | null>(null);
  const selectedConversation = useRef(cid);
  selectedConversation.current = cid;
  const pendingSelection = useRef<number | null>(null);
  const chatContent = useRef<HTMLDivElement>(null);
  const scrollSnapshot = useRef({ top: 0, height: 0, viewport: 0 });
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const current = conversations.find((c) => c.id === cid);
  const currentWorkspace = config?.workspaces.find(
    (w) => w.id === (current?.workspace_id || workspace),
  );
  const auditWorkspace = config?.workspaces.find((w) => w.id === auditProject);
  const terminalAvailable = settingsPage === "chat" && Boolean(currentWorkspace);
  const activeRun = runs.find((r) => !terminal(r.status)) || (
    current?.active_run && !runs.some((run) => run.id === current.active_run?.id)
      ? current.active_run : undefined
  );
  const missingRunIds = [current?.active_run?.id, current?.latest_finished_run?.id]
    .filter((id) => id && !runs.some((run) => run.id === id)).join(",");
  const active = Boolean(activeRun);
  const deletingCurrent = deletingIds.includes(cid);
  const selectedProvider = config?.providers.find((p) => p.id === provider);
  const configReady = Boolean(config);
  const providerModels = selectedProvider?.models || [];
  const models = providerModels.filter((item) => provider !== "azure_openai" || !current?.azure_connection_id || item.connection_id === current.azure_connection_id);
  const hasOtherConnections = provider === "azure_openai" && models.length < providerModels.length;
  const selectedModel = models.find((m) => m.id === model);
  const selectedTools = [
    ...(web ? [{ key: "web", label: "Web Search", icon: "globe" as const, remove: () => setWeb(false) }] : []),
    ...skills.map((id) => ({ key: `skill-${id}`, label: config?.skills.find((item) => item.id === id)?.label || id, icon: "spark" as const, remove: () => setSkills((old) => old.filter((value) => value !== id)) })),
    ...resources.map((id) => ({ key: `resource-${id}`, label: config?.resources.find((item) => item.id === id)?.label || id, icon: "spark" as const, remove: () => setResources((old) => old.filter((value) => value !== id)) })),
    ...mcps.map((id) => ({ key: `mcp-${id}`, label: config?.mcp_servers.find((item) => item.id === id)?.label || id, icon: "spark" as const, remove: () => setMcps((old) => old.filter((value) => value !== id)) })),
  ];
  const skillMatches = skillMention ? matchingSkills(config?.skills || [], skillMention.query) : [];
  const skillMentionOpen = Boolean(skillMention && skillMatches.length && !busy && !active);
  const activeSkillOption = Math.min(skillOption, Math.max(0, skillMatches.length - 1));
  const canSend = Boolean(
    selectedProvider?.enabled && selectedModel && cid && loadedCid === cid &&
    !busy && !active && !deletingCurrent && (input.trim() || attachments.length),
  );
  // A chat without runs starts with the composer centered; it settles at the bottom once a run exists.
  const newChat = Boolean(cid && loadedCid === cid && runs.length === 0 && !activeRun);
  const canDropFiles = Boolean(settingsPage === "chat" && cid && loadedCid === cid && !busy && !active && !deletingCurrent);
  const displayedConversations = query.trim() ? searchResults || [] : conversations;
  const sortedConversations = (items: Conversation[]) => [...items].sort(
    (a, b) => b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id),
  );

  useEffect(() => {
    const toggleTerminal = (event: globalThis.KeyboardEvent) => {
      if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.key.toLowerCase() !== "j") return;
      if (!terminalAvailable) return;
      event.preventDefault();
      setTerminalMounted(true);
      setTerminalVisible((visible) => !visible);
    };
    document.addEventListener("keydown", toggleTerminal);
    return () => document.removeEventListener("keydown", toggleTerminal);
  }, [terminalAvailable]);
  useEffect(() => {
    if (!terminalAvailable) setTerminalVisible(false);
  }, [terminalAvailable]);
  useEffect(() => {
    const resize = () => setTerminalHeight((value) => clampTerminalHeight(value));
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);

  function changeTerminalHeight(value: number) {
    const next = clampTerminalHeight(value);
    setTerminalHeight(next);
    localStorage.setItem(TERMINAL_HEIGHT_KEY, String(next));
  }

  function rememberProject(projectId: string) {
    setWorkspace(projectId);
    localStorage.setItem(LAST_PROJECT_KEY, projectId);
    setExpandedProjects((ids) => ids.includes(projectId) ? ids : [...ids, projectId]);
  }

  function selectConversation(conversation: Conversation) {
    if (pendingDeletes.current.has(conversation.id)) return;
    setSettingsPage("chat");
    rememberProject(conversation.workspace_id);
    setCid(conversation.id);
  }

  async function refreshConversations() {
    // Callers have committed a mutation; refresh search even if SSE supersedes this GET.
    setHistoryRevision((value) => value + 1);
    conversationRefresh.current?.abort();
    const controller = new AbortController();
    conversationRefresh.current = controller;
    try {
      const items = await api<Conversation[]>("/conversations", { signal: controller.signal });
      if (!controller.signal.aborted) setConversations(items);
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      if (conversationRefresh.current === controller) conversationRefresh.current = null;
    }
  }
  useEffect(() => {
    if (!configReady) return;
    let source: EventSource | null = null;
    const visibility = () => {
      setForeground(document.visibilityState === "visible" && document.hasFocus());
      if (document.visibilityState !== "visible") {
        source?.close();
        source = null;
      } else if (!source) {
        const connection = new EventSource("/api/conversations/events");
        source = connection;
        connection.addEventListener("snapshot", (event) => {
          if (source !== connection) return;
          try {
            const items: Conversation[] = JSON.parse((event as MessageEvent).data);
            if (!Array.isArray(items)) return;
            // A slower GET cannot overwrite this newer committed snapshot.
            conversationRefresh.current?.abort();
            setConversations(items.map((item) => pendingPins.current.has(item.id)
              ? { ...item, pinned: pendingPins.current.get(item.id) } : item));
          } catch {
            // Retain the last valid snapshot. EventSource reconnects on network errors.
          }
        });
      }
    };
    visibility();
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("focus", visibility);
    window.addEventListener("blur", visibility);
    return () => {
      source?.close();
      source = null;
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("focus", visibility);
      window.removeEventListener("blur", visibility);
    };
  }, [configReady]);
  useEffect(() => () => {
    clearTimeout(readRetryTimer.current);
    conversationRefresh.current?.abort();
    for (const controller of readRequests.current.values()) controller.abort();
    readRequests.current.clear();
  }, []);

  useEffect(() => {
    if (cid && loadedCid === cid && !current && !busy) setCid("");
  }, [cid, loadedCid, current, busy]);

  // Only acknowledge a result after its terminal event has actually been rendered.
  useEffect(() => {
    const finished = current?.latest_finished_run;
    if (!foreground || settingsPage !== "chat" || loadedCid !== cid || !current?.has_unread || !finished) return;
    const rendered = runs.some((run) => run.id === finished.id && terminal(run.status)) &&
      timelines[finished.id]?.some((event) => event.type === "status" && terminal(text(event.data.status)));
    const key = `${cid}:${finished.id}`;
    if (!rendered || readRequests.current.has(key)) return;
    const controller = new AbortController();
    readRequests.current.set(key, controller);
    void api<ConversationActivity>(`/conversations/${cid}/read`, {
      method: "POST", body: JSON.stringify({ run_id: finished.id }), signal: controller.signal,
    }).then((activity) => {
      if (controller.signal.aborted) return;
      clearTimeout(readRetryTimer.current);
      // Invalidate any list snapshot taken before the acknowledgement.
      conversationRefresh.current?.abort();
      setConversations((items) => items.map((item) => item.id === cid &&
        item.latest_finished_run?.id === activity.latest_finished_run?.id
        ? { ...item, has_unread: activity.has_unread } : item));
    }).catch(() => {
      if (controller.signal.aborted) return;
      // Retry a failed write only; idle sidebar updates never poll.
      clearTimeout(readRetryTimer.current);
      readRetryTimer.current = setTimeout(() => setReadRetry((value) => value + 1), 3000);
    }).finally(() => { readRequests.current.delete(key); });
  }, [foreground, settingsPage, loadedCid, cid, current, runs, timelines, readRetry]);
  useEffect(() => {
    if (searchComposing) return;
    const abort = new AbortController();
    setSearchResults(null);
    setSearchError("");
    if (!query.trim()) { setSearching(false); return; }
    setSearching(true);
    const timer = setTimeout(() => {
      api<Conversation[]>(`/conversations?q=${encodeURIComponent(query.trim())}`, { signal: abort.signal })
        .then((results) => { if (!abort.signal.aborted) setSearchResults(results); })
        .catch((e) => { if (!abort.signal.aborted) setSearchError(String(e)); })
        .finally(() => { if (!abort.signal.aborted) setSearching(false); });
    }, 250);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [query, historyRevision, searchComposing]);

  useEffect(() => {
    if (searchOpen) searchInput.current?.focus();
  }, [searchOpen]);

  useLayoutEffect(() => {
    const element = messageInput.current;
    if (!element) return;
    const resize = () => {
      const max = Math.min(240, window.innerHeight * 0.35);
      element.style.height = "0px";
      element.style.height = `${Math.min(max, Math.max(Math.min(82, max), element.scrollHeight))}px`;
      element.style.overflowY = element.scrollHeight > max ? "auto" : "hidden";
    };
    resize();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    if (element.parentElement) observer?.observe(element.parentElement);
    window.addEventListener("resize", resize);
    return () => { observer?.disconnect(); window.removeEventListener("resize", resize); };
  }, [input, cid, configReady]);

  async function togglePin(conversation: Conversation) {
    conversationRefresh.current?.abort();
    const pinned = !conversation.pinned;
    pendingPins.current.set(conversation.id, pinned);
    const update = (items: Conversation[] | null, value: boolean) => items?.map((item) => item.id === conversation.id ? { ...item, pinned: value } : item) ?? null;
    setPinPending((ids) => [...ids, conversation.id]);
    setConversations((items) => update(items, pinned) || []);
    setSearchResults((items) => update(items, pinned));
    try {
      await api(`/conversations/${conversation.id}`, { method: "PATCH", body: JSON.stringify({ pinned }) });
      setHistoryRevision((value) => value + 1);
    } catch (e) {
      setConversations((items) => update(items, !pinned) || []);
      setSearchResults((items) => update(items, !pinned));
      setError(String(e));
    } finally {
      pendingPins.current.delete(conversation.id);
      setPinPending((ids) => ids.filter((id) => id !== conversation.id));
    }
  }

  async function refreshConfig() {
    try {
      setConfig(await api<Config>("/config"));
    } catch (e) {
      setError(String(e));
    }
  }
  useEffect(() => {
    let alive = true;
    let retry: ReturnType<typeof setTimeout>;
    const load = () => Promise.all([api<Config>("/config"), api<Conversation[]>("/conversations"), api<AppSettings>("/settings")])
      .then(([c, cs, savedSettings]) => {
        if (!alive) return;
        setError("");
        setConfig(c);
        setAppSettings(savedSettings);
        setConversations(cs);
        const restoredConversation = cs.find((item) => item.id === cid);
        const storedProject = localStorage.getItem(LAST_PROJECT_KEY) || "";
        const initialProject = c.workspaces.some((item) => item.id === storedProject)
          ? storedProject
          : restoredConversation?.workspace_id || c.workspaces[0]?.id || "";
        setWorkspace(initialProject);
        if (initialProject) localStorage.setItem(LAST_PROJECT_KEY, initialProject);
        setExpandedProjects(restoredConversation ? [restoredConversation.workspace_id] : []);
        const selection = newChatSelection(c, savedSettings);
        if (selection) {
          setProvider(selection.provider);
          setModel(selection.model);
          setEffort(selection.effort);
          setWeb(selection.web);
        }
        setCid(restoredConversation?.id || "");
      })
      .catch(() => {
        if (!alive) return;
        setError("Can't reach the Orchestrator server. Retrying…");
        retry = setTimeout(load, 2000);
      });
    void load();
    return () => {
      alive = false;
      clearTimeout(retry);
    };
  }, []);

  useEffect(() => {
    localStorage.setItem("workspace-conversation", cid);
    const abort = new AbortController();
    follow.current = true;
    setRuns([]);
    setTimelines({});
    setLoadedCid("");
    setConnection("");
    if (!cid || !config) return;
    const subscribed = new Set<string>();
    const disconnected = new Set<string>();
    const updateConnection = () => setConnection(disconnected.size ? "Reconnecting. The run continues on the server." : "");
    async function watch(run: Run) {
      let cursor = 0;
      while (!abort.signal.aborted) {
        try {
          await events(run.id, cursor, abort.signal, (event) => {
            if (abort.signal.aborted || event.seq <= cursor) return;
            cursor = event.seq;
            setTimelines((old) => {
              const existing = old[run.id] || [];
              if (existing.some((item) => item.seq === event.seq)) return old;
              return { ...old, [run.id]: [...existing, event] };
            });
            if (event.type === "status") {
              setRuns((old) =>
                old.map((r) =>
                  r.id === run.id
                    ? {
                        ...r,
                        status: text(event.data.status),
                        updated_at: event.created_at,
                      }
                    : r,
                ),
              );
              if (terminal(text(event.data.status))) {
                setFileRevision((v) => v + 1);
              }
            }
            if (event.type === "conversation_title") {
              conversationRefresh.current?.abort();
              const title = text(event.data.title);
              setConversations((old) => old.map((item) => item.id === run.conversation_id ? { ...item, title } : item));
              setSearchResults((old) => old?.map((item) => item.id === run.conversation_id ? { ...item, title } : item) || null);
            }
            disconnected.delete(run.id);
            updateConnection();
          });
          if (abort.signal.aborted) return;
          const latest = await api<Run>(`/runs/${run.id}`, {
            signal: abort.signal,
          });
          if (abort.signal.aborted) return;
          if (terminal(latest.status)) {
            disconnected.delete(run.id);
            updateConnection();
            setRuns((old) => old.map((r) => (r.id === run.id ? latest : r)));
            return;
          }
          throw new Error("stream disconnected");
        } catch {
          if (abort.signal.aborted) return;
          disconnected.add(run.id);
          updateConnection();
          await new Promise<void>((resolve) => {
            const finish = () => { clearTimeout(timer); abort.signal.removeEventListener("abort", finish); resolve(); };
            const timer = setTimeout(finish, 1500);
            abort.signal.addEventListener("abort", finish, { once: true });
          });
        }
      }
    }
    const subscription = {
      conversationId: cid,
      start(run: Run) {
        if (abort.signal.aborted || subscribed.has(run.id)) return;
        subscribed.add(run.id);
        void watch(run);
      },
    };
    runSubscription.current = subscription;
    api<Conversation & { runs: Run[] }>(`/conversations/${cid}`, {
      signal: abort.signal,
    })
      .then((c) => {
        if (abort.signal.aborted) return;
        setRuns(c.runs);
        setConversations((old) => old.map((item) => item.id === c.id ? { ...item, azure_connection_id: c.azure_connection_id } : item));
        setLoadedCid(cid);
        const fresh = latestConfig.current && newChatSelection(latestConfig.current, latestSettings.current);
        if (!c.runs.length && fresh) {
          // A chat without history starts from the saved new-chat defaults.
          setProvider(fresh.provider);
          setModel(fresh.model);
          setEffort(fresh.effort);
          setWeb(fresh.web);
        }
        if (c.runs.length) {
          const last = c.runs[c.runs.length - 1].request;
          setProvider(last.provider);
          setModel(last.model);
          setEffort(last.reasoning_effort);
          setSkills(last.skill_ids);
          setResources(last.resource_ids);
          setMcps(last.mcp_ids);
          setWeb(last.web_search);
        }
        const pendingSkill = pendingSkills.current[cid];
        if (pendingSkill) {
          delete pendingSkills.current[cid];
          setSkills((old) => old.includes(pendingSkill) ? old : [...old, pendingSkill]);
        }
        for (const run of c.runs) subscription.start(run);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(String(e));
      });
    return () => {
      abort.abort();
      if (runSubscription.current === subscription) runSubscription.current = null;
    };
  }, [cid, configReady]);

  useEffect(() => {
    if (!cid || loadedCid !== cid || !missingRunIds) return;
    const subscription = runSubscription.current;
    if (subscription?.conversationId !== cid) return;
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout>;
    async function reconcile() {
      try {
        const conversation = await api<Conversation & { runs: Run[] }>(`/conversations/${cid}`, {
          signal: controller.signal,
        });
        if (controller.signal.aborted || runSubscription.current !== subscription) return;
        // Merge unseen runs without resetting existing messages, events or drafts.
        setRuns((old) => {
          const known = new Set(old.map((run) => run.id));
          const added = conversation.runs.filter((run) => !known.has(run.id));
          return added.length
            ? [...old, ...added].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
            : old;
        });
        for (const run of conversation.runs) subscription?.start(run);
      } catch {
        if (!controller.signal.aborted) retry = setTimeout(() => void reconcile(), 1500);
      }
    }
    void reconcile();
    return () => { controller.abort(); clearTimeout(retry); };
  }, [cid, loadedCid, missingRunIds]);

  useEffect(() => {
    setFilesByPath({});
    setExpandedFolders([]);
    setLoadingFolders([]);
    setFileErrors({});
    setSkillMention(null);
    setPlusOpen(false);
    setError("");
    follow.current = true;
  }, [cid]);

  async function loadFileFolder(path: string, conversationId = cid) {
    if (!conversationId) return;
    const requestId = (fileRequestIds.current[path] || 0) + 1;
    fileRequestIds.current[path] = requestId;
    setLoadingFolders((items) => items.includes(path) ? items : [...items, path]);
    setFileErrors((items) => {
      const next = { ...items };
      delete next[path];
      return next;
    });
    try {
      const entries = await api<WorkspaceFile[]>(`/conversations/${conversationId}/files?path=${encodeURIComponent(path)}`);
      if (fileConversation.current !== conversationId || fileRequestIds.current[path] !== requestId) return;
      setFilesByPath((items) => ({ ...items, [path]: entries }));
    } catch (e) {
      if (fileConversation.current !== conversationId || fileRequestIds.current[path] !== requestId) return;
      setFileErrors((items) => ({ ...items, [path]: e instanceof Error ? e.message : String(e) }));
    } finally {
      if (fileConversation.current === conversationId && fileRequestIds.current[path] === requestId)
        setLoadingFolders((items) => items.filter((item) => item !== path));
    }
  }

  function toggleFileFolder(entry: WorkspaceFile) {
    if (expandedFolders.includes(entry.path)) {
      setExpandedFolders((items) => items.filter((path) => path !== entry.path));
      return;
    }
    setExpandedFolders((items) => [...items, entry.path]);
    if (!(entry.path in filesByPath) && !loadingFolders.includes(entry.path)) void loadFileFolder(entry.path);
  }

  useEffect(() => {
    if (!cid) {
      fileConversation.current = "";
      setFilesByPath({});
      return;
    }
    const changedConversation = fileConversation.current !== cid;
    fileConversation.current = cid;
    const paths = changedConversation ? [""] : ["", ...expandedFolders];
    for (const path of paths) void loadFileFolder(path, cid);
  }, [cid, fileRevision]);
  function followLatest() {
    const element = scroll.current;
    if (!element) return;
    if (follow.current) element.scrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
    scrollSnapshot.current = { top: element.scrollTop, height: element.scrollHeight, viewport: element.clientHeight };
  }
  useLayoutEffect(() => {
    if (pendingSelection.current !== null && messageInput.current) {
      messageInput.current.focus({ preventScroll: true });
      messageInput.current.setSelectionRange(pendingSelection.current, pendingSelection.current);
      pendingSelection.current = null;
    }
    followLatest();
  });
  useLayoutEffect(() => {
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(followLatest) : null;
    if (scroll.current) observer?.observe(scroll.current);
    if (chatContent.current) observer?.observe(chatContent.current);
    return () => observer?.disconnect();
  }, [cid, settingsPage]);
  useEffect(() => {
    if (!plusOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (!plusWrap.current?.contains(event.target as Node)) setPlusOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [plusOpen]);
  useEffect(() => {
    if (!skillMentionOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (!composerBox.current?.contains(event.target as Node)) setSkillMention(null);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [skillMentionOpen]);
  useEffect(() => {
    if (canDropFiles) return;
    dragDepth.current = 0;
    setDraggingFiles(false);
    setDraggingPath(false);
  }, [canDropFiles]);
  // Costs back the budget notice, so refresh them on load, on the cost pages and after each run.
  const finishedRuns = runs.filter((item) => terminal(item.status)).length;
  useEffect(() => {
    if (settingsPage !== "chat" && settingsPage !== "cost" && settingsPage !== "budget" && settingsPage !== "dashboard") return;
    api<CostSummary>("/costs/monthly").then(setCosts).catch((e) => {
      // The chat page only uses costs for the optional budget notice.
      if (settingsPage !== "chat") setError(String(e));
    });
  }, [settingsPage, finishedRuns]);
  useEffect(() => {
    const preventFileNavigation = (event: globalThis.DragEvent) => {
      if (Array.from(event.dataTransfer?.types || []).includes("Files"))
        event.preventDefault();
    };
    window.addEventListener("dragover", preventFileNavigation);
    window.addEventListener("drop", preventFileNavigation);
    return () => {
      window.removeEventListener("dragover", preventFileNavigation);
      window.removeEventListener("drop", preventFileNavigation);
    };
  }, []);

  async function newConversation(projectId = workspace) {
    if (!configReady || !projectId || busy) return;
    if (newChat && current?.title === "New chat" && current.workspace_id === projectId && !input.trim() && !attachments.length && !skills.length && !resources.length && !mcps.length) {
      setSettingsPage("chat");
      messageInput.current?.focus();
      return;
    }
    const untouched = conversations.find((c) => c.id !== cid && c.workspace_id === projectId && c.title === "New chat" &&
      !c.active_run && !c.latest_finished_run && !deletingIds.includes(c.id) && !drafts[c.id]?.input.trim() && !drafts[c.id]?.attachments.length);
    if (untouched) {
      selectConversation(untouched);
      messageInput.current?.focus();
      return;
    }
    setBusy(true);
    setError("");
    try {
      setSettingsPage("chat");
      const c = await api<Conversation>("/conversations", {
        method: "POST",
        body: JSON.stringify({ workspace_id: projectId }),
      });
      await refreshConversations();
      rememberProject(projectId);
      setCid(c.id);
      pendingSelection.current = 0;
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  function openAudit(projectId: string) {
    rememberProject(projectId);
    setAuditProject(projectId);
    setSettingsPage("audit");
  }
  function auditChat(projectId: string) {
    return conversations.find((c) => c.id === auditChats[projectId] && c.workspace_id === projectId)
      || conversations.find((c) => c.id === cid && c.workspace_id === projectId);
  }
  // Audit actions only draft text; the user reviews and sends it like any other message.
  async function draftAudit(projectId: string, text: string, fresh: boolean) {
    let target = fresh ? undefined : auditChat(projectId);
    if (!target) {
      target = await api<Conversation>("/conversations", {
        method: "POST",
        body: JSON.stringify({ workspace_id: projectId }),
      });
      await refreshConversations();
    }
    const targetId = target.id;
    setAuditChats((old) => ({ ...old, [projectId]: targetId }));
    setDrafts((old) => {
      const draft = old[targetId] || emptyDraft;
      return { ...old, [targetId]: { ...draft, input: draft.input.trim() ? `${draft.input.trimEnd()}\n\n${text}` : text } };
    });
    const skill = config?.skills.find((item) => item.id === AUDIT_SKILL || item.name === AUDIT_SKILL);
    if (skill) {
      if (targetId === cid && loadedCid === cid) setSkills((old) => old.includes(skill.id) ? old : [...old, skill.id]);
      else pendingSkills.current[targetId] = skill.id;
    }
    if (fresh) selectConversation(target);
    return target.title || "New chat";
  }
  async function saveAppSettings(changes: AppSettingsChange) {
    const previous = appSettings;
    const { reset_default_model: reset, ...values } = changes;
    const optimistic = {
      ...appSettings,
      ...values,
      ...(reset ? { default_provider: null, default_model: null, default_effort: null } : {}),
      ...(values.monthly_budget_usd === 0 ? { monthly_budget_usd: null } : {}),
    };
    setAppSettings(optimistic);
    try {
      const saved = await api<AppSettings>("/settings", {
        method: "PATCH",
        body: JSON.stringify(changes),
      });
      setAppSettings(saved);
    } catch (e) {
      setAppSettings(previous);
      setError(String(e));
    }
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!canSend || pendingDeletes.current.has(cid)) return;
    setError("");
    setBusy(true);
    const submittingCid = cid;
    const subscription = runSubscription.current;
    try {
      const createdRun = await api<Run>("/runs", {
        method: "POST",
        body: JSON.stringify({
          conversation_id: cid,
          provider,
          model,
          reasoning_effort: effort,
          input,
          attachment_ids: attachments.map((a) => a.id),
          direct_attachment_ids: direct,
          skill_ids: skills,
          resource_ids: resources,
          mcp_ids: mcps,
          web_search: web,
        }),
      });
      setDrafts((old) => {
        const next = { ...old };
        delete next[submittingCid];
        return next;
      });
      if (selectedConversation.current !== submittingCid || runSubscription.current !== subscription) return;
      follow.current = true;
      setRuns((old) => old.some((run) => run.id === createdRun.id) ? old : [...old, createdRun]);
      if (provider === "azure_openai" && selectedModel?.connection_id) {
        setConversations((old) => old.map((item) => item.id === submittingCid ? { ...item, azure_connection_id: selectedModel.connection_id } : item));
      }
      subscription?.start(createdRun);
      setSkillMention(null);
      await refreshConversations();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  function updateSkillMention(value: string, cursor: number | null) {
    const mention = config?.skills.length && cursor !== null
      ? findSkillMention(value, cursor)
      : null;
    setSkillMention(mention || null);
    setSkillOption(0);
    if (mention) setPlusOpen(false);
  }
  function selectSkillMention(skillId: string) {
    if (!skillMention) return;
    const skill = config?.skills.find((item) => item.id === skillId);
    if (!skill) return;
    const replacement = replaceSkillMention(input, skillMention);
    setInput(replacement.value);
    setSkills((old) => old.includes(skill.id) ? old : [...old, skill.id]);
    setSkillMention(null);
    window.setTimeout(() => {
      messageInput.current?.focus();
      messageInput.current?.setSelectionRange(replacement.cursor, replacement.cursor);
    }, 0);
  }
  function handleComposerKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (skillMentionOpen) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const direction = e.key === "ArrowDown" ? 1 : -1;
        setSkillOption((activeSkillOption + direction + skillMatches.length) % skillMatches.length);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setSkillMention(null);
        return;
      }
      if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
        e.preventDefault();
        selectSkillMention(skillMatches[activeSkillOption].id);
        return;
      }
      if ((e.key === " " || e.key === "Spacebar") && skillMention) {
        const exact = exactSkillMatch(skillMatches, skillMention.query);
        if (exact) {
          e.preventDefault();
          selectSkillMention(exact.id);
          return;
        }
      }
    }
    // Backspace in an empty message removes the last selected tool, like deleting a token.
    if (e.key === "Backspace" && !e.repeat && !input && selectedTools.length) {
      e.preventDefault();
      selectedTools[selectedTools.length - 1].remove();
      return;
    }
    if (e.key !== "Enter" || e.shiftKey) return;
    e.preventDefault();
    if (canSend) e.currentTarget.form?.requestSubmit();
  }
  async function stopRun() {
    if (!activeRun) return;
    try {
      await api(`/runs/${activeRun.id}/stop`, { method: "POST" });
    } catch (e) {
      setError(String(e));
    }
  }
  async function upload(selected: FileList | readonly File[] | null) {
    if (!selected?.length || !canDropFiles) return;
    const limit = config?.max_upload_bytes;
    if (limit !== undefined && Array.from(selected).some((file) => file.size > limit)) {
      setError(`Each attachment must be ${limit.toLocaleString()} bytes or smaller.`);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const body = new FormData();
      body.append("conversation_id", cid);
      Array.from(selected).forEach((f) => body.append("files", f));
      const added = await api<Attachment[]>("/attachments", {
        method: "POST",
        body,
      });
      setAttachments((old) => [...old, ...added]);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  function isWorkspaceFileDrag(event: ReactDragEvent<HTMLElement>) {
    return Array.from(event.dataTransfer.types).includes(WORKSPACE_FILE_MIME);
  }
  function handlePathDrop(event: ReactDragEvent<HTMLTextAreaElement>) {
    if (!isWorkspaceFileDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    setDraggingPath(false);
    if (!canDropFiles) return;
    try {
      const data = JSON.parse(event.dataTransfer.getData(WORKSPACE_FILE_MIME));
      if (data.conversationId !== cid || typeof data.path !== "string" || !data.path || data.path.startsWith("/") || data.path.split("/").some((part: string) => part === "..")) return;
      const { selectionStart: start, selectionEnd: end } = event.currentTarget;
      pendingSelection.current = start + data.path.length;
      setInput(input.slice(0, start) + data.path + input.slice(end));
      setSkillMention(null);
    } catch { /* Ignore unsupported drag data. */ }
  }
  function isFileDrag(event: ReactDragEvent<HTMLElement>) {
    return Array.from(event.dataTransfer.types).includes("Files");
  }
  function droppedFiles(event: ReactDragEvent<HTMLElement>) {
    const items = Array.from(event.dataTransfer.items || []);
    if (!items.length) return Array.from(event.dataTransfer.files);
    return items.flatMap((item) => {
      if (item.kind !== "file") return [];
      const entry = (
        item as DataTransferItem & {
          webkitGetAsEntry?: () => { isDirectory: boolean } | null;
        }
      ).webkitGetAsEntry?.();
      const file = item.getAsFile();
      return file && !entry?.isDirectory ? [file] : [];
    });
  }
  function handleDragEnter(event: ReactDragEvent<HTMLElement>) {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!canDropFiles) return;
    dragDepth.current += 1;
    setDraggingFiles(true);
  }
  function handleDragOver(event: ReactDragEvent<HTMLElement>) {
    if (isWorkspaceFileDrag(event)) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "none";
      return;
    }
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = canDropFiles ? "copy" : "none";
  }
  function handleDragLeave(event: ReactDragEvent<HTMLElement>) {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDraggingFiles(false);
  }
  function handleDrop(event: ReactDragEvent<HTMLElement>) {
    if (isWorkspaceFileDrag(event)) { event.preventDefault(); return; }
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepth.current = 0;
    setDraggingFiles(false);
    if (!canDropFiles) return;
    void upload(droppedFiles(event));
  }
  async function removeConversation(id: string) {
    if (pendingDeletes.current.has(id)) return;
    const title = conversations.find((item) => item.id === id)?.title || "this chat";
    if (!window.confirm(`Delete "${title}"? Chat history will be permanently deleted. Project files will remain.`)) return;
    pendingDeletes.current.add(id);
    setDeletingIds([...pendingDeletes.current]);
    setError("");
    try {
      await api(`/conversations/${id}`, { method: "DELETE" });
      setDrafts((old) => {
        const next = { ...old };
        delete next[id];
        return next;
      });
      setCid((current) => current === id ? "" : current);
      await refreshConversations();
    } catch (e) {
      setError(String(e));
    } finally {
      pendingDeletes.current.delete(id);
      setDeletingIds([...pendingDeletes.current]);
    }
  }

  function toggleSearch() {
    setSearchOpen((open) => {
      if (open) {
        setQuery("");
        setSearchResults(null);
        setSearchError("");
      }
      return !open;
    });
  }

  function toggleProject(projectId: string) {
    if (!cid && !expandedProjects.includes(projectId)) rememberProject(projectId);
    else setExpandedProjects((ids) => ids.includes(projectId)
      ? ids.filter((id) => id !== projectId)
      : [...ids, projectId]);
  }

  function updateSidebarWidth(clientX: number) {
    const next = Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, Math.round(clientX)));
    setSidebarWidth(next);
    localStorage.setItem(SIDEBAR_WIDTH_KEY, String(next));
  }

  function updateFilesWidth(value: number) {
    const desktopLimit = window.innerWidth > 1100
      ? window.innerWidth - sidebarWidth - 420
      : window.innerWidth - 180;
    const maximum = Math.max(MIN_FILES_WIDTH, Math.min(MAX_FILES_WIDTH, desktopLimit));
    const next = Math.min(maximum, Math.max(MIN_FILES_WIDTH, Math.round(value)));
    setFilesWidth(next);
    localStorage.setItem(FILES_WIDTH_KEY, String(next));
  }

  function conversationRow(conversation: Conversation, nested = false) {
    // Search owns membership; the canonical list owns live titles and activity.
    conversation = conversations.find((item) => item.id === conversation.id) || conversation;
    return (
      <div className={`conversation ${nested ? "nested" : ""} ${conversation.id === cid ? "selected" : ""}`} key={conversation.id}>
        <button className="history-title" disabled={busy || deletingIds.includes(conversation.id)} onClick={() => selectConversation(conversation)} aria-label={conversation.title}>
          <span className="history-title-text">{conversation.title}</span>{deletingIds.includes(conversation.id) && <small role="status">Deleting…</small>}<ConversationIndicator conversation={conversation} />
        </button>
        <button className="history-action pin" title={conversation.pinned ? "Unpin chat" : "Pin chat"} aria-label={`${conversation.pinned ? "Unpin" : "Pin"} ${conversation.title}`} aria-pressed={Boolean(conversation.pinned)} disabled={pinPending.includes(conversation.id) || deletingIds.includes(conversation.id)} onClick={() => void togglePin(conversation)}><Icon name="pin" size={14} /></button>
        <button className="history-action delete" title="Delete chat" aria-label={`Delete ${conversation.title}`} disabled={busy || deletingIds.includes(conversation.id) || pinPending.includes(conversation.id) || Boolean(conversation.active_run) || (conversation.id === cid && active)} onClick={() => void removeConversation(conversation.id)}><Icon name="close" size={14} /></button>
      </div>
    );
  }

  function showMoreHistory(projectId: string) {
    setHistoryVisibleCounts((counts) => ({
      ...counts,
      [projectId]: (counts[projectId] || HISTORY_INITIAL_COUNT) + HISTORY_PAGE_SIZE,
    }));
  }

  return (
    <div
      className={`app-shell ${showFiles && settingsPage === "chat" ? "with-files" : "without-files"} ${terminalVisible ? "has-terminal" : ""} ${resizingSidebar ? "is-resizing-sidebar" : ""} ${resizingFiles ? "is-resizing-files" : ""}`}
      style={{ "--sidebar-width": `${sidebarWidth}px`, "--files-width": `${filesWidth}px`, "--terminal-height": `${terminalHeight}px`, ...themeVariables(appSettings.theme_color) } as CSSProperties}
    >
      {terminalAvailable && <button
        className="panel-toggle terminal-toggle"
        type="button"
        aria-label={terminalVisible ? "Hide host terminal" : "Show host terminal"}
        title={`${terminalVisible ? "Hide" : "Show"} host terminal (⌘J)`}
        aria-keyshortcuts="Meta+J"
        aria-controls="host-terminal-panel"
        aria-expanded={terminalVisible}
        onClick={() => {
          setTerminalMounted(true);
          setTerminalVisible((visible) => !visible);
        }}
      >
        <Icon name="terminal" size={20} />
      </button>}
      {settingsPage === "chat" && <button
        ref={filesToggle}
        className="panel-toggle"
        type="button"
        aria-label={showFiles ? "Hide files panel" : "Show files panel"}
        title={showFiles ? "Hide files panel" : "Show files panel"}
        aria-controls="files-panel"
        aria-expanded={showFiles}
        onClick={() => setShowFiles((value) => !value)}
        onKeyDown={(event) => { if (event.key === "Escape") setShowFiles(false); }}
      >
        <Icon name="panel-right" size={20} />
      </button>}
      <aside className="sidebar">
        <a className="brand" href="/">
          <img className="brand-icon" src="/app-icon.png" alt="" />
          <span>
            Orchestrator<span className="brand-sub">RESPONSES AGENT</span>
          </span>
        </a>
        <div className="sidebar-commands">
          <button className="sidebar-command guild-nav" aria-current={settingsPage === "guild" ? "page" : undefined} onClick={() => setSettingsPage("guild")}>
            <Shield size={19} strokeWidth={1.7} />
            <span>Guild Board</span>
          </button>
          <button className="sidebar-command" disabled={!configReady || !workspace || busy} onClick={() => void newConversation()}>
            <Icon name="compose" size={19} />
            <span>New chat</span>
          </button>
          {searchOpen ? (
            <div className="sidebar-search-field" id="sidebar-search" role="search">
              <Icon name="search" size={19} />
              <input
                ref={searchInput}
                className="history-search"
                type="search"
                aria-label="Search history"
                placeholder="Search chats"
                title='Separate words with spaces to match all of them; use "quotes" for a phrase'
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onCompositionStart={() => setSearchComposing(true)}
                onCompositionEnd={(event) => {
                  setQuery(event.currentTarget.value);
                  setSearchComposing(false);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && !event.nativeEvent.isComposing) toggleSearch();
                }}
              />
              <button className="sidebar-search-close" type="button" aria-label="Close search" title="Close search" onClick={toggleSearch}>
                <Icon name="close" size={15} />
              </button>
            </div>
          ) : (
            <button className="sidebar-command" aria-expanded="false" aria-controls="sidebar-search" onClick={toggleSearch}>
              <Icon name="search" size={19} />
              <span>Search</span>
            </button>
          )}
        </div>
        {searchOpen && (searching || searchError) && (
          <div className="search-feedback">
            {searching && <small role="status">Searching…</small>}
            {searchError && <small role="alert">{searchError}</small>}
          </div>
        )}
        <nav aria-label="History">
          {sortedConversations(displayedConversations.filter((conversation) => conversation.pinned)).length > 0 && (
            <section className="history-group" aria-labelledby="pinned-heading">
              <h2 className="sidebar-heading" id="pinned-heading">Pinned</h2>
              {sortedConversations(displayedConversations.filter((conversation) => conversation.pinned)).map((conversation) => conversationRow(conversation))}
            </section>
          )}
          <section className="projects-section" aria-labelledby="projects-heading">
            <h2 className="sidebar-heading" id="projects-heading">Projects</h2>
            {config?.workspaces.map((project) => {
              const items = sortedConversations(displayedConversations.filter((conversation) => conversation.workspace_id === project.id));
              if (query.trim() && items.length === 0) return null;
              const expanded = query.trim() ? items.length > 0 : expandedProjects.includes(project.id);
              const regularItems = items.filter((conversation) => !conversation.pinned);
              const visibleCount = historyVisibleCounts[project.id] || HISTORY_INITIAL_COUNT;
              const visibleRegularIds = new Set(regularItems.slice(0, visibleCount).map((conversation) => conversation.id));
              const visibleItems = query.trim()
                ? items
                : items.filter((conversation) => conversation.pinned || visibleRegularIds.has(conversation.id));
              const hasMoreHistory = !query.trim() && regularItems.length > visibleCount;
              return (
                <div className={`project-group ${expanded ? "is-expanded" : ""}`} key={project.id}>
                  <div className="project-row">
                    <button className="project-toggle" type="button" aria-expanded={expanded} aria-label={`${expanded ? "Collapse" : "Expand"} ${project.label}`} onClick={() => toggleProject(project.id)}>
                      <Icon name={expanded ? "folder-open" : "folder"} size={18} />
                      <span>{project.label}</span>
                      {!expanded && <ProjectIndicators conversations={conversations.filter((c) => c.workspace_id === project.id)} />}
                    </button>
                    <button className="project-new project-audit" type="button" aria-label={`Audit ${project.label}`} title={`Audit ${project.label}`} aria-current={settingsPage === "audit" && auditProject === project.id ? "page" : undefined} onClick={() => openAudit(project.id)}>
                      <ShieldCheck size={16} strokeWidth={1.8} />
                    </button>
                    <button className="project-new" type="button" aria-label={`New chat in ${project.label}`} title={`New chat in ${project.label}`} disabled={busy} onClick={() => void newConversation(project.id)}>
                      <Icon name="compose" size={16} />
                    </button>
                  </div>
                  <div className={`project-conversations ${expanded ? "is-expanded" : ""}`} aria-hidden={!expanded}>
                    <div className="project-conversations-inner">
                      {visibleItems.map((conversation) => conversationRow(conversation, true))}
                      {hasMoreHistory && (
                        <button className="history-more" type="button" onClick={() => showMoreHistory(project.id)}>
                          Show more
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </section>
          {query.trim() && !searching && !searchError && searchResults?.length === 0 && <p className="muted">No matching conversations</p>}
        </nav>
        <button className="sidebar-settings" type="button" aria-current={settingsPage !== "chat" && settingsPage !== "guild" && settingsPage !== "audit" ? "page" : undefined} onClick={() => setSettingsPage("dashboard")}>
          <Icon name="gear" size={18} />
          <span>Settings</span>
        </button>
        <div
          className="sidebar-resizer"
          role="separator"
          aria-label="Resize sidebar"
          aria-orientation="vertical"
          aria-valuemin={MIN_SIDEBAR_WIDTH}
          aria-valuemax={MAX_SIDEBAR_WIDTH}
          aria-valuenow={sidebarWidth}
          tabIndex={0}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            setResizingSidebar(true);
          }}
          onPointerMove={(event) => {
            if (resizingSidebar && event.currentTarget.hasPointerCapture(event.pointerId)) updateSidebarWidth(event.clientX);
          }}
          onPointerUp={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
            setResizingSidebar(false);
          }}
          onPointerCancel={() => setResizingSidebar(false)}
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            updateSidebarWidth(sidebarWidth + (event.key === "ArrowRight" ? 10 : -10));
          }}
        />
      </aside>
      <main
        className={`main ${draggingFiles ? "is-file-dragging" : ""} ${settingsPage === "chat" && newChat ? "is-new-chat" : ""}`}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {settingsPage === "guild" ? <Suspense fallback={<p role="status">Loading the board…</p>}><GuildBoard onOpenProject={async (projectId) => {
          const latest = sortedConversations(conversations.filter((conversation) => conversation.workspace_id === projectId))[0];
          if (latest) selectConversation(latest);
          else await newConversation(projectId);
        }} /></Suspense> : settingsPage === "audit" ? auditWorkspace ? <Suspense fallback={<p role="status">Loading the audit…</p>}><AuditView
          project={auditWorkspace}
          draftTarget={auditChat(auditProject)?.title || null}
          onDraft={(text, fresh) => draftAudit(auditProject, text, fresh)}
          onOpenDraft={() => {
            const target = auditChat(auditProject);
            if (target) selectConversation(target);
          }}
        /></Suspense> : <p className="muted" role="status">This project is no longer registered.</p> : settingsPage !== "chat" ? (
          <SettingsPanel appearance={appearance} onAppearanceChange={changeAppearance} page={settingsPage} config={config} settings={appSettings} costs={costs} refreshKey={finishedRuns} onNavigate={setSettingsPage} onChange={saveAppSettings} onRefresh={refreshConfig} />
        ) : <>
        {cid && configReady && (
          <header className="chat-header">
            <Icon name="folder" size={17} />
            <h1 title={current?.title || "New chat"}>{current?.title || "New chat"}</h1>
          </header>
        )}
        {draggingFiles && (
          <div className="file-drop-overlay" role="status" aria-live="polite">
            <Icon name="paperclip" size={28} />
            <strong>Drop files to attach</strong>
          </div>
        )}

        <div
          className="chat-scroll"
          ref={scroll}
          onWheel={(event) => { if (event.deltaY < 0) follow.current = false; }}
          onScroll={() => {
            const el = scroll.current;
            if (!el) return;
            const previous = scrollSnapshot.current;
            const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 2;
            if (nearBottom) follow.current = true;
            else if (el.scrollTop < previous.top && el.scrollHeight === previous.height && el.clientHeight === previous.viewport) follow.current = false;
            scrollSnapshot.current = { top: el.scrollTop, height: el.scrollHeight, viewport: el.clientHeight };
          }}
        >
          {!cid ? (
            <div className="welcome">
              <img className="welcome-icon" src="/app-icon.png" alt="" />
              <h2>Explore, analyze, create.</h2>
              <p>
                Choose a project or start a new chat in your most recent project.
                <br />
                Ask the agent to inspect, edit, and check your files.
              </p>
              {config && !config.workspaces.length && (
                <p className="setup-note">
                  Copy runtime.example.toml to runtime.toml and set an absolute
                  workspace path.
                </p>
              )}
              <div className="examples">
                <span>Compare papers in a research folder</span>
                <span>Analyze a CSV and save a chart</span>
                <span>Review and edit a Word or Excel file</span>
              </div>
            </div>
          ) : (
            <div className="chat-column" ref={chatContent}>
              {!configReady && <p className="muted" role="status">Loading your chats…</p>}
              {runs.map((run) => (
                <RunView
                  onFilesChanged={() => { if (fileConversation.current === run.conversation_id) setFileRevision((value) => value + 1); }}
                  key={run.id}
                  run={run}
                  timeline={timelines[run.id] || []}
                  onApproval={async (id, approve) => {
                    await api(`/runs/${run.id}/approvals`, {
                      method: "POST",
                      body: JSON.stringify({ request_id: id, approve }),
                    });
                  }}
                />
              ))}
            </div>
          )}
        </div>
        {cid && configReady && (
          <form className="composer" onSubmit={submit}>
            {newChat && <h2 className="composer-greeting">What should we work on?</h2>}
            {connection && (
              <p className="connection" role="status">
                {connection}
              </p>
            )}
            {(() => {
              const status = budgetStatus(costs, appSettings.monthly_budget_usd);
              if (!status || status.level === "ok") return null;
              return (
                <p className={`budget-notice budget-${status.level}`} role="status">
                  {status.level === "over"
                    ? `Monthly budget exceeded: ${usd.format(status.spent)} of ${usd.format(status.budget)}.`
                    : `${usd.format(status.spent)} of your ${usd.format(status.budget)} monthly budget used (${Math.round(status.ratio * 100)}%).`}
                  <button type="button" onClick={() => setSettingsPage("budget")}>Budget settings</button>
                </p>
              );
            })()}
            <div className={`composer-box ${draggingPath ? "is-path-dragging" : ""}`} ref={composerBox}>
              <div className="attachments">
                {attachments.map((a) => (
                  <div className="attachment" key={a.id}>
                    <FileTypeIcon name={a.name} />
                    <span className="attachment-name" title={a.name}>{a.name}</span>
                    <small className="attachment-size">{formatFileSize(a.size)}</small>
                    {/\.(pdf|png|jpe?g|webp)$/i.test(a.name) && (
                      <label>
                        <input
                          type="checkbox"
                          checked={direct.includes(a.id)}
                          onChange={(e) =>
                            setDirect((old) =>
                              e.target.checked
                                ? [...old, a.id]
                                : old.filter((id) => id !== a.id),
                            )
                          }
                        />
                        Send directly to model
                      </label>
                    )}
                    <button
                      type="button"
                      aria-label={`Remove ${a.name}`}
                      onClick={() => {
                        setAttachments((old) => old.filter((f) => f.id !== a.id));
                        setDirect((old) => old.filter((id) => id !== a.id));
                      }}
                    >
                      <Icon name="close" size={13} />
                    </button>
                  </div>
                ))}
              </div>
              {selectedTools.length > 0 && (
                <div className="composer-tools" role="group" aria-label="Selected tools">
                  {selectedTools.map((tool) => (
                    <button
                      className="composer-tool"
                      key={tool.key}
                      type="button"
                      aria-label={`Remove ${tool.label}`}
                      title={`Remove ${tool.label}`}
                      disabled={active || busy}
                      onClick={() => {
                        tool.remove();
                        messageInput.current?.focus();
                      }}
                    >
                      <span className="composer-tool-icon" aria-hidden="true">
                        <Icon name={tool.icon} size={15} />
                        <Icon name="close" size={15} />
                      </span>
                      <span className="composer-tool-label">{tool.label}</span>
                    </button>
                  ))}
                </div>
              )}
              <textarea
                ref={messageInput}
                onDragEnter={(event) => {
                  if (!isWorkspaceFileDrag(event)) return;
                  event.preventDefault();
                  event.stopPropagation();
                  setDraggingPath(canDropFiles);
                }}
                onDragOver={(event) => {
                  if (!isWorkspaceFileDrag(event)) return;
                  event.preventDefault();
                  event.stopPropagation();
                  event.dataTransfer.dropEffect = canDropFiles ? "copy" : "none";
                }}
                onDragLeave={() => setDraggingPath(false)}
                onDrop={handlePathDrop}
                aria-label="Message"
                dir="auto"
                aria-autocomplete="list"
                aria-controls={skillMentionOpen ? "skill-mention-list" : undefined}
                aria-expanded={skillMentionOpen}
                aria-activedescendant={skillMentionOpen ? `skill-mention-${skillMatches[activeSkillOption].id}` : undefined}
                placeholder="Ask anything"
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  updateSkillMention(e.target.value, e.target.selectionStart);
                }}
                onSelect={(e) => updateSkillMention(e.currentTarget.value, e.currentTarget.selectionStart)}
                onKeyDown={handleComposerKeyDown}
                disabled={busy || active || deletingCurrent}
                rows={3}
              />
              {draggingPath && <span className="path-drop-hint" role="status">Drop to insert relative path</span>}
              {skillMentionOpen && (
                <div className="skill-mention-menu" id="skill-mention-list" role="listbox" aria-label="Skills">
                  {skillMatches.map((skill, index) => (
                    <button
                      className={index === activeSkillOption ? "is-active" : ""}
                      id={`skill-mention-${skill.id}`}
                      key={skill.id}
                      type="button"
                      role="option"
                      aria-selected={index === activeSkillOption}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => selectSkillMention(skill.id)}
                    >
                      <Icon name="spark" size={16} />
                      <span>
                        <strong>@{skillMentionName(skill)}</strong>
                        {skill.label !== skillMentionName(skill) && <small>{skill.label}</small>}
                        <small>{skill.description}</small>
                      </span>
                      {skills.includes(skill.id) && <Icon name="check" size={16} />}
                    </button>
                  ))}
                </div>
              )}
              <div className="composer-actions">
                <div className="plus-wrap" ref={plusWrap}>
                  <button
                    className="plus-button"
                    type="button"
                    aria-label="Add attachments and tools"
                    aria-expanded={plusOpen}
                    onClick={() => {
                      setSkillMention(null);
                      setPlusOpen((v) => !v);
                      if (!plusOpen) void refreshConfig();
                    }}
                    disabled={active || busy}
                  >
                    <Icon name="plus" size={18} />
                  </button>
                  {plusOpen && (
                    <div className="plus-menu" aria-label="Attachments and tools" onKeyDown={(e) => {
                      if (e.key === "Escape") setPlusOpen(false);
                    }}>
                      <button className="tool-option attach-option" type="button" onClick={() => fileInput.current?.click()}>
                        <Icon name="paperclip" />
                        <span>Attach files</span>
                      </button>
                      <button className={`tool-option ${web ? "is-selected" : ""}`} type="button" aria-pressed={web} onClick={() => setWeb((value) => !value)}>
                        <Icon name="globe" />
                        <span>Web Search</span>
                        {web && <Icon name="check" size={16} />}
                      </button>
                      <Choices
                        label="Skills"
                        items={config?.skills || []}
                        selected={skills}
                        change={setSkills}
                        disabled={active}
                      />
                      <Choices
                        label="Resources"
                        items={config?.resources || []}
                        selected={resources}
                        change={setResources}
                        disabled={active}
                      />
                      <Choices
                        label="Remote MCP"
                        items={provider === "chatgpt" ? [] : config?.mcp_servers || []}
                        selected={mcps}
                        change={setMcps}
                        disabled={active}
                      />
                      <label className="provider-choice">
                        Provider
                        <select
                          aria-label="Provider"
                          value={provider}
                          disabled={active || runs.length > 0}
                          onChange={(e) => {
                            setProvider(e.target.value);
                            if (e.target.value === "chatgpt") setMcps([]);
                            setModel(defaultModelId(
                              config?.providers.find((p) => p.id === e.target.value)?.models ?? [],
                            ));
                            setEffort("medium");
                          }}
                        >
                          {config?.providers.map((p) => (
                            <option key={p.id} value={p.id} disabled={!p.enabled}>
                              {p.label}
                              {!p.enabled ? " (unavailable)" : ""}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                  )}
                </div>
                <input
                  ref={fileInput}
                  className="visually-hidden"
                  type="file"
                  multiple
                  disabled={!cid || busy || active}
                  onChange={(e) => {
                    void upload(e.target.files);
                    e.target.value = "";
                    setPlusOpen(false);
                  }}
                />
                <div className="composer-selection">
                  {(() => {
                    // Shown from the start (0% before the first response), left of the model.
                    const usage = contextUsage(runs.map((run) => timelines[run.id] || []))
                      ?? { tokens: 0, compacted: false, compacting: false };
                    return config?.compact_token_threshold ? (
                      <ContextRing tokens={usage.tokens} compacted={usage.compacted} compacting={usage.compacting}
                        threshold={config.compact_token_threshold} modelLimit={selectedModel?.max_input_tokens} />
                    ) : null;
                  })()}
                  {(() => {
                    const { primary, more } = splitModelsByFamily(models);
                    const toOption = (m: Model) => ({ value: m.id, label: modelDisplayLabel(m) });
                    const levels = selectedModel?.efforts || [];
                    return (
                      <ModelPicker
                        model={model}
                        options={primary.map(toOption)}
                        moreOptions={more.map(toOption)}
                        onModelChange={(value) => {
                          setModel(value);
                          setEffort("medium");
                        }}
                        effort={effort}
                        levels={levels}
                        defaultEffort={defaultEffortFor(levels, appSettings.default_effort)}
                        onEffortChange={setEffort}
                        disabled={active}
                      />
                    );
                  })()}
                </div>
                {activeRun ? (
                  <button
                    className="send stop-send"
                    type="button"
                    aria-label="Stop"
                    onClick={() => void stopRun()}
                  >
                    <span className="stop-square" />
                  </button>
                ) : (
                  <button
                    className="send"
                    type="submit"
                    aria-label="Send"
                    disabled={!canSend}
                  >
                    <Icon name="arrow-up" size={18} />
                  </button>
                )}
              </div>
            </div>
            {configReady && (!selectedProvider?.enabled || !selectedModel) && <p className="composer-note" role="status">This model provider is not connected or has no available models. Set OPENAI_API_KEY in .env and restart the backend, or sign in through Settings → General → ChatGPT connection and select ChatGPT. For Azure, check your configured deployment.</p>}
            {hasOtherConnections && <p className="composer-note">Start a new chat to use a model from a different connection.</p>}
            <p className="composer-note">Sandboxed: network access is disabled; only files in the mounted workspace can be modified.</p>
          </form>
        )}
        </>}
        {error && (
          <div className="error-banner" role="alert">
            {error}
            <button aria-label="Dismiss error" onClick={() => setError("")}>
              <Icon name="close" size={14} />
            </button>
          </div>
        )}
      </main>
      {settingsPage === "chat" && <aside
        id="files-panel"
        aria-label="Files"
        className={`files-panel ${showFiles ? "is-open" : ""}`}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            setShowFiles(false);
            filesToggle.current?.focus();
          }
        }}
      >
        <div
          className="files-resizer"
          role="separator"
          aria-label="Resize files panel"
          aria-orientation="vertical"
          aria-valuemin={MIN_FILES_WIDTH}
          aria-valuemax={MAX_FILES_WIDTH}
          aria-valuenow={filesWidth}
          tabIndex={0}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            setResizingFiles(true);
          }}
          onPointerMove={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) updateFilesWidth(window.innerWidth - event.clientX);
          }}
          onPointerUp={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
            setResizingFiles(false);
          }}
          onPointerCancel={() => setResizingFiles(false)}
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            updateFilesWidth(filesWidth + (event.key === "ArrowLeft" ? 10 : -10));
          }}
        />
        <div className="files-header">
          <h2>Files</h2>
          <button className={`refresh-files ${loadingFolders.includes("") ? "is-loading" : ""}`} type="button" aria-label="Refresh files" title="Refresh files" disabled={!cid || loadingFolders.includes("")} onClick={() => setFileRevision((v) => v + 1)}>
            <Icon name="refresh" size={17} />
          </button>
        </div>
        <p className="workspace-path">
          {currentWorkspace?.path || "No workspace selected"}
        </p>
        <div className="folder-path"><Icon name="folder-open" size={15} /><span>/workspace</span></div>
        <div className="file-list">
          {!cid && currentWorkspace && <div className="file-tree-state file-tree-root-state">Start a chat to see this project's files.</div>}
          {loadingFolders.includes("") && !filesByPath[""] && <div className="file-tree-state file-tree-root-state" role="status"><span className="file-tree-spinner" />Loading files…</div>}
          {!loadingFolders.includes("") && fileErrors[""] && <div className="file-tree-state file-tree-error file-tree-root-state" role="alert"><span>Couldn’t load files. {fileErrors[""]}</span><button type="button" onClick={() => void loadFileFolder("")}>Retry</button></div>}
          {!loadingFolders.includes("") && !fileErrors[""] && filesByPath[""]?.length === 0 && <div className="file-tree-state file-tree-root-state">No files yet</div>}
          {filesByPath[""] && <FileTree entries={filesByPath[""]} childrenByPath={filesByPath} expanded={expandedFolders} loading={loadingFolders} errors={fileErrors} onToggle={toggleFileFolder} onRetry={(path) => void loadFileFolder(path)} onOpen={(path) => setEditingFile({ conversationId: cid, path })} conversationId={cid} />}
        </div>
        <p className="files-note">
          Click a text file to edit. Drag a file or folder to the message input to insert its relative path.
        </p>
      </aside>}
      {editingFile && <TextFileEditor key={`${editingFile.conversationId}:${editingFile.path}`} {...editingFile}
        onClose={() => setEditingFile(null)} onSaved={() => setFileRevision((value) => value + 1)} />}
      {terminalMounted && currentWorkspace && <div id="host-terminal-panel"
        className={`terminal-grid-cell ${terminalVisible ? "" : "is-hidden"}`}
        aria-hidden={!terminalVisible}>
        <Suspense fallback={<div className="terminal-loading">Opening host terminal…</div>}>
          <HostTerminalPanel
            currentWorkspaceId={currentWorkspace.id}
            currentWorkspacePath={currentWorkspace.path}
            visible={terminalVisible}
            height={terminalHeight}
            onHeightChange={changeTerminalHeight}
            onClose={() => { setTerminalVisible(false); setFileRevision((value) => value + 1); }}
          />
        </Suspense>
      </div>}
    </div>
  );
}
