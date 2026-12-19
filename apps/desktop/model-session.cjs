const { execFile, spawn } = require("node:child_process");
const { existsSync } = require("node:fs");
const path = require("node:path");
const { promisify } = require("node:util");
const run = promisify(execFile);

function diagnosticMessage(text, code) {
  try {
    const { error, code: diagnostic } = JSON.parse(text);
    if (diagnostic === "TOMIX_SESSION_NO_MODEL") return "No active connection in this workspace. Choose a local model or enter a workspace and semantic model.";
    if (diagnostic === "TOMIX_AUTH_REQUIRED") return "Sign in with Microsoft, then try the connection again.";
    if (diagnostic === "TOMIX_DATABASE_NOT_FOUND") return "The semantic model was not found. List the models on this server and choose one you can access.";
    if (diagnostic === "TOMIX_METADATA_ACCESS_DENIED") return "Your account cannot read this model. Check the account and its model permissions.";
    if (diagnostic === "TOMIX_NO_PROVIDER") return "Tomix cannot open this model. Choose a TMDL folder, a BIM file, or a supported XMLA endpoint.";
    if (typeof error === "string" && error) return error;
  } catch { /* Older hosts may return plain text. */ }
  return text.trim() || `The .NET backend exited before opening the model (code ${code}).`;
}

function backendPaths(resources) {
  const root = path.resolve(__dirname, "../..");
  const webRoot = resources ? path.join(resources, "web") : path.join(root, "apps/web/dist");
  const executable = process.platform === "win32" ? "Tomix.Cli.exe" : "Tomix.Cli";
  const backend = resources
    ? path.join(resources, "backend", executable)
    : path.join(root, "src/Tomix.Cli/bin/Debug/net10.0", executable);

  if (!existsSync(backend))
    throw new Error(resources ? "The packaged .NET backend is missing." : "Build the .NET backend with dotnet build from the repository root.");
  return { backend, webRoot };
}

async function cliData(args, resources, signal) {
  const { backend } = backendPaths(resources);
  let output;
  try {
    output = await run(backend, ["--output-format", "json", "--error-format", "json", ...args], {
      cwd: process.env.INIT_CWD || process.cwd(), windowsHide: true,
      signal, maxBuffer: 8 * 1024 * 1024,
    });
  } catch (error) {
    if (signal?.aborted) throw new Error("Connection request canceled.");
    throw new Error(diagnosticMessage(error.stderr || "", error.code));
  }
  return JSON.parse(output.stdout).data;
}

// A launcher may join an existing session. tx retains unsaved edits after its window closes.
function launchSession(model, resources) {
  const { backend, webRoot } = backendPaths(resources);
  if (!existsSync(path.join(webRoot, "index.html")))
    throw new Error(resources ? "The packaged web editor is missing." : "Build the editor with npm --prefix apps/web run build from the repository root.");

  const args = ["ui", "--output-format", "json", "--error-format", "json"];
  if (typeof model === "string") args.push("--model", model);
  else if (model?.database) args.push("--server", model.server, "--database", model.database);
  // Desktop can publish its endpoint before its catalog name is available. An explicit
  // --model opens the instance's sole database without inheriting the saved CLI catalog.
  else if (model) args.push("--model", model.server);
  const child = spawn(backend, args, {
    cwd: process.env.INIT_CWD || process.cwd(),
    env: { ...process.env, TOMIX_DESKTOP_WEB_ROOT: webRoot },
    detached: true,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let pending = true;
  const ready = new Promise((resolve, reject) => {
    let output = "";
    let diagnostics = "";
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      if (pending) diagnostics = (diagnostics + chunk).slice(-4096);
    });
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      if (!pending) return;
      output += chunk;
      // The --output-format json envelope is indented and may span several reads.
      if (!output.trimEnd().endsWith("}")) return;
      let envelope;
      try { envelope = JSON.parse(output); } catch { return; }
      if (!envelope.data?.url) return;
      pending = false;
      try {
        const url = new URL(envelope.data.url);
        const token = url.searchParams.get("token");
        if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port ||
            url.username || url.password || !token)
          throw new Error("The .NET backend returned an invalid session address.");
        url.pathname = "/desktop/" + encodeURIComponent(token) + "/";
        resolve({ url, model: envelope.data.model, joined: envelope.data.joined });
      } catch {
        reject(new Error("The .NET backend returned an invalid session address."));
      }
    });
    child.once("error", reject);
    child.once("close", (code) => {
      if (pending) reject(new Error(diagnosticMessage(diagnostics, code)));
    });
  });
  return { child, ready };
}

module.exports = { cliData, launchSession };
