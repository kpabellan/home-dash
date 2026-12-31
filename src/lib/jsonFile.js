import fs from "fs";
import path from "path";
import { randomUUID } from "crypto";

// Returns null if the file doesn't exist yet. A file that can't be parsed is
// set aside under another name, so saving again never destroys it.
export async function readJsonFile(file) {
  let text;
  try {
    text = await fs.promises.readFile(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    await fs.promises.rename(file, `${file}.unreadable-${Date.now()}`);
    throw e;
  }
}

// Writes to a temporary file and renames it into place, so a crash or power
// cut leaves either the old version or the new one, never half of each.
export async function writeJsonFile(file, value) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    const handle = await fs.promises.open(tmp, "wx", 0o600);
    try {
      await handle.writeFile(JSON.stringify(value, null, 2));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.promises.rename(tmp, file);
  } catch (e) {
    await fs.promises.rm(tmp, { force: true });
    throw e;
  }
}
