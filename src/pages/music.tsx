import {
  Music2,
  Pause,
  Play,
  Search,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  loadMusicCatalog,
  type MusicAlbum,
  type MusicTrack,
} from "@/lib/music-catalog";
import { cn } from "@/lib/utils";

/**
 * MusicPage - Persian classics music player (Pars Client feature).
 * Streams Hayedeh / Ebi / Shapour / Googosh / Dariush classics (190 tracks)
 * from our own server (methoriacraft.ir — reachable by Iranian ISPs), with
 * automatic fallbacks to the public archive and the VPS relay.
 */

type FlatTrack = {
  albumArtist: string;
  album: string;
  track: MusicTrack;
  /** index inside the full flattened catalog */
  g: number;
};

function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }
  return `${m}:${String(r).padStart(2, "0")}`;
}

function fmtSize(bytes: number): string {
  const mb = bytes / 1_000_000;
  if (mb >= 100) return `${Math.round(mb)}MB`;
  return `${mb.toFixed(1)}MB`;
}

function normalize(s: string): string {
  // Arabic yeh/keh variants -> Persian, drop ZWNJ for matching
  return s
    .replace(/ي/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/\u200c/g, " ")
    .toLowerCase();
}

export default function MusicPage() {
  const { t } = useTranslation();

  const [catalog, setCatalog] = useState<MusicAlbum[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [query, setQuery] = useState("");
  const [artist, setArtist] = useState<string | null>(null);
  const [current, setCurrent] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const [dur, setDur] = useState(0);
  const [volume, setVolume] = useState(() => {
    const raw = Number(localStorage.getItem("pars-music-volume"));
    return Number.isFinite(raw) && raw > 0 ? Math.min(raw, 1) : 0.9;
  });
  const [muted, setMuted] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    let alive = true;
    loadMusicCatalog()
      .then(async (c) => {
        // Re-point the embedded archive.org URLs to our own mirror so
        // playback works without any VPN in Iran. The index map is a tiny
        // JSON ({ archiveUrl: localFileName }) served next to the audio.
        try {
          const res = await fetch(
            "https://methoriacraft.ir/dl/music/index-map.json",
          );
          if (res.ok) {
            const map = (await res.json()) as Record<string, string>;
            for (const album of c) {
              for (const track of album.tracks) {
                const file = map[track.url];
                if (file) {
                  track.url = `https://methoriacraft.ir/dl/music/${file}`;
                }
              }
            }
          }
        } catch {
          // map unavailable — archive URLs stay, the error fallback chain
          // below still tries our mirror per track.
        }
        if (alive) setCatalog(c);
      })
      .catch(() => {
        if (alive) setLoadError(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  // persist + apply volume
  useEffect(() => {
    const a = audioRef.current;
    if (a) a.volume = muted ? 0 : volume;
    localStorage.setItem("pars-music-volume", String(volume));
  }, [volume, muted]);

  const flatAll = useMemo<FlatTrack[]>(() => {
    if (!catalog) return [];
    const out: FlatTrack[] = [];
    catalog.forEach((album) => {
      album.tracks.forEach((track) => {
        out.push({
          albumArtist: album.artist,
          album: album.album,
          track,
          g: out.length,
        });
      });
    });
    return out;
  }, [catalog]);

  const artists = useMemo(() => {
    const counts = new Map<string, number>();
    flatAll.forEach((f) => {
      counts.set(f.track.artist, (counts.get(f.track.artist) ?? 0) + 1);
    });
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [flatAll]);

  const filtered = useMemo<FlatTrack[]>(() => {
    const q = normalize(query.trim());
    return flatAll.filter((f) => {
      if (artist && f.track.artist !== artist && f.albumArtist !== artist) {
        return false;
      }
      if (!q) return true;
      return (
        normalize(f.track.title).includes(q) ||
        normalize(f.track.artist).includes(q) ||
        normalize(f.album).includes(q)
      );
    });
  }, [flatAll, artist, query]);

  const currentFlat: FlatTrack | null =
    current >= 0 && current < flatAll.length ? flatAll[current] : null;

  const select = (globalIndex: number) => {
    const a = audioRef.current;
    const item = flatAll[globalIndex];
    if (!a || !item) return;
    setCurrent(globalIndex);
    if (a.getAttribute("data-src") !== item.track.url) {
      a.setAttribute("data-src", item.track.url);
      a.removeAttribute("data-fb");
      a.src = item.track.url;
      a.load();
    }
    const p = a.play();
    if (p) p.catch(() => setPlaying(false));
  };

  /**
   * Fallback chain when a track fails to load (network filtering, temporary
   * outage, ...): our server -> public archive -> the VPS relay.
   */
  const handleAudioError = () => {
    const a = audioRef.current;
    if (!a) {
      setPlaying(false);
      return;
    }
    const original = a.getAttribute("data-src") ?? "";
    if (!original) {
      setPlaying(false);
      return;
    }
    const fb = Number(a.getAttribute("data-fb") ?? "0");
    if (fb >= 2) {
      setPlaying(false);
      return;
    }
    a.setAttribute("data-fb", String(fb + 1));
    let candidates: string[] = [];
    const m = original.match(/^https?:\/\/archive\.org\/download\/(.+)$/);
    const m2 = original.match(/^https?:\/\/methoriacraft\.ir\/dl\/music\/(.+)$/);
    if (m) {
      // catalog still on archive.org (old build) — try our server, then relay
      candidates = [
        `https://methoriacraft.ir/dl/music/${m[1]}`,
        `http://81.12.50.178:8842/${m[1]}`,
      ];
    } else if (m2) {
      // our server failed — try public archive, then relay
      candidates = [
        `https://archive.org/download/${m2[1]}`,
        `http://81.12.50.178:8842/${m2[1]}`,
      ];
    }
    const next = candidates[fb];
    if (!next) {
      setPlaying(false);
      return;
    }
    a.src = next;
    a.load();
    const p = a.play();
    if (p) p.catch(() => setPlaying(false));
  };

  const playCurrent = () => {
    const a = audioRef.current;
    if (!a) return;
    if (current < 0) {
      if (filtered.length > 0) select(filtered[0].g);
      return;
    }
    const p = a.play();
    if (p) p.catch(() => setPlaying(false));
  };

  const toggle = () => {
    const a = audioRef.current;
    if (!a) return;
    if (playing) {
      a.pause();
    } else {
      playCurrent();
    }
  };

  const step = (dir: 1 | -1) => {
    if (filtered.length === 0) return;
    if (shuffle && filtered.length > 1) {
      let idx = Math.floor(Math.random() * filtered.length);
      if (currentFlat && filtered[idx].g === currentFlat.g) {
        idx = (idx + 1) % filtered.length;
      }
      select(filtered[idx].g);
      return;
    }
    // find current position inside filtered list
    let cur = -1;
    if (currentFlat) {
      cur = filtered.findIndex((f) => f.g === currentFlat.g);
    }
    const nextIdx =
      cur < 0 ? 0 : (cur + dir + filtered.length) % filtered.length;
    select(filtered[nextIdx].g);
  };

  const totalMb = useMemo(() => {
    const b = flatAll.reduce((acc, f) => acc + (f.track.size || 0), 0);
    return Math.round(b / 1_000_000);
  }, [flatAll]);

  return (
    <div className="flex h-full flex-col gap-3">
      {/* hidden audio element */}
      <audio
        preload="metadata"
        ref={audioRef}
        onEnded={() => step(1)}
        onError={handleAudioError}
        onLoadedMetadata={(e) => setDur(e.currentTarget.duration || 0)}
        onPause={() => setPlaying(false)}
        onPlay={() => setPlaying(true)}
        onTimeUpdate={(e) => setPos(e.currentTarget.currentTime)}
      />

      {/* header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex size-10 items-center justify-center rounded-2xl border border-primary/30 bg-primary/10">
            <Music2 className="size-5 text-primary" />
          </div>
          <div>
            <div className="font-black text-lg leading-tight">
              {t("music_title", "موزیک کلاسیک فارسی")}
            </div>
            <div className="font-medium text-[11px] text-muted-foreground">
              {catalog
                ? t(
                    "music_subtitle",
                    `${flatAll.length} آهنگ — هایده، ابی، شاپور، گوگوش، داریوش و... — پخش آنلاین`,
                  )
                : t("music_loading", "داریم کاتالوگ رو میاریم...")}
            </div>
          </div>
        </div>
        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute end-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <input
            className="h-9 w-full rounded-xl border border-border/50 bg-secondary/40 px-3 pe-9 font-semibold text-sm outline-none transition-colors placeholder:text-muted-foreground/60 focus:border-primary/50"
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("music_search", "جستجوی آهنگ یا خواننده...")}
            type="text"
            value={query}
          />
        </div>
      </div>

      {/* artist chips */}
      <div className="flex shrink-0 flex-wrap gap-1.5">
        <button
          className={cn(
            "rounded-full border px-3 py-1 font-semibold text-xs transition-colors",
            artist === null
              ? "border-primary bg-primary text-primary-foreground"
              : "border-border/50 bg-secondary/40 text-muted-foreground hover:text-foreground",
          )}
          onClick={() => setArtist(null)}
          type="button"
        >
          {t("music_all", "همه")} ({flatAll.length})
        </button>
        {artists.map(([name, count]) => (
          <button
            className={cn(
              "rounded-full border px-3 py-1 font-semibold text-xs transition-colors",
              artist === name
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border/50 bg-secondary/40 text-muted-foreground hover:text-foreground",
            )}
            key={name}
            onClick={() => setArtist(artist === name ? null : name)}
            type="button"
          >
            {name} ({count})
          </button>
        ))}
      </div>

      {/* track list */}
      <div className="min-h-0 flex-1 overflow-y-auto rounded-2xl border border-border/40 bg-secondary/20">
        {loadError ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
            <div className="font-semibold text-sm text-muted-foreground">
              {t("music_error", "کاتالوگ لود نشد. دوباره امتحان کن.")}
            </div>
            <button
              className="rounded-xl bg-primary px-4 py-1.5 font-bold text-primary-foreground text-xs"
              onClick={() => {
                setLoadError(false);
                setCatalog(null);
                loadMusicCatalog()
                  .then(setCatalog)
                  .catch(() => setLoadError(true));
              }}
              type="button"
            >
              {t("music_retry", "تلاش دوباره")}
            </button>
          </div>
        ) : !catalog ? (
          <div className="flex h-full items-center justify-center p-8">
            <div className="animate-pulse font-semibold text-sm text-muted-foreground">
              {t("music_loading_list", "در حال بارگذاری آهنگ‌ها...")}
            </div>
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex h-full items-center justify-center p-8 text-center font-semibold text-muted-foreground text-sm">
            {t("music_no_results", "چیزی پیدا نشد")}
          </div>
        ) : (
          <ul className="divide-y divide-border/30">
            {filtered.map((f) => {
              const isCur = currentFlat?.g === f.g;
              return (
                <li key={f.g}>
                  <button
                    className={cn(
                      "flex w-full items-center gap-3 px-4 py-2.5 text-start transition-colors hover:bg-white/[0.04]",
                      isCur && "bg-primary/10",
                    )}
                    onClick={() => select(f.g)}
                    type="button"
                  >
                    <span
                      className={cn(
                        "flex size-8 shrink-0 items-center justify-center rounded-xl border",
                        isCur
                          ? "border-primary/60 bg-primary/20 text-primary"
                          : "border-border/40 bg-secondary/40 text-muted-foreground",
                      )}
                    >
                      {isCur && playing ? (
                        <Pause className="size-3.5" />
                      ) : (
                        <Play className="size-3.5" />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span
                        className={cn(
                          "block truncate font-bold text-sm",
                          isCur && "text-primary",
                        )}
                      >
                        {f.track.title}
                      </span>
                      <span className="block truncate font-medium text-[11px] text-muted-foreground">
                        {f.track.artist}
                        {f.album && f.album !== f.track.title
                          ? ` — ${f.album}`
                          : ""}
                      </span>
                    </span>
                    <span className="shrink-0 font-medium text-[11px] text-muted-foreground tabular-nums">
                      {fmtTime(Number(f.track.len))}
                    </span>
                    <span className="hidden shrink-0 font-medium text-[11px] text-muted-foreground/70 sm:block">
                      {fmtSize(f.track.size)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* player bar */}
      <div className="flex shrink-0 items-center gap-3 rounded-2xl border border-border/40 bg-sidebar/90 p-3 backdrop-blur-md">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <div
            className={cn(
              "flex size-11 shrink-0 items-center justify-center rounded-xl border",
              currentFlat
                ? "border-primary/50 bg-primary/15 text-primary"
                : "border-border/40 bg-secondary/40 text-muted-foreground",
            )}
          >
            <Music2 className="size-5" />
          </div>
          <div className="min-w-0">
            <div className="truncate font-bold text-sm">
              {currentFlat
                ? currentFlat.track.title
                : t("music_no_track", "یه آهنگ انتخاب کن")}
            </div>
            <div className="truncate font-medium text-[11px] text-muted-foreground">
              {currentFlat ? currentFlat.track.artist : "Pars Client Music"}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            className="flex size-8 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-white/[0.08] hover:text-foreground"
            onClick={() => step(-1)}
            title={t("music_prev", "قبلی")}
            type="button"
          >
            <SkipBack className="size-4" />
          </button>
          <button
            className="flex size-10 items-center justify-center rounded-xl bg-primary font-bold text-primary-foreground shadow-sm transition-colors hover:bg-primary/90 disabled:opacity-40"
            disabled={!catalog}
            onClick={toggle}
            title={playing ? t("music_pause", "توقف") : t("music_play", "پخش")}
            type="button"
          >
            {playing ? (
              <Pause className="size-4.5" />
            ) : (
              <Play className="size-4.5" />
            )}
          </button>
          <button
            className="flex size-8 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-white/[0.08] hover:text-foreground"
            onClick={() => step(1)}
            title={t("music_next", "بعدی")}
            type="button"
          >
            <SkipForward className="size-4" />
          </button>
          <button
            className={cn(
              "flex size-8 items-center justify-center rounded-xl transition-colors hover:bg-white/[0.08]",
              shuffle
                ? "text-primary"
                : "text-muted-foreground hover:text-foreground",
            )}
            onClick={() => setShuffle((v) => !v)}
            title={t("music_shuffle", "پخش تصادفی")}
            type="button"
          >
            <Shuffle className="size-4" />
          </button>
        </div>

        <div className="hidden min-w-0 flex-1 items-center gap-2 md:flex">
          <span className="shrink-0 font-medium text-[10px] text-muted-foreground tabular-nums">
            {fmtTime(pos)}
          </span>
          <input
            className="h-1.5 min-w-0 flex-1 cursor-pointer appearance-none rounded-full bg-secondary/60 accent-primary"
            max={100}
            min={0}
            onChange={(e) => {
              const a = audioRef.current;
              if (a && dur > 0) {
                a.currentTime = (Number(e.target.value) / 100) * dur;
              }
            }}
            step={0.5}
            type="range"
            value={dur > 0 ? (pos / dur) * 100 : 0}
          />
          <span className="shrink-0 font-medium text-[10px] text-muted-foreground tabular-nums">
            {fmtTime(dur)}
          </span>
        </div>

        <div className="hidden shrink-0 items-center gap-1.5 lg:flex">
          <button
            className="flex size-8 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-white/[0.08] hover:text-foreground"
            onClick={() => setMuted((m) => !m)}
            title={muted ? t("music_unmute", "صدا") : t("music_mute", "بی‌صدا")}
            type="button"
          >
            {muted ? (
              <VolumeX className="size-4" />
            ) : (
              <Volume2 className="size-4" />
            )}
          </button>
          <input
            className="h-1.5 w-20 cursor-pointer appearance-none rounded-full bg-secondary/60 accent-primary"
            max={1}
            min={0}
            onChange={(e) => {
              setVolume(Number(e.target.value));
              setMuted(false);
            }}
            step={0.05}
            type="range"
            value={muted ? 0 : volume}
          />
        </div>
      </div>

      <div className="shrink-0 text-center font-medium text-[10px] text-muted-foreground/60">
        {t(
          "music_note",
          `پخش آنلاین از سرور خودمون — ${flatAll.length} آهنگ (${totalMb}MB) — فایلی داخل لانچر ذخیره نمی‌شه`,
        )}
      </div>
    </div>
  );
}
