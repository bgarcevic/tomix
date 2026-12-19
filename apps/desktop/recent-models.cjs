const { randomUUID } = require("node:crypto");
const { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } = require("node:fs");
const { homedir } = require("node:os");
const path = require("node:path");

const limit = 8;
const isLocal = value => typeof value === "string" && path.isAbsolute(value) && !/[\x00-\x1f]/.test(value);

function describe({ id, location }) {
  const parent = path.basename(location).toLowerCase() === "definition" ? path.dirname(location) : location;
  const name = path.basename(parent).replace(/\.(SemanticModel|bim|pbip|tmsl)$/i, "") || parent;
  const home = homedir() + path.sep;
  const display = location.startsWith(home) ? "~" + path.sep + location.slice(home.length) : location;
  return { id, name, display };
}

// This is per desktop profile. It is intentionally separate from tx's active
// connection, authentication cache and open-session registry.
function recentModels(directory) {
  const file = path.join(directory, "recent-models.json");
  let enabled = true;
  let items = [];
  try {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    enabled = saved.enabled !== false;
    if (enabled && Array.isArray(saved.items))
      items = saved.items.filter(item => typeof item?.id === "string" && isLocal(item.location)).slice(0, limit);
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("Could not read the recent model list.");
  }
  function save(nextItems, nextEnabled = enabled) {
    mkdirSync(directory, { recursive: true });
    const temp = file + "." + randomUUID() + ".tmp";
    writeFileSync(temp, JSON.stringify({ enabled: nextEnabled, items: nextItems }), { flag: "wx", mode: 0o600 });
    try { renameSync(temp, file); }
    catch (error) {
      try { unlinkSync(temp); } catch { /* Preserve the original storage error. */ }
      throw error;
    }
    items = nextItems;
    enabled = nextEnabled;
  }
  return {
    list() { return { enabled, items: items.map(describe) }; },
    find(id) { return items.find(item => item.id === id)?.location; },
    remember(location) {
      if (!enabled || !isLocal(location)) return;
      const item = items.find(entry => entry.location === location) ?? { id: randomUUID(), location };
      save([item, ...items.filter(entry => entry !== item)].slice(0, limit));
    },
    remove(id) { save(items.filter(entry => entry.id !== id)); },
    clear() { save([]); },
    setEnabled(value) { save(value ? items : [], value); },
  };
}

module.exports = { recentModels };
