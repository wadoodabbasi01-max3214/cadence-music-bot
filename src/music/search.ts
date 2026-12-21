import type { LavalinkManager, SearchQuery, SearchResult } from "lavalink-client";
import { UserError } from "../utils/errors.js";

export async function searchTracks(manager: LavalinkManager, query: SearchQuery, requester: unknown): Promise<SearchResult> {
  const node = manager.nodeManager.leastUsedNodes("players")[0];
  if (!node) {
    throw new UserError("Lavalink isn't connected right now. Give it a few seconds and try again.");
  }
  const result = await node.search(query, requester);
  return result as SearchResult;
}
