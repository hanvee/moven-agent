import { readFile, writeFile } from "node:fs/promises";

const ENV_PATH = ".env";

/**
 * Update keys in the local .env file. Values are never logged.
 */
export async function upsertEnvVars(updates: Record<string, string>): Promise<void> {
  let text = "";
  try {
    text = await readFile(ENV_PATH, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      throw error;
    }
  }

  const lines = text === "" ? [] : text.split("\n");
  const seen = new Set<string>();
  const next: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) {
      next.push(line);
      continue;
    }

    const key = trimmed.split("=", 1)[0];
    if (key in updates) {
      next.push(`${key}=${updates[key]}`);
      seen.add(key);
    } else {
      next.push(line);
    }
  }

  for (const [key, value] of Object.entries(updates)) {
    if (!seen.has(key)) {
      next.push(`${key}=${value}`);
    }
  }

  let result = next.join("\n");
  if (!result.endsWith("\n")) {
    result += "\n";
  }
  await writeFile(ENV_PATH, result, { mode: 0o600 });
}
