import { invoke } from "@tauri-apps/api/core";
import { openPath } from "@tauri-apps/plugin-opener";
import {
  BellRing,
  Check,
  Download,
  Flower2,
  FolderOpen,
  Loader2,
  MapPin,
  Music2,
  Play,
  Save,
  Server,
  Square,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { toast } from "sonner";
import {
  SAKURA_CURATED_MODS,
  SAKURA_DEFAULT_CONFIG,
  SAKURA_DEFAULT_PORT,
  SAKURA_DEFAULT_SERVER,
  sakuraBuildChunkDatapack,
  sakuraGetConfig,
  sakuraSetConfig,
  sakuraStopSession,
  sakuraTestDing,
  type SakuraConfig,
  type SakuraSessionInfo,
} from "@/lib/sakura";
import { cn } from "@/lib/utils";

/** Mirrors Rust `InstanceSummary` (list_instances). */
interface InstanceSummaryLite {
  displayName: string;
  gameVersion: string;
  id: string;
  loader: string;
  modCount: number;
}

/** Mirrors Rust `ModrinthVersionDto` (modrinth_get_project_versions). */
interface ModrinthVersionLite {
  gameVersions: string[] | null;
  id: string;
  loaders: string[] | null;
  versionNumber: string | null;
}

/** Mirrors Rust `ServerStatusPayload` (servers_ping). */
interface ServerStatusLite {
  latency_ms: number;
  motd: string;
  players_max: number;
  players_online: number;
  version_name: string;
}

type InstallState = "idle" | "running" | "done";

const STORAGE_KEY = "pars-sakura-selection";

const DEFAULT_SELECTED = new Set<string>([
  "fabric-api",
  "sodium",
  "just-zoom",
  "freecam",
  "xaeros-minimap",
  "xaeros-world-map",
  "customskinloader",
  "capes",
  "wavey-capes",
  "3dskinlayers",
  "krypton",
  "ferrite-core",
  "modmenu",
  "appleskin",
  "gamma-utils",
  "chat-heads",
  "ping-wheel",
  "craftpresence",
  "autoreconnect",
  "lambdynamiclights",
]);

/** Falling sakura petals — pure CSS, decorative only. */
function Petals() {
  const petals = useMemo(
    () =>
      Array.from({ length: 14 }, (_, i) => ({
        delay: (i * 1.7) % 12,
        duration: 9 + (i % 5) * 2.3,
        left: (i * 7.3 + 4) % 96,
        opacity: 0.25 + ((i * 13) % 40) / 100,
        size: 7 + (i % 4) * 3,
        sway: 14 + (i % 6) * 9,
      })),
    [],
  );
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      <style>{`
        @keyframes pars-sakura-fall {
          0% { transform: translate3d(0, -6%, 0) rotate(0deg); }
          50% { transform: translate3d(var(--sway), 55vh, 0) rotate(200deg); }
          100% { transform: translate3d(0, 112%, 0) rotate(380deg); }
        }
      `}</style>
      {petals.map((p) => (
        <div
          className="absolute -top-4"
          key={p.delay}
          style={
            {
              animation: `pars-sakura-fall ${p.duration}s linear infinite`,
              animationDelay: `${p.delay}s`,
              background:
                "linear-gradient(135deg, #f9a8d4 0%, #f472b6 55%, #fda4af 100%)",
              borderRadius: "60% 0 60% 0",
              height: p.size,
              left: `${p.left}%`,
              opacity: p.opacity,
              transform: "rotate(30deg)",
              width: p.size,
              "--sway": `${p.sway}px`,
            } as CSSProperties
          }
        />
      ))}
    </div>
  );
}

/** Cherry-styled toggle row. */
function ToggleRow({
  checked,
  hint,
  label,
  onChange,
}: {
  checked: boolean;
  hint?: string;
  label: string;
  onChange: (v: boolean) => void;
}) {
  return (
    <button
      className={cn(
        "flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-start transition-colors",
        checked
          ? "border-rose-400/40 bg-rose-500/10"
          : "border-border/40 bg-secondary/30 hover:border-border/60",
      )}
      onClick={() => onChange(!checked)}
      type="button"
    >
      <span>
        <span className="block font-bold text-sm">{label}</span>
        {hint ? (
          <span className="block font-medium text-[11px] text-muted-foreground">
            {hint}
          </span>
        ) : null}
      </span>
      <span
        className={cn(
          "flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors",
          checked ? "bg-rose-500" : "bg-secondary",
        )}
      >
        <span
          className={cn(
            "size-5 rounded-full bg-white shadow transition-transform",
            checked ? "translate-x-5" : "translate-x-0",
          )}
        />
      </span>
    </button>
  );
}

/** Small labeled numeric input. */
function NumField({
  label,
  onChange,
  value,
}: {
  label: string;
  onChange: (v: string) => void;
  value: string;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="font-semibold text-[11px] text-muted-foreground">{label}</span>
      <input
        className="h-9 rounded-xl border border-border/50 bg-secondary/40 px-3 font-semibold text-sm outline-none transition-colors focus:border-rose-400/50"
        inputMode="decimal"
        onChange={(e) => onChange(e.target.value)}
        type="text"
        value={value}
      />
    </label>
  );
}

export default function SakuraPage() {
  const { t } = useTranslation();

  /* ── config ── */
  const [cfg, setCfg] = useState<SakuraConfig | null>(null);
  const [saving, setSaving] = useState(false);

  /* ── live session status ── */
  const [status, setStatus] = useState<SakuraSessionInfo | null>(null);

  /* ── quick join ── */
  const [pinging, setPinging] = useState(false);
  const [ping, setPing] = useState<ServerStatusLite | null>(null);
  const [versions, setVersions] = useState<string[]>([]);
  const [selectedVersion, setSelectedVersion] = useState("");
  const [joining, setJoining] = useState(false);

  /* ── chunk load ── */
  const [coords, setCoords] = useState({ x1: "0", x2: "400", z1: "0", z2: "400" });
  const [building, setBuilding] = useState(false);
  const [datapackPath, setDatapackPath] = useState("");

  /* ── bundle ── */
  const [instances, setInstances] = useState<InstanceSummaryLite[]>([]);
  const [instanceId, setInstanceId] = useState("");
  const [selected, setSelected] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) return new Set(JSON.parse(raw) as string[]);
    } catch {
      /* ignore */
    }
    return new Set(DEFAULT_SELECTED);
  });
  const [installState, setInstallState] = useState<InstallState>("idle");
  const [progress, setProgress] = useState({ current: "", done: 0, total: 0 });
  const [results, setResults] = useState<{ failed: string[]; ok: string[]; skipped: string[] }>({
    failed: [],
    ok: [],
    skipped: [],
  });
  const cancelRef = useRef(false);

  /* load config + status + instances + installed versions */
  useEffect(() => {
    let alive = true;
    sakuraGetConfig()
      .then((c) => {
        if (alive) setCfg({ ...SAKURA_DEFAULT_CONFIG, ...c });
      })
      .catch(() => {
        if (alive) setCfg({ ...SAKURA_DEFAULT_CONFIG });
      });
    invoke<InstanceSummaryLite[]>("list_instances")
      .then((list) => {
        if (!alive) return;
        setInstances(list);
        const fabric = list.find((i) => i.loader === "fabric");
        if (fabric) setInstanceId(fabric.id);
      })
      .catch(() => undefined);
    invoke<string[]>("get_installed_versions")
      .then((v) => {
        if (alive && v.length > 0) {
          setVersions(v);
          setSelectedVersion(v[0]);
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  /* poll sakura session status */
  useEffect(() => {
    let alive = true;
    const tick = () => {
      invoke<SakuraSessionInfo | null>("sakura_session_status")
        .then((s) => {
          if (alive) setStatus(s);
        })
        .catch(() => undefined);
    };
    tick();
    const id = window.setInterval(tick, 2500);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);

  /* ping MethoriaCraft */
  const doPing = useCallback(() => {
    setPinging(true);
    invoke<ServerStatusLite>("servers_ping", {
      host: SAKURA_DEFAULT_SERVER,
      port: SAKURA_DEFAULT_PORT,
    })
      .then((s) => setPing(s))
      .catch(() => setPing(null))
      .finally(() => setPinging(false));
  }, []);

  useEffect(() => {
    doPing();
    const id = window.setInterval(doPing, 20000);
    return () => window.clearInterval(id);
  }, [doPing]);

  const persistSelection = (next: Set<string>) => {
    setSelected(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(next)));
    } catch {
      /* ignore */
    }
  };

  const saveConfig = () => {
    if (!cfg) return;
    setSaving(true);
    sakuraSetConfig(cfg)
      .then(() => toast.success(t("sakura_saved", "تنظیمات ساکورا ذخیره شد")))
      .catch(() => toast.error(t("sakura_save_failed", "ذخیره نشد")))
      .finally(() => setSaving(false));
  };

  const quickJoin = () => {
    if (!selectedVersion) {
      toast.error(t("sakura_pick_version", "اول یه نسخه نصب کن"));
      return;
    }
    setJoining(true);
    invoke<{ pid: number }>("play", {
      selectedVersion,
      directConnect: { server: SAKURA_DEFAULT_SERVER, port: SAKURA_DEFAULT_PORT },
    })
      .then(() => {
        toast.success(
          t("sakura_joining", "دارم وصل می‌کنم به مدوریا — ساکورا نگهبانه"),
        );
      })
      .catch(() => {
        toast.error(t("sakura_join_failed", "اجرا نشد — پروفایل یا نسخه رو چک کن"));
      })
      .finally(() => setJoining(false));
  };

  const buildDatapack = () => {
    const x1 = Math.round(Number(coords.x1));
    const x2 = Math.round(Number(coords.x2));
    const z1 = Math.round(Number(coords.z1));
    const z2 = Math.round(Number(coords.z2));
    if (![x1, x2, z1, z2].every(Number.isFinite)) {
      toast.error(t("sakura_bad_coords", "مختصات عددی نیست"));
      return;
    }
    setBuilding(true);
    sakuraBuildChunkDatapack({ x1, x2, z1, z2 })
      .then((path) => {
        setDatapackPath(path);
        toast.success(t("sakura_datapack_ok", "دیتاپک چانک‌لود ساخته شد"));
      })
      .catch(() => toast.error(t("sakura_datapack_fail", "ساخت دیتاپک شکست خورد")))
      .finally(() => setBuilding(false));
  };

  const installBundle = async () => {
    if (installState === "running") {
      cancelRef.current = true;
      return;
    }
    if (!instanceId) {
      toast.error(t("sakura_pick_instance", "یه نسخه Fabric انتخاب کن"));
      return;
    }
    const instance = instances.find((i) => i.id === instanceId);
    if (!instance) return;
    if (instance.loader !== "fabric") {
      toast.error(
        t(
          "sakura_needs_fabric",
          "پک ساکورا مخصوص نسخه‌های Fabric هست — از کتابخانه یه نسخه Fabric نصب کن",
        ),
      );
      return;
    }
    const slugs = SAKURA_CURATED_MODS.filter((m) => selected.has(m.slug)).map(
      (m) => m.slug,
    );
    if (slugs.length === 0) return;
    cancelRef.current = false;
    setInstallState("running");
    setResults({ failed: [], ok: [], skipped: [] });
    const ok: string[] = [];
    const skipped: string[] = [];
    const failed: string[] = [];
    let done = 0;
    for (const slug of slugs) {
      if (cancelRef.current) break;
      setProgress({ current: slug, done, total: slugs.length });
      try {
        let candidates = await invoke<ModrinthVersionLite[]>(
          "modrinth_get_project_versions",
          { gameVersion: instance.gameVersion, loader: "fabric", projectId: slug },
        ).catch(() => []);
        if (candidates.length === 0) {
          // retry without the loader facet, then match manually
          candidates = await invoke<ModrinthVersionLite[]>(
            "modrinth_get_project_versions",
            { gameVersion: instance.gameVersion, loader: "", projectId: slug },
          ).catch(() => []);
        }
        const best =
          candidates.find((v) =>
            (v.loaders ?? []).some((l) => l.toLowerCase() === "fabric"),
          ) ?? candidates[0];
        if (!best) {
          skipped.push(slug);
        } else {
          await invoke<string>("modrinth_download_item", {
            category: "mods",
            instanceId,
            versionId: best.id,
          });
          ok.push(slug);
        }
      } catch {
        failed.push(slug);
      }
      done += 1;
    }
    setResults({ failed, ok, skipped });
    setProgress({ current: "", done, total: slugs.length });
    setInstallState("done");
    if (failed.length === 0 && skipped.length === 0) {
      toast.success(t("sakura_bundle_done", "پک ساکورا کامل نصب شد — خفن!"));
    } else {
      toast.warning(
        t(
          "sakura_bundle_partial",
          `${ok.length} تا نصب شد، ${skipped.length} برای این ورژن نبود، ${failed.length} خطا خورد`,
        ),
      );
    }
  };

  const openDatapackFolder = () => {
    if (!datapackPath) return;
    const parent = datapackPath.replace(/[\\/]+[^\\/]+$/, "");
    openPath(parent).catch(() => undefined);
  };

  const openModsFolder = () => {
    if (!instanceId) return;
    invoke<void>("open_instance_folder", { folder: "mods", instanceId }).catch(
      () => undefined,
    );
  };

  const stateColor =
    status === null
      ? "text-muted-foreground"
      : status.state === "watching"
        ? "text-emerald-400"
        : status.state.startsWith("reconnect") || status.state.startsWith("relaunch")
          ? "text-amber-400"
          : status.state === "closed" || status.state === "gave-up"
            ? "text-rose-400"
            : "text-muted-foreground";

  const stateText =
    status === null
      ? t("sakura_state_idle", "فعلاً خاموش — با زدن Play فعال می‌شه")
      : status.state === "watching"
        ? t("sakura_state_watching", "نگهبانی فعاله — چت و اتصال زیر نظر")
        : status.state.startsWith("reconnect-wait")
          ? t("sakura_state_wait", `تلاش ${status.attempt} برای وصل دوباره...`)
          : status.state.startsWith("relaunch")
            ? t("sakura_state_relaunch", "دارم دوباره اجراش می‌کنم...")
            : status.state === "closed"
              ? t("sakura_state_closed", "بازی بسته شد")
              : status.state;

  return (
    <div className="relative flex h-full flex-col gap-4">
      <Petals />

      {/* ── hero ── */}
      <div className="relative z-10 flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-400/25 bg-gradient-to-rtl from-rose-500/15 via-transparent to-pink-500/10 p-4">
        <div className="flex items-center gap-3">
          <div className="flex size-12 items-center justify-center rounded-2xl border border-rose-400/40 bg-rose-500/15">
            <Flower2 className="size-6 text-rose-300" />
          </div>
          <div>
            <div className="flex items-center gap-2 font-black text-lg leading-tight">
              {t("sakura_title", "ساکورا سنتر")}
              <span className="rounded-full border border-rose-400/40 bg-rose-500/15 px-2 py-0.5 font-bold text-[10px] text-rose-300">
                v3.0.0
              </span>
            </div>
            <div className="font-medium text-[11px] text-muted-foreground">
              {t(
                "sakura_subtitle",
                "همه قابلیت‌های ساکورا — اینجا داخل پارس لانچر، بدون هیچ کد بیگانه",
              )}
            </div>
          </div>
        </div>
        <div className="rounded-xl border border-border/40 bg-secondary/30 px-3 py-2">
          <div className={cn("font-bold text-xs", stateColor)}>{stateText}</div>
          {status?.server ? (
            <div className="font-medium text-[10px] text-muted-foreground">
              {status.server}:{status.port ?? 25565}
            </div>
          ) : null}
        </div>
      </div>

      <div className="relative z-10 grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-y-auto pb-2 xl:grid-cols-2">
        {/* ── quick join ── */}
        <section className="rounded-2xl border border-border/40 bg-secondary/20 p-4">
          <div className="mb-3 flex items-center gap-2">
            <Server className="size-4 text-rose-300" />
            <h2 className="font-black text-sm">
              {t("sakura_quick_join", "ورود سریع به مدوریا")}
            </h2>
            <span className="ms-auto flex items-center gap-1.5 font-semibold text-[10px] text-muted-foreground tabular-nums">
              {pinging ? (
                <Loader2 className="size-3 animate-spin" />
              ) : null}
              {ping
                ? `${ping.players_online}/${ping.players_max} — ${ping.latency_ms}ms`
                : t("sakura_server_off", "سرور در دسترس نیست")}
            </span>
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            <label className="flex flex-col gap-1 sm:col-span-2">
              <span className="font-semibold text-[11px] text-muted-foreground">
                {t("sakura_version", "نسخه نصب‌شده")}
              </span>
              <select
                className="h-9 rounded-xl border border-border/50 bg-secondary/40 px-2 font-semibold text-sm outline-none"
                onChange={(e) => setSelectedVersion(e.target.value)}
                value={selectedVersion}
              >
                {versions.length === 0 ? (
                  <option value="">{t("sakura_no_versions", "نسخه‌ای نصب نیست")}</option>
                ) : null}
                {versions.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="mt-auto flex h-9 items-center justify-center gap-1.5 rounded-xl bg-rose-500 font-bold text-sm text-white transition-colors hover:bg-rose-400 disabled:opacity-50"
              disabled={joining || !selectedVersion}
              onClick={quickJoin}
              type="button"
            >
              {joining ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Play className="size-4" />
              )}
              {t("sakura_join", "وصل شو")}
            </button>
          </div>
          <div className="mt-2 rounded-xl border border-border/30 bg-secondary/20 px-3 py-2 font-medium text-[10px] text-muted-foreground">
            {t(
              "sakura_guard_hint",
              "وقتی داخل بازی باشی، ساکورا اتومات چت رو می‌پايه: هر کی اسمت رو بگه دینگ می‌خوری؛ کیک/قطعی هم بیاد خودت رو برمی‌گردونه داخل سرور.",
            )}
          </div>
        </section>

        {/* ── session settings ── */}
        <section className="rounded-2xl border border-border/40 bg-secondary/20 p-4">
          <div className="mb-3 flex items-center gap-2">
            <BellRing className="size-4 text-rose-300" />
            <h2 className="font-black text-sm">
              {t("sakura_session_title", "نگهبان ساکورا")}
            </h2>
            <button
              className="ms-auto flex items-center gap-1 rounded-lg border border-rose-400/40 bg-rose-500/10 px-2 py-1 font-bold text-[10px] text-rose-300 transition-colors hover:bg-rose-500/20"
              onClick={() => sakuraTestDing().catch(() => undefined)}
              type="button"
            >
              <BellRing className="size-3" />
              {t("sakura_test_ding", "تست دینگ")}
            </button>
          </div>
          {cfg ? (
            <div className="flex flex-col gap-2">
              <ToggleRow
                checked={cfg.dingEnabled}
                hint={t("sakura_ding_hint", "وقتی کسی اسمت رو توی چت بنویسه صدای دینگ بده")}
                label={t("sakura_ding_label", "دینگ تگ اسم (@من)")}
                onChange={(v) => setCfg({ ...cfg, dingEnabled: v })}
              />
              <ToggleRow
                checked={cfg.reconnectEnabled}
                hint={t("sakura_reconnect_hint", "بعد از کیک/قطعی خودش برمی‌گرده به مدوریا")}
                label={t("sakura_reconnect_label", "وصل دوباره خودکار")}
                onChange={(v) => setCfg({ ...cfg, reconnectEnabled: v })}
              />
              <div className="grid grid-cols-3 gap-2">
                <NumField
                  label={t("sakura_ding_cd", "فاصله دینگ (ثانیه)")}
                  onChange={(v) => setCfg({ ...cfg, dingCooldownSecs: Number(v) || 1 })}
                  value={String(cfg.dingCooldownSecs)}
                />
                <NumField
                  label={t("sakura_reconnect_delay", "تاخیر وصل (ثانیه)")}
                  onChange={(v) => setCfg({ ...cfg, reconnectDelaySecs: Number(v) || 2 })}
                  value={String(cfg.reconnectDelaySecs)}
                />
                <NumField
                  label={t("sakura_reconnect_tries", "حداکثر تلاش")}
                  onChange={(v) => setCfg({ ...cfg, reconnectMaxTries: Number(v) || 1 })}
                  value={String(cfg.reconnectMaxTries)}
                />
              </div>
              <div className="flex gap-2">
                <button
                  className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl bg-primary font-bold text-sm text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
                  disabled={saving}
                  onClick={saveConfig}
                  type="button"
                >
                  {saving ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Save className="size-4" />
                  )}
                  {t("sakura_save", "ذخیره تنظیمات")}
                </button>
                {status && status.state === "watching" ? (
                  <button
                    className="flex h-9 items-center justify-center gap-1.5 rounded-xl border border-border/50 bg-secondary/40 px-3 font-bold text-sm text-muted-foreground transition-colors hover:text-foreground"
                    onClick={() => sakuraStopSession().catch(() => undefined)}
                    type="button"
                  >
                    <Square className="size-3.5" />
                    {t("sakura_stop_short", "خاموش")}
                  </button>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="animate-pulse font-semibold text-sm text-muted-foreground">
              {t("sakura_loading_cfg", "داریم تنظیمات رو میاریم...")}
            </div>
          )}
        </section>

        {/* ── chunk load ── */}
        <section className="rounded-2xl border border-border/40 bg-secondary/20 p-4">
          <div className="mb-3 flex items-center gap-2">
            <MapPin className="size-4 text-rose-300" />
            <h2 className="font-black text-sm">
              {t("sakura_chunk_title", "چانک‌لود (Forceload)")}
            </h2>
          </div>
          <p className="mb-2 font-medium text-[11px] text-muted-foreground">
            {t(
              "sakura_chunk_hint",
              "مختصات دو گوشه ناحیه رو بده تا یه دیتاپک بسازم که اون ناحیه همیشه لود بمونه — فکتوری/کاشتی روشن می‌مونه (روی سرور برای ادمین).",
            )}
          </p>
          <div className="grid grid-cols-4 gap-2">
            {(["x1", "z1", "x2", "z2"] as const).map((k) => (
              <NumField
                key={k}
                label={k.toUpperCase()}
                onChange={(v) => setCoords({ ...coords, [k]: v })}
                value={coords[k]}
              />
            ))}
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              className="flex h-9 items-center justify-center gap-1.5 rounded-xl bg-rose-500 px-3 font-bold text-sm text-white transition-colors hover:bg-rose-400 disabled:opacity-50"
              disabled={building}
              onClick={buildDatapack}
              type="button"
            >
              {building ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <MapPin className="size-4" />
              )}
              {t("sakura_chunk_build", "ساخت دیتاپک")}
            </button>
            {datapackPath ? (
              <button
                className="flex h-9 items-center justify-center gap-1.5 rounded-xl border border-border/50 bg-secondary/40 px-3 font-bold text-sm text-muted-foreground transition-colors hover:text-foreground"
                onClick={openDatapackFolder}
                type="button"
              >
                <FolderOpen className="size-4" />
                {t("sakura_open_folder", "باز کردن پوشه")}
              </button>
            ) : null}
          </div>
          {datapackPath ? (
            <div className="mt-2 truncate rounded-xl border border-border/30 bg-secondary/20 px-3 py-2 font-medium text-[10px] text-muted-foreground" dir="ltr">
              {datapackPath}
            </div>
          ) : null}
        </section>

        {/* ── music link ── */}
        <section className="flex flex-col justify-between rounded-2xl border border-border/40 bg-gradient-to-rtl from-pink-500/10 via-transparent to-rose-500/10 p-4">
          <div className="flex items-center gap-2">
            <Music2 className="size-4 text-rose-300" />
            <h2 className="font-black text-sm">
              {t("sakura_music_title", "موزیک کلاسیک فارسی")}
            </h2>
          </div>
          <p className="my-2 font-medium text-[11px] text-muted-foreground">
            {t(
              "sakura_music_hint",
              "۱۹۰ آهنگ از هایده، ابی، شاپور، گوگوش، داریوش و... — پخش آنلاین از آرشیو عمومی، بدون ذخیره فایل روی سیستمت.",
            )}
          </p>
          <Link
            className="flex h-9 items-center justify-center gap-1.5 rounded-xl bg-rose-500 font-bold text-sm text-white transition-colors hover:bg-rose-400"
            to="/music"
          >
            <Music2 className="size-4" />
            {t("sakura_music_open", "باز کردن پخش‌کننده")}
          </Link>
        </section>

        {/* ── sakura bundle ── */}
        <section className="rounded-2xl border border-rose-400/25 bg-secondary/20 p-4 xl:col-span-2">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Download className="size-4 text-rose-300" />
            <h2 className="font-black text-sm">
              {t("sakura_bundle_title", "پک خفن ساکورا — ۳۴ مود متن‌باز")}
            </h2>
            <div className="ms-auto flex items-center gap-2">
              <button
                className="rounded-lg border border-border/50 bg-secondary/40 px-2 py-1 font-bold text-[10px] text-muted-foreground transition-colors hover:text-foreground"
                onClick={() => persistSelection(new Set(SAKURA_CURATED_MODS.map((m) => m.slug)))}
                type="button"
              >
                {t("sakura_select_all", "انتخاب همه")}
              </button>
              <button
                className="rounded-lg border border-border/50 bg-secondary/40 px-2 py-1 font-bold text-[10px] text-muted-foreground transition-colors hover:text-foreground"
                onClick={() => persistSelection(new Set())}
                type="button"
              >
                {t("sakura_select_none", "هیچی")}
              </button>
              <button
                className="rounded-lg border border-border/50 bg-secondary/40 px-2 py-1 font-bold text-[10px] text-muted-foreground transition-colors hover:text-foreground"
                onClick={() => persistSelection(new Set(DEFAULT_SELECTED))}
                type="button"
              >
                {t("sakura_select_default", "پیشنهادی")}
              </button>
            </div>
          </div>

          <div className="mb-3 flex flex-wrap items-end gap-2">
            <label className="flex min-w-56 flex-col gap-1">
              <span className="font-semibold text-[11px] text-muted-foreground">
                {t("sakura_target_instance", "نسخه مقصد (باید Fabric باشه)")}
              </span>
              <select
                className="h-9 rounded-xl border border-border/50 bg-secondary/40 px-2 font-semibold text-sm outline-none"
                onChange={(e) => setInstanceId(e.target.value)}
                value={instanceId}
              >
                {instances.length === 0 ? (
                  <option value="">{t("sakura_no_instances", "نسخه‌ای نداری")}</option>
                ) : null}
                {instances.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.displayName} — {i.gameVersion} ({i.loader})
                  </option>
                ))}
              </select>
            </label>
            <button
              className="flex h-9 items-center justify-center gap-1.5 rounded-xl border border-border/50 bg-secondary/40 px-3 font-bold text-sm text-muted-foreground transition-colors hover:text-foreground"
              onClick={openModsFolder}
              type="button"
            >
              <FolderOpen className="size-4" />
              {t("sakura_open_mods", "پوشه مودها")}
            </button>
            <button
              className={cn(
                "flex h-9 items-center justify-center gap-1.5 rounded-xl px-4 font-bold text-sm text-white transition-colors disabled:opacity-50",
                installState === "running"
                  ? "bg-amber-500 hover:bg-amber-400"
                  : "bg-rose-500 hover:bg-rose-400",
              )}
              disabled={instances.length === 0}
              onClick={installBundle}
              type="button"
            >
              {installState === "running" ? (
                <X className="size-4" />
              ) : (
                <Download className="size-4" />
              )}
              {installState === "running"
                ? t("sakura_bundle_stop", "لغو نصب")
                : t("sakura_bundle_install", "نصب پک ساکورا")}
            </button>
          </div>

          {installState !== "idle" ? (
            <div className="mb-3 rounded-xl border border-border/30 bg-secondary/20 p-3">
              <div className="mb-1.5 flex items-center justify-between font-semibold text-[11px]">
                <span dir="ltr">{progress.current || "…"}</span>
                <span className="text-muted-foreground tabular-nums">
                  {progress.done}/{progress.total}
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-secondary/60">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-rose-400 to-pink-400 transition-all"
                  style={{
                    width: `${progress.total > 0 ? (progress.done / progress.total) * 100 : 0}%`,
                  }}
                />
              </div>
              {installState === "done" ? (
                <div className="mt-2 flex flex-wrap gap-3 font-medium text-[10px]">
                  <span className="text-emerald-400">
                    {results.ok.length} نصب شد
                  </span>
                  {results.skipped.length > 0 ? (
                    <span className="text-amber-400">
                      {results.skipped.length} برای این ورژن نبود
                    </span>
                  ) : null}
                  {results.failed.length > 0 ? (
                    <span className="text-rose-400">
                      {results.failed.length} خطا — دوباره امتحان کن
                    </span>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="grid max-h-72 grid-cols-1 gap-1.5 overflow-y-auto rounded-xl border border-border/30 bg-secondary/10 p-2 sm:grid-cols-2 lg:grid-cols-3">
            {SAKURA_CURATED_MODS.map((m) => {
              const on = selected.has(m.slug);
              return (
                <button
                  className={cn(
                    "flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-start transition-colors",
                    on
                      ? "border-rose-400/40 bg-rose-500/10"
                      : "border-border/30 bg-secondary/20 hover:border-border/50",
                  )}
                  key={m.slug}
                  onClick={() => {
                    const next = new Set(selected);
                    if (on) {
                      next.delete(m.slug);
                    } else {
                      next.add(m.slug);
                    }
                    persistSelection(next);
                  }}
                  type="button"
                >
                  <span
                    className={cn(
                      "flex size-4 shrink-0 items-center justify-center rounded border",
                      on
                        ? "border-rose-400 bg-rose-500 text-white"
                        : "border-border/60 text-transparent",
                    )}
                  >
                    <Check className="size-3" />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate font-bold text-xs">{m.name}</span>
                    <span className="block truncate font-medium text-[10px] text-muted-foreground">
                      {m.desc}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      </div>

      <div className="relative z-10 shrink-0 text-center font-medium text-[10px] text-muted-foreground/60">
        {t(
          "sakura_footer",
          "معادل‌های متن‌باز قابلیت‌های Sakura Client — بازسازی اختصاصی برای Pars Launcher؛ هیچ کدی از کلاینت‌های دیگر استفاده نشده.",
        )}
      </div>
    </div>
  );
}
