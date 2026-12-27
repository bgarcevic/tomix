const { realpath, stat } = require("node:fs/promises");
const path = require("node:path");
const { parseArgs } = require("node:util");

function startupModel(args, cwd) {
  const { values, positionals } = parseArgs({
    args, strict: false, allowPositionals: true,
    options: { server: { type: "string" }, database: { type: "string" } },
  });
  if ("server" in values || "database" in values) {
    const server = values.server?.trim();
    const database = values.database?.trim();
    if (!server || !database || [server, database].some(value => /^-|[\x00-\x1f]/.test(value)) || positionals.length)
      throw new Error("To open a remote model, supply both --server and --database without a local model path.");
    return { server, database };
  }
  return positionals[0] ? path.resolve(cwd, positionals[0]) : undefined;
}

async function fileInfo(location) {
  try { return await stat(location); }
  catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  }
}

async function isDefinition(dir) {
  const [model, database] = await Promise.all(["model.tmdl", "database.tmdl"].map(name => fileInfo(path.join(dir, name))));
  return model?.isFile() && database?.isFile();
}

// Standalone BIM, TMSL, and PBIP files are opened by the backend. A TMDL file
// is part of a folder model, even when selected inside tables/ or cultures/.
async function definitionFor(location) {
  const info = await fileInfo(location);
  if (!info) return null;
  const extension = path.extname(location).toLowerCase();
  if (info.isFile() && extension === ".tmdl") {
    let dir = path.dirname(location);
    while (true) {
      if (await isDefinition(dir)) return realpath(dir);
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    throw new Error("This TMDL file is outside a model definition. Choose a folder containing both database.tmdl and model.tmdl, or a file inside it.");
  }
  if (!info.isDirectory() && extension !== ".pbism") return null;
  const dir = info.isDirectory() ? location : path.dirname(location);
  if (await isDefinition(dir)) return realpath(dir);
  const child = path.join(dir, "definition");
  return await isDefinition(child) ? realpath(child) : null;
}

async function localEntry(location, getCurrent) {
  const definition = await definitionFor(location);
  if (!definition) return location;
  // The session's workspace mirror belongs to the stored primary path. Keep its
  // spelling when the selected parent, definition folder, or fragment opens the same model.
  const current = await getCurrent();
  const candidate = current?.model || (current?.server && current.workspace);
  if (candidate && !candidate.includes("://")) {
    const absolute = path.resolve(process.env.INIT_CWD || process.cwd(), candidate);
    const stored = await fileInfo(absolute);
    if ((stored?.isDirectory() || (stored?.isFile() && path.extname(absolute).toLowerCase() === ".pbism")) &&
        await definitionFor(absolute) === definition) return absolute;
  }
  const info = await fileInfo(location);
  return info?.isFile() && path.extname(location).toLowerCase() === ".tmdl" ? definition : location;
}

module.exports = { localEntry, startupModel };
