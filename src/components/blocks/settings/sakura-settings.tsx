import { Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useBackend, useBackendMutation } from "@/hooks/use-backend";
import type { InstanceSummary } from "@/invokes";
import {
  SAKURA_CURATED_MODS,
  SAKURA_MOD_DEPENDENCIES,
  playDing,
  sakuraBuildChunkDatapack,
  sakuraGetConfig,
  sakuraSetConfig,
  sakuraTestDing,
} from "@/lib/sakura";
import type { SakuraConfig } from "@/lib/sakura";
import { useConfig } from "@/stores/config";

/**
 * ParsClientFeatures — همه‌ی قابلیت‌های ویژه‌ی پارس کلاینت با یه دکمه:
 * «نصب همه‌ی قابلیت‌ها» صدا تگ و وصل‌شدن دوباره را روشن می‌کند، پک مودهای
 * متن‌بازِ سازگار با نسخه‌ی بازی را یک‌جا نصب می‌کند و datapack چانک‌لود
 * را می‌سازد. فونت فارسی داخل بازی هم خودکار فعال می‌شود (Vazirmatn).
 */

type Progress = {
  step: string;
  current: number;
  total: number;
  detail?: string;
};

export function SakuraSettings() {
  const version = useConfig((state) => state.version);
  const { data: instances } = useBackend({ name: "list_instances" });
  const [pending, setPending] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [doneOnce, setDoneOnce] = useState(false);

  const { mutateAsync: getVersions } = useBackendMutation({
    name: "modrinth_get_project_versions",
  });
  const { mutateAsync: downloadItem } = useBackendMutation({
    name: "modrinth_download_item",
  });
  const { mutateAsync: listMods } = useBackendMutation({
    name: "get_backpack_items",
  });
  const { mutateAsync: deleteMod } = useBackendMutation({
    name: "delete_backpack_item",
  });

  useEffect(() => {
    // Warm the config so the first click is fast.
    sakuraGetConfig().catch(() => undefined);
  }, []);

  const instance: InstanceSummary | null =
    instances?.find((i) => i.id === version) ??
    instances?.find((i) => i.loader.toLowerCase().includes("fabric")) ??
    instances?.[0] ??
    null;

  const installEverything = async () => {
    if (pending) return;
    setPending(true);
    setProgress({ step: "آماده‌سازی", current: 0, total: 100 });
    const skipped: string[] = [];
    const failed: string[] = [];
    const installed: string[] = [];

    try {
      // 1) Enable the runtime features (ding + auto reconnect).
      setProgress({
        step: "روشن‌کردن صدا تگ و وصل‌شدن دوباره",
        current: 1,
        total: 100,
      });
      const config: SakuraConfig = await sakuraGetConfig().catch(() => ({
        dingCooldownSecs: 2.5,
        dingEnabled: false,
        reconnectDelaySecs: 10,
        reconnectEnabled: false,
        reconnectMaxTries: 5,
      }));
      await sakuraSetConfig({
        ...config,
        dingEnabled: true,
        reconnectEnabled: true,
      });

      // 2) Chunk-load datapack for the spawn area.
      setProgress({ step: "ساخت datapack چانک‌لود", current: 2, total: 100 });
      await sakuraBuildChunkDatapack({
        x1: -8,
        x2: 7,
        z1: -8,
        z2: 7,
      }).catch(() => undefined);

      // 3) The curated Fabric mod pack, compatible with the instance.
      if (!instance) {
        toast.error("اول یه نسخه نصب کن (از تب Downloads)");
      } else {
        if (!instance.loader.toLowerCase().includes("fabric")) {
          toast.error("این پک مال Fabric هست — اول یه نسخه Fabric نصب کن", {
            description: `از صفحه Downloads نسخه ${instance.gameVersion} با Fabric رو نصب کن.`,
          });
        } else {
          const total = SAKURA_CURATED_MODS.length;
          const installedOk = new Set<string>();

          // 3a) Remove old jars first — stale mods from other versions
          // are the #1 crash cause ("incompatible mods").
          setProgress({
            step: "پاک‌کردن مودهای قدیمی ناسازگار",
            current: 0,
            total,
          });
          try {
            const old = await listMods({
              category: "mods",
              versionId: instance.id,
            });
            for (const item of old) {
              await deleteMod({ item }).catch(() => undefined);
            }
            if (old.length > 0) {
              skipped.push(`${old.length} مود قدیمی پاک شد`);
            }
          } catch {
            // listing failed — keep going, worst case old jars stay
          }

          let n = 0;
          for (const mod of SAKURA_CURATED_MODS) {
            n += 1;
            setProgress({
              step: "نصب پک مودهای پارس کلاینت",
              current: n,
              total,
              detail: mod.name,
            });
            // Skip dependents whose dependency failed.
            const deps = SAKURA_MOD_DEPENDENCIES[mod.slug] ?? [];
            if (deps.some((d) => !installedOk.has(d))) {
              skipped.push(`${mod.name} (نیاز به ${deps.join("، ")})`);
              continue;
            }
            try {
              const versions = await getVersions({
                gameVersion: instance.gameVersion,
                loader: "fabric",
                projectId: mod.slug,
              });
              // Strict: only stable releases for THIS exact game version.
              const target = versions.find((v) => v.versionType === "release");
              if (!target) {
                failed.push(`${mod.name} (برای ${instance.gameVersion} نسخهٔ پایدار نداره)`);
                continue;
              }
              await downloadItem({
                category: "mods",
                instanceId: instance.id,
                versionId: target.id,
              });
              installedOk.add(mod.slug);
              installed.push(mod.name);
            } catch {
              failed.push(mod.name);
            }
          }
        }
      }

      setProgress(null);
      setDoneOnce(true);
      const okCount = installed.length;
      if (okCount > 0) {
        toast.success("همه‌ی قابلیت‌ها نصب شد!", {
          description:
            `${okCount} مود نصب شد — دفعه بعد که بازی رو باز کنی همه چیز فعاله. ` +
            `فونت فارسی داخل بازی هم خودکار فعال می‌شه.` +
            (failed.length ? `\nاین‌ها نصب نشدن: ${failed.join("، ")}` : "") +
            (skipped.length ? `\n${skipped.join(" — ")}` : ""),
          duration: 12000,
        });
      } else if (failed.length > 0) {
        toast.error("هیچ مودی نصب نشد — اتصال اینترنت یا نسخه رو چک کن", {
          description: failed.join("، "),
        });
      } else {
        toast.success("قابلیت‌ها روشن شدن و چانک‌لود ساخته شد", {
          description:
            "فونت فارسی داخل بازی هم با اجرای بعدی بازی فعال می‌شه.",
        });
      }
    } catch (err) {
      setProgress(null);
      toast.error(`نصب نشد: ${String(err)}`);
    } finally {
      setPending(false);
    }
  };

  const testDing = () => {
    sakuraTestDing()
      .then(() => playDing())
      .then(() => toast.success("دینگ! همین صدا توی بازی میاد"))
      .catch(() => toast.error("تست نشد"));
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-2xl border border-primary/25 bg-primary/5 p-5">
        <div className="flex items-center gap-2 font-black text-base text-primary">
          <Sparkles className="size-4" />
          قابلیت‌های پارس کلاینت
        </div>
        <div className="mt-1.5 font-medium text-muted-foreground text-xs leading-6">
          یه دکمه، همه‌چیز آماده: صدای تگ، وصل‌شدن دوبارهٔ خودکار، پک مودهای
          متن‌بازِ سازگار با نسخهٔ بازی، datapack چانک‌لود و فونت فارسی داخل
          بازی. نیازی به فعال‌کردن تک‌تک قابلیت‌ها نیست.
        </div>

        <button
          className="mt-4 w-full rounded-xl bg-emerald-600 px-5 py-3.5 font-black text-white text-base shadow-lg shadow-emerald-900/30 transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-60"
          disabled={pending}
          onClick={() => void installEverything()}
          type="button"
        >
          {pending
            ? progress
              ? `${progress.step}… ${progress.current}/${progress.total}` +
                (progress.detail ? ` — ${progress.detail}` : "")
              : "در حال نصب..."
            : doneOnce
              ? "نصب دوباره همه‌ی قابلیت‌ها"
              : "نصب همه‌ی قابلیت‌ها (یک کلیک)"}
        </button>

        {pending && progress ? (
          <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-secondary">
            <div
              className="h-full rounded-full bg-emerald-500 transition-all"
              style={{
                width: `${Math.max(
                  4,
                  Math.round((progress.current / Math.max(1, progress.total)) * 100),
                )}%`,
              }}
            />
          </div>
        ) : null}

        {instance ? (
          <div className="mt-3 font-medium text-[11px] text-muted-foreground">
            نسخهٔ فعال: {instance.displayName} ({instance.gameVersion} ·{" "}
            {instance.loader.toUpperCase()})
          </div>
        ) : (
          <div className="mt-3 font-medium text-[11px] text-amber-400/80">
            هنوز نسخه‌ای نصب نکردی — از تب Downloads یه نسخه با Fabric بگیر.
          </div>
        )}

        <div className="mt-2 flex flex-wrap items-center gap-2 font-medium text-muted-foreground text-[11px]">
          <button
            className="rounded-lg bg-secondary/60 px-3 py-1.5 font-bold transition-colors hover:bg-secondary"
            onClick={testDing}
            type="button"
          >
            تست صدای تگ
          </button>
          <span>— بقیه‌ی تنظیمات خودکار ذخیره می‌شن.</span>
        </div>
      </div>
    </div>
  );
}
