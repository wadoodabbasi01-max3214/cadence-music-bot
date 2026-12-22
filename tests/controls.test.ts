import { describe, expect, it } from "vitest";
import { buildSeekOptions } from "../src/bot/ui/components.js";
import { buildAutoplayQueries, getRecentTrackUris, rememberTrack } from "../src/music/autoplay.js";
import { formatDuration } from "../src/utils/duration.js";
import { normalizeText } from "../src/utils/format.js";
import type { Track } from "lavalink-client";

function fakeTrack(overrides: Partial<Track["info"]> = {}): Track {
  return {
    info: {
      title: "Hum Is Liye Zalim",
      author: "Nusrat Fateh Ali Khan",
      uri: "https://www.youtube.com/watch?v=test1",
      identifier: "test1",
      sourceName: "youtube",
      duration: 240_000,
      isStream: false,
      ...overrides,
    },
  } as Track;
}

describe("buildSeekOptions", () => {
  it("returns no options for streams, unknown or very short durations", () => {
    expect(buildSeekOptions(Number.NaN)).toEqual([]);
    expect(buildSeekOptions(0)).toEqual([]);
    expect(buildSeekOptions(5000)).toEqual([]);
  });

  it("builds evenly spaced targets for a 3 minute track", () => {
    const duration = 180_000;
    const options = buildSeekOptions(duration);
    const step = 15_000;
    const expectedTargets: number[] = [];
    for (let t = step; t < duration; t += step) expectedTargets.push(t);

    expect(options).toHaveLength(expectedTargets.length + 1);
    expect(options[0]).toMatchObject({ label: "0:00 • Restart", value: "0" });

    expectedTargets.forEach((target, index) => {
      const option = options[index + 1]!;
      const label = formatDuration(target);
      const percent = Math.round((target / duration) * 100);
      expect(option).toEqual({
        label: `▶ ${label}`,
        description: `Jump to ${label} (${percent}% through)`,
        value: String(target),
      });
    });
  });

  it("caps the dropdown at Discord's 25 option limit on long tracks", () => {
    const options = buildSeekOptions(31 * 60 * 1000);
    expect(options).toHaveLength(25);
    expect(new Set(options.map((option) => option.value)).size).toBe(25);
    for (const duration of [3 * 60 * 60 * 1000, 8 * 60 * 60 * 1000]) {
      expect(buildSeekOptions(duration).length).toBeLessThanOrEqual(25);
    }
  });

  it("keeps every target strictly before the end of the track", () => {
    for (const duration of [6_000, 60_000, 180_000, 420_000, 1_200_000, 2_400_000]) {
      for (const option of buildSeekOptions(duration)) {
        expect(Number(option.value)).toBeLessThan(duration);
      }
    }
  });
});

describe("autoplay queries", () => {
  it("searches by title and author first and never reuses the same query", () => {
    const track = fakeTrack();
    const queries = buildAutoplayQueries(track);
    const title = normalizeText(track.info.title);
    const author = normalizeText(track.info.author);
    expect(queries[0]).toBe(`ytsearch:${title} ${author}`.trim());
    expect(queries).toContain(`ytsearch:${author} radio`);
    expect(queries).toContain(`ytsearch:${title} similar songs`);
    expect(new Set(queries).size).toBe(queries.length);
    for (const query of queries) expect(query.startsWith("ytsearch:")).toBe(true);
  });

  it("does not rely on the unviewable YouTube mix playlist URL", () => {
    const queries = buildAutoplayQueries(fakeTrack());
    expect(queries.some((query) => query.includes("list=RD"))).toBe(false);
    expect(queries.some((query) => query.includes("playlist"))).toBe(false);
  });
});

describe("rememberTrack", () => {
  it("keeps the newest track first without duplicates", () => {
    const data = new Map<string, unknown>();
    const player = {
      getData: (key: string) => data.get(key),
      setData: (key: string, value: unknown) => data.set(key, value),
    };
    const first = fakeTrack({ uri: "https://example.com/a" });
    const second = fakeTrack({ uri: "https://example.com/b" });

    rememberTrack(player, first);
    rememberTrack(player, second);
    rememberTrack(player, first);

    expect(getRecentTrackUris(player)).toEqual(["https://example.com/a", "https://example.com/b"]);
  });
});
