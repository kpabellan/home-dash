import fs from "fs";
import path from "path";

export function slugify(value) {
  return String(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

function unreadable(file, e) {
  console.error(`${path.basename(file)} can't be read: ${e.message}`);
  return [];
}

// Null if there's no such file. One that can't be read counts as empty, because
// otherwise the example services would end up on every device's dashboard.
function readJson(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    // Docker makes a folder when the file it should mount doesn't exist.
    return ["ENOENT", "EISDIR"].includes(e.code) ? null : unreadable(file, e);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    return unreadable(file, e);
  }
}

// Reads src/data/services.json (or services.example.json if there isn't one) and
// normalizes every entry so the client can rely on `id` and `group`.
export function loadServices() {
  const dataDir = path.join(process.cwd(), "src/data");
  const raw =
    readJson(path.join(dataDir, "services.json")) ?? readJson(path.join(dataDir, "services.example.json")) ?? [];

  const seen = new Set();
  return raw.map((service) => {
    let id = slugify(service.id ?? service.name);
    while (seen.has(id)) id += "-x";
    seen.add(id);

    return {
      id,
      name: service.name,
      url: service.url,
      icon: service.icon ?? null,
      description: service.description ?? "",
      private: Boolean(service.private),
      group: service.group ?? (service.private ? "private" : "public"),
    };
  });
}
