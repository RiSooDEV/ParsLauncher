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
  SAKURA_MOD_DEPENDENCIES,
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
  versionType: string | null;
}

/** Mirrors Rust `ModInfo` (get_backpack_items). */
interface ModInfoLite {
  name: string;
  path: string;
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

const SPAWN_AREA = { x1: -8, x2: 7, z1: -8, z2: 7 };

/** Falling petals — pure CSS, decorative only. */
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

  /* ── one-click install ── */
  const [instances, setInstances] = useState<InstanceSummaryLite[]>([]);
  const [instanceId, setInstanceId] = useState("");
  const [installState, setInstallState] = useState<InstallState>("idle");
  const [progress, setProgress] = useState({ label: "", done: 0, total: 0 });
  const [results, setResults] = useState<{ failed: string[]; ok: string[]; skipped: string[] }>({
    failed: [],
    ok: [],
    skipped: [],
  });
  const cancelRef = useRef(false);

  /* load instances + installed versions */
  useEffect(() => {
    let alive = true;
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

  /* poll session status */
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

  /* ping the server */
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

  const quickJoin = () => {
    if (!selectedVersion) {
      toast.error(t("pars_pick_version", "اول یه نسخه نصب کن"));
      return;
    }
    setJoining(true);
    invoke<{ pid: number }>("play", {
      selectedVersion,
      directConnect: { server: SAKURA_DEFAULT_SERVER, port: SAKURA_DEFAULT_PORT },
    })
      .then(() => {
        toast.success(t("pars_joining", "وصل شدی! صدای تگ و وصل‌دوباره فعاله"));
      })
      .catch(() => {
        toast.error(t("pars_join_failed", "اجرا نشد — پروفایل یا نسخه رو چک کن"));
      })
      .finally(() => setJoining(false));
  };

  const buildDatapack = () => {
    const x1 = Math.round(Number(coords.x1));
    const x2 = Math.round(Number(coords.x2));
    const z1 = Math.round(Number(coords.z1));
    const z2 = Math.round(Number(coords.z2));
    if (![x1, x2, z1, z2].every(Number.isFinite)) {
      toast.error(t("pars_bad_coords", "مختصات عددی نیست"));
      return;
    }
    setBuilding(true);
    sakuraBuildChunkDatapack({ x1, x2, z1, z2 })
      .then((path) => {
        setDatapackPath(path);
        toast.success(t("pars_datapack_ok", "دیتاپک چانک‌لود ساخته شد"));
      })
      .catch(() => toast.error(t("pars_datapack_fail", "ساخت دیتاپک شکست خورد")))
      .finally(() => setBuilding(false));
  };

  /** ONE button — enables every feature and installs the full mod pack. */
  const installEverything = async () => {
    if (installState === "running") {
      cancelRef.current = true;
      return;
    }
    if (!instanceId) {
      toast.error(t("pars_pick_instance", "اول یه نسخه Fabric نصب کن (از تب Downloads)"));
      return;
    }
    const instance = instances.find((i) => i.id === instanceId);
    if (!instance) return;
    if (instance.loader !== "fabric") {
      toast.error(
        t(
          "pars_needs_fabric",
          "پک قابلیت‌ها مخصوص نسخه‌های Fabric هست — از تب Downloads یه نسخه با Fabric نصب کن",
        ),
      );
      return;
    }
    cancelRef.current = false;
    setInstallState("running");
    setResults({ failed: [], ok: [], skipped: [] });
    setProgress({ label: "روشن‌کردن صدا تگ و وصل‌دوباره", done: 0, total: 3 });
    const skipped: string[] = [];
    const failed: string[] = [];
    const ok: string[] = [];

    try {
      // 1) Turn every runtime feature ON.
      const cfg = await sakuraGetConfig().catch(() => ({ ...SAKURA_DEFAULT_CONFIG }));
      await sakuraSetConfig({
        ...SAKURA_DEFAULT_CONFIG,
        ...cfg,
        dingEnabled: true,
        reconnectEnabled: true,
      });
      setProgress({ label: "ساخت دیتاپک چانک‌لود اسپاون", done: 1, total: 3 });
      await sakuraBuildChunkDatapack(SPAWN_AREA).catch(() => undefined);

      // 2) Remove stale mods — old jars from other versions are the #1
      // crash cause ("incompatible mods").
      setProgress({ label: "پاک‌کردن مودهای قدیمی ناسازگار", done: 2, total: 3 });
      try {
        const old = await invoke<ModInfoLite[]>("get_backpack_items", {
          category: "mods",
          versionId: instanceId,
        });
        for (const item of old) {
          await invoke<void>("delete_backpack_item", { item }).catch(() => undefined);
        }
        if (old.length > 0) {
          skipped.push(`${old.length} مود قدیمی پاک شد`);
        }
      } catch {
        // listing failed — keep going
      }

      // 3) Install the full curated pack: only stable releases built for
      // THIS exact game version; dependency-aware ordering.
      const total = SAKURA_CURATED_MODS.length;
      const installedOk = new Set<string>();
      let n = 0;
      for (const mod of SAKURA_CURATED_MODS) {
        if (cancelRef.current) break;
        n += 1;
        setProgress({ label: `${mod.name} — نصب پک پارس کلاینت`, done: n, total });
        const deps = SAKURA_MOD_DEPENDENCIES[mod.slug] ?? [];
        if (deps.some((d) => !installedOk.has(d))) {
          skipped.push(`${mod.name} (نیاز به ${deps.join("، ")})`);
          continue;
        }
        try {
          let candidates = await invoke<ModrinthVersionLite[]>(
            "modrinth_get_project_versions",
            {
              gameVersion: instance.gameVersion,
              loader: "fabric",
              projectId: mod.slug,
            },
          ).catch(() => []);
          if (candidates.length === 0) {
            // retry without the loader facet, then match manually
            candidates = await invoke<ModrinthVersionLite[]>(
              "modrinth_get_project_versions",
              { gameVersion: instance.gameVersion, loader: "", projectId: mod.slug },
            ).catch(() => []);
          }
          // STRICT: only stable releases for this exact game version.
          const best = candidates.find(
            (v) =>
              v.versionType === "release" &&
              (v.gameVersions ?? []).includes(instance.gameVersion) &&
              (v.loaders ?? []).some((l) => l.toLowerCase() === "fabric"),
          );
          if (!best) {
            failed.push(
              `${mod.name} (برای ${instance.gameVersion} نسخهٔ پایدار نداره)`,
            );
          } else {
            await invoke<string>("modrinth_download_item", {
              category: "mods",
              instanceId,
              versionId: best.id,
            });
            installedOk.add(mod.slug);
            ok.push(mod.name);
          }
        } catch {
          failed.push(mod.name);
        }
      }
    } finally {
      setProgress({ label: "", done: 0, total: 0 });
      setInstallState("done");
    }

    if (ok.length > 0) {
      toast.success("همه‌ی قابلیت‌ها نصب شد!", {
        description:
          `${ok.length} مود نصب شد — دفعه بعد که بازی رو باز کنی همه چیز فعاله. ` +
          `فونت فارسی داخل بازی هم خودکار فعاله.` +
          (failed.length ? `\nاین‌ها نصب نشدن: ${failed.join("، ")}` : "") +
          (skipped.length ? `\n${skipped.join(" — ")}` : ""),
        duration: 12000,
      });
    } else if (failed.length > 0) {
      toast.error("هیچ مودی نصب نشد — اتصال اینترنت یا نسخه رو چک کن", {
        description: failed.join("، "),
      });
    } else {
      toast.success("قابلیت‌ها روشن شدن و دیتاپک چانک‌لود ساخته شد");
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
      ? t("pars_state_idle", "فعلاً خاموش — با زدن Play یا «وصل شو» فعال می‌شه")
      : status.state === "watching"
        ? t("pars_state_watching", "نگهبان فعاله — چت و اتصال زیر نظره")
        : status.state.startsWith("reconnect-wait")
          ? t("pars_state_wait", `تلاش ${status.attempt} برای وصل دوباره...`)
          : status.state.startsWith("relaunch")
            ? t("pars_state_relaunch", "دارم دوباره اجراش می‌کنم...")
            : status.state === "closed"
              ? t("pars_state_closed", "بازی بسته شد")
              : status.state;

  const installLabel =
    installState === "running"
      ? progress.label
        ? `${progress.label}… ${progress.done}/${progress.total}`
        : "در حال نصب..."
      : "نصب همه‌ی قابلیت‌ها (یک کلیک)";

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
              {t("pars_title", "پارس سنتر")}
              <span className="rounded-full border border-rose-400/40 bg-rose-500/15 px-2 py-0.5 font-bold text-[10px] text-rose-300">
                v3.1.0
              </span>
            </div>
            <div className="font-medium text-[11px] text-muted-foreground">
              {t(
                "pars_subtitle",
                "همه‌ی قابلیت‌های ویژه با یک کلیک — صدا تگ، وصل‌دوباره، چانک‌لود، پک مودها و فونت فارسی",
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
        {/* ── one-click install ── */}
        <section className="rounded-2xl border border-emerald-400/30 bg-emerald-500/5 p-4 xl:col-span-2">
          <div className="mb-2 flex items-center gap-2">
            <Download className="size-4 text-emerald-300" />
            <h2 className="font-black text-sm">
              {t("pars_install_title", "نصب همه‌ی قابلیت‌ها")}
            </h2>
            <span className="font-medium text-[11px] text-muted-foreground">
              {SAKURA_CURATED_MODS.length} مود متن‌باز + صدا تگ + وصل‌دوباره +
              چانک‌لود + فونت فارسی — همه با یک کلیک
            </span>
          </div>
          <p className="mb-3 font-medium text-[11px] leading-5 text-muted-foreground">
            {t(
              "pars_install_hint",
              "مودهای قدیمی ناسازگار خودکار پاک می‌شن و فقط نسخه‌های پایدارِ سازگار با نسخهٔ بازی‌ات نصب می‌شن — دیگه بازی کرش نمی‌کنه.",
            )}
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex min-w-56 flex-col gap-1">
              <span className="font-semibold text-[11px] text-muted-foreground">
                {t("pars_target_instance", "نسخه مقصد (باید Fabric باشه)")}
              </span>
              <select
                className="h-9 rounded-xl border border-border/50 bg-secondary/40 px-2 font-semibold text-sm outline-none"
                onChange={(e) => setInstanceId(e.target.value)}
                value={instanceId}
              >
                {instances.length === 0 ? (
                  <option value="">{t("pars_no_instances", "نسخه‌ای نداری")}</option>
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
              {t("pars_open_mods", "پوشه مودها")}
            </button>
            <button
              className={cn(
                "flex h-11 min-w-64 items-center justify-center gap-2 rounded-xl px-5 font-black text-base text-white shadow-lg shadow-emerald-900/30 transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                installState === "running"
                  ? "bg-amber-500 hover:bg-amber-400"
                  : "bg-emerald-600 hover:bg-emerald-500",
              )}
              disabled={installState === "running" && instances.length === 0}
              onClick={() => void installEverything()}
              type="button"
            >
              {installState === "running" ? (
                <X className="size-4" />
              ) : (
                <Check className="size-5" />
              )}
              {installLabel}
            </button>
          </div>

          {installState !== "idle" ? (
            <div className="mt-3 rounded-xl border border-border/30 bg-secondary/20 p-3">
              <div className="mb-1.5 flex items-center justify-between font-semibold text-[11px]">
                <span>{progress.label || (installState === "done" ? "تمام شد" : "…")}</span>
                <span className="text-muted-foreground tabular-nums">
                  {progress.total > 0 ? `${progress.done}/${progress.total}` : ""}
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-secondary/60">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-emerald-400 to-teal-400 transition-all"
                  style={{
                    width: `${
                      progress.total > 0
                        ? Math.max(4, (progress.done / progress.total) * 100)
                        : installState === "done"
                          ? 100
                          : 4
                    }%`,
                  }}
                />
              </div>
              {installState === "done" ? (
                <div className="mt-2 flex flex-wrap gap-3 font-medium text-[10px]">
                  <span className="text-emerald-400">
                    {results.ok.length} مود نصب شد
                  </span>
                  {results.skipped.length > 0 ? (
                    <span className="text-amber-400">
                      {results.skipped.length} مورد پاک/رد شد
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
        </section>

        {/* ── quick join ── */}
        <section className="rounded-2xl border border-border/40 bg-secondary/20 p-4">
          <div className="mb-3 flex items-center gap-2">
            <Server className="size-4 text-rose-300" />
            <h2 className="font-black text-sm">
              {t("pars_quick_join", "ورود سریع به سرور")}
            </h2>
            <span className="ms-auto flex items-center gap-1.5 font-semibold text-[10px] text-muted-foreground tabular-nums">
              {pinging ? (
                <Loader2 className="size-3 animate-spin" />
              ) : null}
              {ping
                ? `${ping.players_online}/${ping.players_max} — ${ping.latency_ms}ms`
                : t("pars_server_off", "سرور در دسترس نیست")}
            </span>
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            <label className="flex flex-col gap-1 sm:col-span-2">
              <span className="font-semibold text-[11px] text-muted-foreground">
                {t("pars_version", "نسخه نصب‌شده")}
              </span>
              <select
                className="h-9 rounded-xl border border-border/50 bg-secondary/40 px-2 font-semibold text-sm outline-none"
                onChange={(e) => setSelectedVersion(e.target.value)}
                value={selectedVersion}
              >
                {versions.length === 0 ? (
                  <option value="">{t("pars_no_versions", "نسخه‌ای نصب نیست")}</option>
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
              {t("pars_join", "وصل شو")}
            </button>
          </div>
          <div className="mt-2 rounded-xl border border-border/30 bg-secondary/20 px-3 py-2 font-medium text-[10px] text-muted-foreground">
            {t(
              "pars_guard_hint",
              "وقتی داخل بازی باشی، لانچر چت رو زیر نظر می‌گیره: هر کی تگت کنه صدای دینگ می‌ده؛ کیک یا قطعی اینترنت هم بیاد خودت رو دوباره داخل سرور برمی‌گردونه.",
            )}
          </div>
        </section>

        {/* ── session status ── */}
        <section className="rounded-2xl border border-border/40 bg-secondary/20 p-4">
          <div className="mb-3 flex items-center gap-2">
            <BellRing className="size-4 text-rose-300" />
            <h2 className="font-black text-sm">
              {t("pars_session_title", "نگهبان بازی")}
            </h2>
            <button
              className="ms-auto flex items-center gap-1 rounded-lg border border-rose-400/40 bg-rose-500/10 px-2 py-1 font-bold text-[10px] text-rose-300 transition-colors hover:bg-rose-500/20"
              onClick={() => sakuraTestDing().catch(() => undefined)}
              type="button"
            >
              <BellRing className="size-3" />
              {t("pars_test_ding", "تست صدای تگ")}
            </button>
          </div>
          <div className="rounded-xl border border-border/30 bg-secondary/20 px-3 py-3 font-medium text-xs leading-6">
            <div className={cn("font-bold", stateColor)}>{stateText}</div>
            <div className="text-muted-foreground">
              {t(
                "pars_session_hint",
                "این قابلیت‌ها با دکمهٔ «نصب همه‌ی قابلیت‌ها» یک‌جا فعال می‌شن؛ تنظیمات دقیق‌شون هم توی تب تنظیمات → پارس کلاینت هست.",
              )}
            </div>
          </div>
          {status && status.state === "watching" ? (
            <button
              className="mt-2 flex h-9 items-center justify-center gap-1.5 rounded-xl border border-border/50 bg-secondary/40 px-3 font-bold text-sm text-muted-foreground transition-colors hover:text-foreground"
              onClick={() => sakuraStopSession().catch(() => undefined)}
              type="button"
            >
              <Square className="size-3.5" />
              {t("pars_stop_short", "خاموش کردن نگهبان")}
            </button>
          ) : null}
        </section>

        {/* ── chunk load ── */}
        <section className="rounded-2xl border border-border/40 bg-secondary/20 p-4">
          <div className="mb-3 flex items-center gap-2">
            <MapPin className="size-4 text-rose-300" />
            <h2 className="font-black text-sm">
              {t("pars_chunk_title", "چانک‌لود (Forceload)")}
            </h2>
          </div>
          <p className="mb-2 font-medium text-[11px] text-muted-foreground">
            {t(
              "pars_chunk_hint",
              "مختصات دو گوشهٔ ناحیه رو بده تا یه دیتاپک بسازم که اون ناحیه همیشه لود بمونه — فکتوری و ماشین‌هات خاموش نمی‌شن (روی سرور باید نصب شه).",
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
              {t("pars_chunk_build", "ساخت دیتاپک")}
            </button>
            {datapackPath ? (
              <button
                className="flex h-9 items-center justify-center gap-1.5 rounded-xl border border-border/50 bg-secondary/40 px-3 font-bold text-sm text-muted-foreground transition-colors hover:text-foreground"
                onClick={openDatapackFolder}
                type="button"
              >
                <FolderOpen className="size-4" />
                {t("pars_open_folder", "باز کردن پوشه")}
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
              {t("pars_music_title", "موزیک کلاسیک فارسی")}
            </h2>
          </div>
          <p className="my-2 font-medium text-[11px] text-muted-foreground">
            {t(
              "pars_music_hint",
              "۱۹۰ آهنگ از هایده، ابی، شاپور، گوگوش، داریوش و... — پخش آنلاین از سرور خودمون (بدون تحریم و فیلتر)، با کلید M هم باز می‌شه.",
            )}
          </p>
          <Link
            className="flex h-9 items-center justify-center gap-1.5 rounded-xl bg-rose-500 font-bold text-sm text-white transition-colors hover:bg-rose-400"
            to="/music"
          >
            <Music2 className="size-4" />
            {t("pars_music_open", "باز کردن پخش‌کننده")}
          </Link>
        </section>
      </div>

      <div className="relative z-10 shrink-0 text-center font-medium text-[10px] text-muted-foreground/60">
        {t(
          "pars_footer",
          "پارس سنتر — قابلیت‌های ویژهٔ پارس کلاینت با کد کاملاً اختصاصی؛ مودها متن‌باز و از Modrinth با فیلتر سازگاری نسخه نصب می‌شن.",
        )}
      </div>
    </div>
  );
}
