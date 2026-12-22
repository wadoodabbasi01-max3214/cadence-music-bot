import type { Player, Track } from "lavalink-client";

export interface EnqueueResult {
  started: boolean;
  added: Track[];
}

export function shuffleCopy<T>(items: readonly T[]): T[] {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    const current = copy[index] as T;
    copy[index] = copy[swapIndex] as T;
    copy[swapIndex] = current;
  }
  return copy;
}

export async function enqueueTracks(
  player: Player,
  tracks: readonly Track[],
  options: { next?: boolean; shuffle?: boolean } = {},
): Promise<EnqueueResult> {
  if (tracks.length === 0) return { started: false, added: [] };
  const list = options.shuffle ? shuffleCopy(tracks) : [...tracks];
  const idle = !player.queue.current && !player.playing && !player.paused;

  if (options.next && !idle) {
    await player.queue.add(list, 0);
  } else {
    await player.queue.add(list);
  }

  let started = false;
  if (idle) {
    try {
      await player.play();
    } catch {
      // A freshly reconnected Lavalink node or a transient voice handshake can reject the first play call.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await player.play();
    }
    started = true;
  }
  return { started, added: list };
}
