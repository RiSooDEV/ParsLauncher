import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/**
 * Pars Client feature layer (original code):
 * mention ding, auto reconnect, chunk load + curated open-source mod bundle.
 */

/** Mirrors Rust `SakuraConfig` (services/sakura.rs, serde camelCase). */
export interface SakuraConfig {
  dingCooldownSecs: number;
  dingEnabled: boolean;
  reconnectDelaySecs: number;
  reconnectEnabled: boolean;
  reconnectMaxTries: number;
}

/** Mirrors Rust `SakuraSessionInfo` (services/sakura.rs). */
export interface SakuraSessionInfo {
  attempt: number;
  lastLine: string | null;
  port: number | null;
  server: string | null;
  state: string;
  username: string;
  versionId: string;
}

export const SAKURA_DEFAULT_SERVER = "Play.MethoriaCraft.ir";
export const SAKURA_DEFAULT_PORT = 25565;

export const SAKURA_DEFAULT_CONFIG: SakuraConfig = {
  dingCooldownSecs: 2.5,
  dingEnabled: true,
  reconnectDelaySecs: 10,
  reconnectEnabled: true,
  reconnectMaxTries: 5,
};

/** Curated open-source Fabric mods (Modrinth) shipped with Pars Client.
 *  All slugs verified against the Modrinth API. */
export const SAKURA_CURATED_MODS: {
  slug: string;
  name: string;
  desc: string;
}[] = [
  { slug: "fabric-api", name: "Fabric API", desc: "پایه لازم برای اکثر مودها" },
  { slug: "sodium", name: "Sodium", desc: "بهینه‌سازی جدی FPS" },
  { slug: "c2me-fabric", name: "C2ME", desc: "لود موازی چانک‌ها — چانک‌لود سریع‌تر" },
  { slug: "krypton", name: "Krypton", desc: "بهینه‌سازی شبکه و پینگ" },
  { slug: "ferrite-core", name: "FerriteCore", desc: "کاهش مصرف رم" },
  { slug: "entityculling", name: "Entity Culling", desc: "رندر نکردن موجودی‌های پشت دیوار" },
  { slug: "modmenu", name: "Mod Menu", desc: "منوی مدیریت مودها داخل بازی" },
  { slug: "just-zoom", name: "Just Zoom", desc: "زوم نرم با یه کلید" },
  { slug: "freecam", name: "Freecam", desc: "دوربین آزاد بدون حرکت کاراکتر" },
  { slug: "gamma-utils", name: "Gamma Utils", desc: "روشنایی کامل (Fullbright)" },
  { slug: "xaeros-minimap", name: "Xaero's Minimap", desc: "مینی‌مپ + وِی‌پوینت" },
  { slug: "xaeros-world-map", name: "Xaero's World Map", desc: "نقشه کامل دنیا" },
  { slug: "appleskin", name: "AppleSkin", desc: "سیری و بل‌دهی غذا" },
  { slug: "shulkerboxtooltip", name: "Shulker Box Tooltip", desc: "پیش‌نمایش داخل شالکر" },
  { slug: "tooltipfix", name: "ToolTip Fix", desc: "توولتیپ‌های بلند قابل اسکرول" },
  { slug: "chat-heads", name: "Chat Heads", desc: "عکس بازیکن کنار پیام چت" },
  { slug: "not-enough-animations", name: "Not Enough Animations", desc: "انیمیشن‌های زنده دست و بدن" },
  { slug: "iris", name: "Iris Shaders", desc: "شیدرپک" },
  { slug: "lambdynamiclights", name: "LambDynamicLights", desc: "مشعل دستت نور می‌ده" },
  { slug: "chunkanimator", name: "Chunk Animator", desc: "انیمیشن بالا اومدن چانک‌ها" },
  { slug: "itemphysic-lite", name: "ItemPhysic Lite", desc: "فیزیک واقعی آیتم‌های افتاده" },
  { slug: "coroutil", name: "CoroUtil", desc: "کتابخانه‌ی لازم برای AmbientSounds" },
  { slug: "ambientsounds", name: "AmbientSounds", desc: "صدای محیط غنی‌تر" },
  { slug: "sodium-extra", name: "Sodium Extra", desc: "تنظیمات رندر بیشتر" },
  { slug: "capes", name: "Capes", desc: "شنل شخصی (سازگار OptiFine/LabyMod)" },
  { slug: "wavey-capes", name: "Wavey Capes", desc: "شنل متحرک و طبیعی" },
  { slug: "3dskinlayers", name: "3D Skin Layers", desc: "پوست سه‌بعدی روی بدن" },
  { slug: "emotecraft", name: "Emotecraft", desc: "رقص و اموجی توی بازی" },
  { slug: "ping-wheel", name: "Ping Wheel", desc: "علامت‌گذاری نقطه برای تیم" },
  { slug: "craftpresence", name: "CraftPresence", desc: "نمایش بازی توی پروفایل دیسکورد" },
  { slug: "no-chat-reports", name: "No Chat Reports", desc: "حریم خصوصی چت" },
  { slug: "autoreconnect", name: "AutoReconnect", desc: "بعد از کیک خودش وصل می‌شه" },
  { slug: "light-overlay", name: "Light Overlay", desc: "نمایش جای قابل اسپاون ماب" },
  { slug: "litematica", name: "Litematica", desc: "بلوپرینت ساختمون" },
  { slug: "replaymod", name: "Replay Mod", desc: "ضبط و پخش دوباره بازی" },
];

/**
 * Hard dependencies between curated mods (Modrinth slugs). A mod is
 * skipped when its dependency failed to install, so the game never ends
 * up with half-installed pairs that crash at launch.
 */
export const SAKURA_MOD_DEPENDENCIES: Record<string, string[]> = {
  iris: ["sodium"],
  "sodium-extra": ["sodium"],
  ambientsounds: ["coroutil"],
};

export function sakuraGetConfig(): Promise<SakuraConfig> {
  return invoke<SakuraConfig>("sakura_get_config");
}

export function sakuraSetConfig(config: SakuraConfig): Promise<void> {
  return invoke<void>("sakura_set_config", { config });
}

export function sakuraTestDing(): Promise<void> {
  return invoke<void>("sakura_test_ding");
}

export function sakuraStartSession(args: {
  pid?: number | null;
  port?: number | null;
  server?: string | null;
  username: string;
  versionId: string;
}): Promise<void> {
  return invoke<void>("sakura_start_session", args);
}

export function sakuraStopSession(): Promise<void> {
  return invoke<void>("sakura_stop_session");
}

export function sakuraBuildChunkDatapack(args: {
  x1: number;
  x2: number;
  z1: number;
  z2: number;
}): Promise<string> {
  return invoke<string>("sakura_build_chunk_datapack", args);
}

export function listenSakuraDing(cb: () => void) {
  return listen("sakura-ding", () => cb());
}

export function listenSakuraStatus(cb: (status: SakuraSessionInfo) => void) {
  return listen<SakuraSessionInfo>("sakura-status", (event) => cb(event.payload));
}

/* ── Ding sound: two clean sine notes (E6 → A6), generated in-place ─── */

let audioCtx: AudioContext | null = null;

export function playDing(): void {
  try {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!Ctor) {
      return;
    }
    if (!audioCtx) {
      audioCtx = new Ctor();
    }
    const ctx = audioCtx;
    if (ctx.state === "suspended") {
      void ctx.resume();
    }
    const t0 = ctx.currentTime;
    const notes: [number, number, number][] = [
      [1318.5, 0.0, 0.12],
      [1760.0, 0.09, 0.26],
    ];
    for (const [freq, at, dur] of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const start = t0 + at;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.4, start + 0.014);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start);
      osc.stop(start + dur + 0.03);
    }
  } catch {
    // audio unavailable — ignore
  }
}
