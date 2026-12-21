import { commands } from "./index.js";
import type { Command } from "./types.js";

export { commands };
export type { Command };

export function getCommand(name: string): Command | undefined {
  return commands.find((command) => command.data.name === name);
}
