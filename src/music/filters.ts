import type { Player } from "lavalink-client";

// Gentle "warm" curve used as the default sound: a soft low-end lift and a
// slight treble roll-off, so YouTube/Opus playback stops sounding harsh.
export const WARM_EQ_BANDS: { band: number; gain: number }[] = [
  { band: 0, gain: 0.18 },
  { band: 1, gain: 0.26 },
  { band: 2, gain: 0.3 },
  { band: 3, gain: 0.24 },
  { band: 4, gain: 0.15 },
  { band: 5, gain: 0.07 },
  { band: 6, gain: 0.02 },
  { band: 7, gain: -0.02 },
  { band: 8, gain: -0.04 },
  { band: 9, gain: -0.06 },
  { band: 10, gain: -0.08 },
  { band: 11, gain: -0.1 },
  { band: 12, gain: -0.12 },
  { band: 13, gain: -0.14 },
  { band: 14, gain: -0.16 },
];

export const FILTER_PRESETS = [
  "off",
  "flat",
  "bassboost",
  "bassboost_extreme",
  "pop",
  "rock",
  "electronic",
  "gaming",
  "fullsound",
  "nightcore",
  "daycore",
  "vaporwave",
  "8d",
  "karaoke",
  "tremolo",
  "vibrato",
  "soft",
  "chipmunk",
  "deep",
  "lofi",
] as const;

export type FilterPreset = (typeof FILTER_PRESETS)[number];

export const FILTER_LABELS: Record<FilterPreset, string> = {
  off: "Warm (default)",
  flat: "Flat (no EQ)",
  bassboost: "Bass Boost",
  bassboost_extreme: "Bass Boost Extreme",
  pop: "Pop EQ",
  rock: "Rock EQ",
  electronic: "Electronic EQ",
  gaming: "Gaming EQ",
  fullsound: "Full Sound EQ",
  nightcore: "Nightcore",
  daycore: "Daycore",
  vaporwave: "Vaporwave",
  "8d": "8D Audio (rotating)",
  karaoke: "Karaoke (vocal remove)",
  tremolo: "Tremolo",
  vibrato: "Vibrato",
  soft: "Soft",
  chipmunk: "Chipmunk",
  deep: "Deep Voice",
  lofi: "Lo-Fi",
};

export const FILTER_CHOICES = FILTER_PRESETS.map((preset) => ({
  name: FILTER_LABELS[preset],
  value: preset,
}));

export async function applyFilterPreset(player: Player, preset: FilterPreset): Promise<string> {
  const filters = player.filterManager;
  await filters.resetFilters();

  switch (preset) {
    case "off":
      await filters.setEQ(WARM_EQ_BANDS);
      break;
    case "flat":
      break;
    case "bassboost":
      await filters.setEQPreset("BassboostHigh");
      break;
    case "bassboost_extreme":
      await filters.setEQPreset("BassboostEarrape");
      break;
    case "pop":
      await filters.setEQPreset("Pop");
      break;
    case "rock":
      await filters.setEQPreset("Rock");
      break;
    case "electronic":
      await filters.setEQPreset("Electronic");
      break;
    case "gaming":
      await filters.setEQPreset("Gaming");
      break;
    case "fullsound":
      await filters.setEQPreset("FullSound");
      break;
    case "nightcore":
      await filters.toggleNightcore();
      break;
    case "daycore":
      await filters.toggleVaporwave(0.9, 0.9, 0.9);
      break;
    case "vaporwave":
      await filters.toggleVaporwave();
      break;
    case "8d":
      await filters.toggleRotation();
      break;
    case "karaoke":
      await filters.toggleKaraoke();
      break;
    case "tremolo":
      await filters.toggleTremolo();
      break;
    case "vibrato":
      await filters.toggleVibrato();
      break;
    case "soft":
      await filters.toggleLowPass(25);
      await filters.setSpeed(0.95);
      await filters.setPitch(0.95);
      await filters.setRate(0.95);
      break;
    case "chipmunk":
      await filters.setSpeed(1.25);
      await filters.setPitch(1.35);
      await filters.setRate(1);
      break;
    case "deep":
      await filters.setSpeed(0.85);
      await filters.setPitch(0.8);
      await filters.setRate(1);
      break;
    case "lofi":
      await filters.toggleLowPass(20);
      await filters.setSpeed(0.9);
      await filters.setPitch(0.95);
      await filters.setRate(0.9);
      break;
    default:
      throw new Error(`Unknown filter preset: ${String(preset)}`);
  }

  player.setData("filter", preset);
  return FILTER_LABELS[preset];
}

export function getActiveFilter(player: Player): FilterPreset {
  const stored = player.getData("filter") as string | undefined;
  return (FILTER_PRESETS as readonly string[]).includes(stored ?? "") ? (stored as FilterPreset) : "off";
}
