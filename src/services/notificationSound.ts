/**
 * Plays a gentle two-tone chime using Web Audio API when enabled by `website_sound_enabled`.
 * Rejects/autoplay-blocks and missing AudioContext environments fail silently without breaking notifications.
 */
export type SoundPlayOutcome = "played" | "blocked" | "unavailable";

export async function playNotificationSound(): Promise<SoundPlayOutcome> {
  if (typeof window === "undefined") {
    return "unavailable";
  }

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

  if (!AudioCtx) {
    return "unavailable";
  }

  let ctx: AudioContext | null = null;
  try {
    ctx = new AudioCtx();
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
    if (ctx.state !== "running") {
      await ctx.close().catch(() => undefined);
      return "blocked";
    }

    const now = ctx.currentTime;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.08, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
    gain.connect(ctx.destination);

    const osc1 = ctx.createOscillator();
    osc1.type = "sine";
    osc1.frequency.setValueAtTime(659.25, now); // E5
    osc1.connect(gain);
    osc1.start(now);
    osc1.stop(now + 0.14);

    const osc2 = ctx.createOscillator();
    osc2.type = "sine";
    osc2.frequency.setValueAtTime(880, now + 0.12); // A5
    osc2.connect(gain);
    osc2.start(now + 0.12);
    osc2.stop(now + 0.34);

    window.setTimeout(() => {
      void ctx?.close().catch(() => undefined);
    }, 450);

    return "played";
  } catch {
    if (ctx) {
      await ctx.close().catch(() => undefined);
    }
    return "blocked";
  }
}
