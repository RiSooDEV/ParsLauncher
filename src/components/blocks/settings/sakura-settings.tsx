import { Sparkles } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useBackend, useBackendMutation } from "@/hooks/use-backend";
import type { InstanceSummary } from "@/invokes";
import {
  SAKURA_CURATED_MODS,
  playDing,
  sakuraBuildChunkDatapack,
  sakuraGetConfig,
  sakuraSetConfig,
  sakuraTestDing,
} from "@/lib/sakura";
import type { SakuraConfig } from "@/lib/sakura";
import { cn } from "@/lib/utils";
import { useConfig } from "@/stores/config";

/**
 * SakuraSettings — قابلیت‌های سبک Sakura که برای پارس لانچر از صفر
 * ساخته شدن: صدا تگ (Ding)، وصل‌شدن دوباره خودکار، چانک‌لود و
 * پک مودهای متن‌باز مدوریا. (بدون کپی از کد ساکورا)
 */
export function SakuraSettings() {
  const [config, setConfig] = useState<SakuraConfig | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    sakuraGetConfig()
      .then(setConfig)
      .catch(() =>
        setConfig({
          dingCooldownSecs: 2.5,
          dingEnabled: true,
          reconnectDelaySecs: 10,
          reconnectEnabled: true,
          reconnectMaxTries: 5,
        }),
      );
  }, []);

  const apply = (patch: Partial<SakuraConfig>) => {
    if (!config) {
      return;
    }
    const next = { ...config, ...patch };
    setConfig(next);
    setSaving(true);
    sakuraSetConfig(next)
      .catch(() => toast.error("ذخیره تنظیمات نشد"))
      .finally(() => setSaving(false));
  };

  if (!config) {
    return (
      <div className="animate-pulse py-10 text-center font-semibold text-muted-foreground text-sm">
        در حال بارگذاری تنظیمات ساکورا...
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <Header />

      <ToggleCard
        description="وقتی کسی توی چت بازی اسمت رو بنویسه یا @ بزنه، لانچر یه دینگ خوش‌صدا پخش می‌کنه."
        enabled={config.dingEnabled}
        icon={<Sparkles className="size-4 text-primary" />}
        onToggle={(v) => apply({ dingEnabled: v })}
        title="صدا تگ (Mention Ding)"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-muted-foreground text-xs">
            حداقل فاصله بین دینگ‌ها (ثانیه):
          </span>
          <input
            className="h-8 w-16 rounded-lg border border-border/50 bg-secondary/40 px-2 text-center font-bold text-sm outline-none focus:border-primary/50"
            defaultValue={config.dingCooldownSecs}
            key={config.dingCooldownSecs}
            max={60}
            min={1}
            onChange={(e) =>
              apply({
                dingCooldownSecs: Math.max(1, Number(e.target.value) || 2.5),
              })
            }
            step={0.5}
            type="number"
          />
          <button
            className="rounded-lg bg-primary px-3 py-1.5 font-bold text-primary-foreground text-xs transition-colors hover:bg-primary/90"
            onClick={() =>
              sakuraTestDing()
                .then(() => playDing())
                .then(() => toast.success("دینگ! همین صدا توی بازی میاد"))
                .catch(() => toast.error("تست نشد"))
            }
            type="button"
          >
            تست دینگ
          </button>
        </div>
      </ToggleCard>

      <ToggleCard
        description="اگه کیک شی یا اینترنت قطع شه، لانچر بازی رو می‌بنده، منتظر می‌مونه سرور بیاد بالا و دوباره می‌برتت داخل."
        enabled={config.reconnectEnabled}
        icon={<Sparkles className="size-4 text-emerald-400" />}
        onToggle={(v) => apply({ reconnectEnabled: v })}
        title="وصل‌شدن دوباره خودکار (Auto Reconnect)"
      >
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5 font-medium text-muted-foreground text-xs">
            تاخیر:
            <input
              className="h-8 w-14 rounded-lg border border-border/50 bg-secondary/40 px-2 text-center font-bold text-sm outline-none focus:border-primary/50"
              defaultValue={config.reconnectDelaySecs}
              key={config.reconnectDelaySecs}
              max={120}
              min={5}
              onChange={(e) =>
                apply({
                  reconnectDelaySecs: Math.max(
                    5,
                    Number(e.target.value) || 10,
                  ),
                })
              }
              type="number"
            />
          </label>
          <label className="flex items-center gap-1.5 font-medium text-muted-foreground text-xs">
            حداکثر تلاش:
            <input
              className="h-8 w-12 rounded-lg border border-border/50 bg-secondary/40 px-2 text-center font-bold text-sm outline-none focus:border-primary/50"
              defaultValue={config.reconnectMaxTries}
              key={config.reconnectMaxTries}
              max={20}
              min={1}
              onChange={(e) =>
                apply({
                  reconnectMaxTries: Math.max(1, Number(e.target.value) || 5),
                })
              }
              type="number"
            />
          </label>
        </div>
      </ToggleCard>

      <ChunkLoadCard />

      <CuratedModsCard />
    </div>
  );
}

function Header() {
  return (
    <div className="rounded-2xl border border-primary/25 bg-primary/5 p-4">
      <div className="font-black text-base text-primary">
        قابلیت‌های Sakura — بازسازی اختصاصی برای پارس لانچر
      </div>
      <div className="mt-1 font-medium text-muted-foreground text-xs">
        همه با کد آزاد خودمون ساخته شدن؛ هیچ کدی از ساکورا استفاده نشده.
        تنظیمات خودکار ذخیره می‌شن.
      </div>
    </div>
  );
}

function ToggleCard({
  children,
  description,
  enabled,
  icon,
  onToggle,
  title,
}: {
  children?: ReactNode;
  description: string;
  enabled: boolean;
  icon: ReactNode;
  onToggle: (v: boolean) => void;
  title: string;
}) {
  return (
    <div className="rounded-2xl border border-border/40 bg-secondary/20 p-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex size-9 items-center justify-center rounded-xl border border-border/40 bg-secondary/40">
            {icon}
          </div>
          <div>
            <div className="font-bold text-sm">{title}</div>
            <div className="mt-0.5 max-w-lg font-medium text-[11px] text-muted-foreground">
              {description}
            </div>
          </div>
        </div>
        <button
          className={cn(
            "relative h-7 w-12 shrink-0 rounded-full transition-colors",
            enabled ? "bg-primary" : "bg-secondary",
          )}
          onClick={() => onToggle(!enabled)}
          type="button"
        >
          <span
            className={cn(
              "absolute top-1 size-5 rounded-full bg-white shadow transition-all",
              enabled ? "left-6" : "left-1",
            )}
          />
        </button>
      </div>
      {enabled && children ? (
        <div className="mt-3 border-border/30 border-t pt-3">{children}</div>
      ) : null}
    </div>
  );
}

function ChunkLoadCard() {
  const [x1, setX1] = useState(-5);
  const [z1, setZ1] = useState(-5);
  const [x2, setX2] = useState(4);
  const [z2, setZ2] = useState(4);
  const [pending, setPending] = useState(false);

  const build = () => {
    setPending(true);
    sakuraBuildChunkDatapack({ x1, x2, z1, z2 })
      .then((path) => {
        toast.success("datapack ساخته شد", {
          description: `بندازش تو پوشه world/datapacks سرور و /reload بزن:\n${path}`,
          duration: 9000,
        });
      })
      .catch((err) => toast.error(`ساخت datapack نشد: ${String(err)}`))
      .finally(() => setPending(false));
  };

  const field = (
    label: string,
    value: number,
    setter: (v: number) => void,
  ) => (
    <label className="flex items-center gap-1.5 font-medium text-muted-foreground text-xs">
      {label}
      <input
        className="h-8 w-16 rounded-lg border border-border/50 bg-secondary/40 px-2 text-center font-bold text-sm outline-none focus:border-primary/50"
        onChange={(e) => setter(Number(e.target.value) || 0)}
        type="number"
        value={value}
      />
    </label>
  );

  return (
    <div className="rounded-2xl border border-border/40 bg-secondary/20 p-4">
      <div className="font-bold text-sm">چانک‌لود (Chunk Load)</div>
      <div className="mt-0.5 font-medium text-[11px] text-muted-foreground">
        datapack می‌سازه؛ توی سرور بندازش تو world/datapacks تا چانک‌های اون
        منطقه خاموش نشن (مزارع و ماشین‌هات همیشه روشن بمونن).
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2.5">
        {field("از X:", x1, setX1)}
        {field("از Z:", z1, setZ1)}
        {field("تا X:", x2, setX2)}
        {field("تا Z:", z2, setZ2)}
        <button
          className="rounded-lg bg-primary px-4 py-1.5 font-bold text-primary-foreground text-xs transition-colors hover:bg-primary/90 disabled:opacity-50"
          disabled={pending}
          onClick={build}
          type="button"
        >
          {pending ? "دارم می‌سازم..." : "ساخت datapack"}
        </button>
      </div>
    </div>
  );
}

function CuratedModsCard() {
  const version = useConfig((state) => state.version);
  const { data: instances } = useBackend({ name: "list_instances" });
  const [pending, setPending] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const { mutateAsync: getVersions } = useBackendMutation({
    name: "modrinth_get_project_versions",
  });
  const { mutateAsync: downloadItem } = useBackendMutation({
    name: "modrinth_download_item",
  });

  const instance: InstanceSummary | null =
    instances?.find((i) => i.id === version) ?? instances?.[0] ?? null;

  const install = async () => {
    if (!instance) {
      toast.error("اول یه نسخه نصب کن (از تب Downloads)");
      return;
    }
    if (!instance.loader.toLowerCase().includes("fabric")) {
      toast.error("این پک مال Fabric هست — اول یه نسخه Fabric نصب کن", {
        description: "از صفحه Downloads نسخه 1.21.4 با Fabric رو نصب کن.",
      });
      return;
    }
    setPending(true);
    let ok = 0;
    const failed: string[] = [];
    for (const [i, mod] of SAKURA_CURATED_MODS.entries()) {
      setProgress(`${i + 1}/${SAKURA_CURATED_MODS.length} — ${mod.name}`);
      try {
        const versions = await getVersions({
          gameVersion: instance.gameVersion,
          loader: "fabric",
          projectId: mod.slug,
        });
        const target =
          versions.find((v) => v.versionType === "release") ?? versions[0];
        if (!target) {
          failed.push(mod.name);
          continue;
        }
        await downloadItem({
          category: "mods",
          instanceId: instance.id,
          versionId: target.id,
        });
        ok += 1;
      } catch {
        failed.push(mod.name);
      }
    }
    setPending(false);
    setProgress(null);
    if (ok > 0) {
      toast.success(`${ok} مود نصب شد — دفعه بعد بازی با مودها بالا میاد`, {
        description: failed.length
          ? `این‌ها نشد: ${failed.join("، ")}`
          : "مودها تو پوشه mods نسخه‌ات هستن.",
        duration: 8000,
      });
    } else {
      toast.error("هیچ مودی نصب نشد — اتصال اینترنت یا نسخه رو چک کن");
    }
  };

  return (
    <div className="rounded-2xl border border-border/40 bg-secondary/20 p-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="font-bold text-sm">
            پک مودهای مدوریا ({SAKURA_CURATED_MODS.length} مود متن‌باز)
          </div>
          <div className="mt-0.5 max-w-lg font-medium text-[11px] text-muted-foreground">
            همه قابلیت‌های ساکورا توی بازی: زوم، فری‌لوک، مینی‌مپ، شنل،
            شیدرپک، دینگ و... — یه کلیک نصب می‌شن (Fabric + نسخه 1.21.4).
          </div>
        </div>
        <button
          className="shrink-0 rounded-lg bg-emerald-600 px-4 py-2 font-bold text-white text-xs shadow transition-colors hover:bg-emerald-500 disabled:opacity-50"
          disabled={pending}
          onClick={() => void install()}
          type="button"
        >
          {pending ? (progress ?? "در حال نصب...") : "نصب پک روی نسخه فعال"}
        </button>
      </div>
      {instance ? (
        <div className="mt-2 font-medium text-[11px] text-muted-foreground">
          نسخه فعال: {instance.displayName} ({instance.gameVersion} ·{" "}
          {instance.loader.toUpperCase()})
        </div>
      ) : null}
    </div>
  );
}
