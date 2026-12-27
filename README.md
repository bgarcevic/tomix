# tomix

A command-line interface for semantic models. Browse, edit, lint, diff, and
deploy tabular models the way you work with files: `ls`, `get`, `find`, `rm`,
`mv` — against a TMDL folder, a `.bim` file, an XMLA endpoint, or a Power BI
Desktop instance running on your machine.

Semantic models are code. They deserve tooling that works where code lives:
in a terminal, in scripts, in CI, in a diff.

![tx connecting to a PBIP model, searching expressions, and tracing a measure's dependencies](docs/assets/media/explore.gif)

Read the full [documentation](https://bgarcevic.github.io/tomix/) for
installation, quickstart guides, command references, and scripting examples.

```
$ tx connect ./samples/basic-tmdl
Model: basic-tmdl
  CL: 1601
  tables: 3  measures: 4  relationships: 2  roles: 0

Active: ./samples/basic-tmdl

$ tx ls --type table --paths-only
Customers
Products
Sales

$ tx find "SUM" --in expressions
╭───────────────────┬─────────┬────────────┬───────┬──────╮
│ Path              │ Type    │ Property   │ Match │ Line │
├───────────────────┼─────────┼────────────┼───────┼──────┤
│ Sales/Total Sales │ Measure │ Expression │ SUM   │ 1    │
╰───────────────────┴─────────┴────────────┴───────┴──────╯
1 match(es)

$ tx bpa run
BPA analysis · basic-tmdl

● ERROR  2 rules · 12 objects
  ×7  Do not summarize numeric columns
      NUMERIC_COLUMN_SUMMARIZE_BY · Formatting · fixable
  ×5  Provide format string for measures
      PROVIDE_FORMAT_STRING_FOR_MEASURES · Formatting

● WARNING  2 rules · 5 objects
  ×4  Hide foreign keys
      HIDE_FOREIGN_KEYS · Formatting · fixable
  ×1  Model should have a date table
      MODEL_SHOULD_HAVE_A_DATE_TABLE · Performance

────────────────────────────────────────────────────────────────────────────────
✗ 12 errors · 5 warnings in 4 of 27 rules · 23 passed · 133ms

Fix 11 findings:  tx bpa run --fix --save
Details:          tx bpa run --details
One rule:         tx bpa run --rule NUMERIC_COLUMN_SUMMARIZE_BY

$ tx deploy --server MyWorkspace --database basic-tmdl
OK Deployed basic-tmdl to MyWorkspace (4.1s)
```

Every command prints JSON with `--output-format json`, so the output of any
command can become the input of your next script. `ls`, `get`, `query`,
`refresh`, `save`, and `vertipaq` also print CSV, and `get` can emit
the model formats too (`tmdl`, `bim`, `tmsl`).
The [samples](samples/) folder also contains a full PBIP model if you want
something more realistic than `basic-tmdl` to explore.

Lint a model and let `bpa` fix what it can:

![tx bpa run listing findings, then tx bpa run --fix --save fixing two of three](docs/assets/media/bpa.gif)

Batch edits in a staging area, commit them together, and diff against the
released model:

![tx add and tx set staged, committed with tx stage commit, then compared with tx diff](docs/assets/media/edit.gif)

## Install

Standalone binary, no runtime required:

```sh
# Linux / macOS
curl -LsSf https://raw.githubusercontent.com/bgarcevic/tomix/main/install/install.sh | sh

# Windows
powershell -ExecutionPolicy ByPass -c "irm https://raw.githubusercontent.com/bgarcevic/tomix/main/install/install.ps1 | iex"
```

If you have the .NET SDK: `dotnet tool install -g Tomix.Cli`. Archives for six
platforms are on the [releases page](https://github.com/bgarcevic/tomix/releases);
checksums included.

Connecting to a locally running Power BI Desktop instance (`--local`) is
Windows-only. Everything that operates on TMDL/BIM files works everywhere.

### Desktop editor (preview)

Desktop release archives bundle the editor, Electron, and the .NET backend.
Choose the `tomix-desktop-` download for your OS and processor. macOS and Windows
use ZIP files, and Linux uses a `.tar.gz` archive. [Desktop installation](docs/getting-started/installation.md#desktop-editor)

Follow the [desktop walkthrough](docs/getting-started/desktop-editor.md) to
try a draft measure, build a query and review a model. Press **?** outside an
input to find shortcuts or **Ctrl+P** (**⌘P** on Mac) for **Quick access**.
The welcome screen remembers up to eight local paths on this device. Turn off
**Remember local models** to clear and disable that list.

The Electron app opens a Tomix live session in a model editor. Select an object
to edit its writable properties. Browse **Relationships** and **Shared expressions**
in their own explorer groups. Use **New object** to add a table, column, relationship
or shared expression. The properties pane offers deletion for supported object types.
Measures have a DAX editor and shared expressions have a Power Query M editor.
Select **Properties** under **Model** in the explorer, or choose **Model → Properties**
from the toolbar. The page shows the database identity and compatibility mode.
Choose a compatibility level, default storage mode or default data view from
the dropdowns. Local files list known levels for their model type. A live
connection shows the current level and the upgrades advertised by its server.
You can also edit settings such as culture and parallelism.
The culture and collation of a populated live database appear as read-only.
Double-click an object to keep it open, then single-click others to preview them.
Switch tabs with **Ctrl+Tab**. Use **Revert** on an edited property to restore
just that field. Closing a tab preserves private drafts. Use **Review & save**
to compare values, resolve conflicts and apply several drafts in one undo step.
**Model → Check model** checks the shared session for DAX and best practice
findings. Apply your drafts to include them.
Use **Ctrl+Space** for completions, **Format** to format the current draft, and
the inline syntax diagnostics to find errors as you type. In DAX and M, typing
`(` inserts `()` with the cursor inside. Typing `)` steps over the closing
parenthesis, and Backspace removes an empty pair. Select text and type an opening
bracket or quote to wrap it. Use **⌘+/** on macOS or **Ctrl+/** on Windows and
Linux to toggle line comments. Review and undo edits before saving.

Open **Queries** and use **+** for a new DAX query tab. Each tab keeps its text,
cursor, undo history, and results when you switch tabs or return to **Model editor**.
The toolbar lets you run or cancel a query, copy its text, format DAX, and export
a `.dax` file with **Save as…**. Use **Build query** to choose columns,
measures and filters. Separate statements with a semicolon for multiple result
grids. **Run options** sets the row limit or runs one statement with optional
server timings. Sort, filter, select or export the returned rows. For a breakdown
of saved model size, choose **Model → Storage metrics**.

| Action | macOS | Windows / Linux |
|---|---|---|
| Open another model | ⌘+O | Ctrl+O |
| Close the current model | ⌘+W | Ctrl+W |
| Create a query tab | ⌘+T | Ctrl+T |
| Open a DAX file | ⇧⌘O | Ctrl+Shift+O |
| Run selection or script | ⌘+Enter | Ctrl+Enter |
| Run current statement | ⌥⌘Enter | Ctrl+Alt+Enter |
| Run whole script | ⇧⌘Enter | Ctrl+Shift+Enter |
| Undo | ⌘+Z | Ctrl+Z |
| Redo | ⌘+Y | Ctrl+Y |
| Save the model and sync its configured mirror | ⌘+S or Ctrl+S | Ctrl+S |

Undo and Redo edit text while typing. In the model view, move focus outside
a text field to undo or redo a model change.

An agent using `tx mcp` can join the same model with `session_open` and call
`query_run` against its saved remote model or workspace mirror. Open **Queries**
to see who ran each query, its text and its results. **History** searches up to
100 recent queries in memory. The window keeps ten recent grids plus each open
tab's latest script results. **Pin** keeps one grid for comparison across tabs.
Use **Compare** to match rows by position or by a unique column. Incoming
results preserve the query you are editing.

In **Quick access**, press **Ctrl+K** (**⌘K** on Mac) for actions on the highlighted
object. In the explorer, right-click a table, open its **⋯** menu, or focus the table
and press **Shift+F10**. **New measure** starts a measure in that table.
With a primary server or workspace mirror connected, **Preview data** shows up
to 100 saved rows while keeping your place in the editor. **Refresh table**
shows the table, server, and database for confirmation before processing it.

Choose **Model → Refresh model…** to refresh all tables in the saved
model. The confirmation shows the primary server and database for a remote
connection, or the mirror server and database in workspace mode. Processing
respects the model’s incremental refresh policies and preserves unsaved edits.
Table and model refreshes open the **Refresh log** below the editor. It shows
elapsed time, parallel table activity and rows read as the server reports them.
Choose **Cancel refresh** on a running entry to stop that request on its server.
The log shows **Canceling** until the server responds and keeps the activity already reported.
After processing, inspect rows, source query and read times, post-load processing
time, throughput, partition breakdowns and model phases. A dash indicates a
metric the server did not report. Use **Refresh log** in the status bar to hide
or reopen the panel while you work. Its history keeps the last 20 requests in
the current window until you reload or close it.

To deploy a saved local model once, choose **Model → Deploy…**. Browse workspaces
and semantic models, or enter a server and database name. In **Parameter overrides**,
select the Power Query parameters that need different values for this deployment
and enter their destination values. For example, deploy `Environment` as `sandbox` while
keeping `production` in the local model. Preview the changes, check the selected
values and destination, then choose **Deploy**. This follows the defaults of
`tx deploy`. A new database receives the full model. On an existing database,
Tomix preserves destination settings such as data source connections and role
memberships. Future saves use your existing connection settings.

In **Workspace mode**, choose the destination server and database, then select
**Enable and deploy**. Tomix creates or replaces the mirror with the local model
definition saved on disk. The dialog shows progress and elapsed time. You can
cancel the connection check before deployment starts.

To give a mirror its own Power Query parameter values, enter the destination and
expand **Mirror parameter overrides**. Check a parameter, enter its mirror value,
and choose **Enable and deploy**. For example, a primary can keep
`Environment = "production"` while the mirror uses `"sandbox"`.
Future deployments and **Save and sync** reuse those values for that primary
and destination. To restore a primary value in the mirror, reopen **Workspace mode**,
uncheck its override, and choose **Update and deploy**.
From the CLI, use `tx deploy --parameter Environment=sandbox` to set the same
override, or `tx save --clear-parameter Environment` to restore the primary value
on the mirror. Both commands accept multiple parameter changes.
Tomix stores these values in your local Tomix configuration directory, outside the
TMDL or BIM project. The overrides are shared by Tomix sessions using that configuration.
If you opened a live model with **Use a local workspace copy**, select a separate
remote database as the mirror to give it its own values.

With a mirror configured, **Model → Deploy…** opens the full mirror deployment.
Select **Choose another destination…** to deploy once elsewhere.
Enabling or deploying to the mirror replaces its
connections, role definitions and memberships, partitions, and refresh policies.
An existing mirror keeps its model culture and collation. A new mirror uses
the primary’s locale settings.
Processed partitions may need to be rebuilt with **Refresh model…** afterward.
Pending edits in the editor stay in your session.

The desktop app follows your system appearance until you choose a mode.
Use the sun or moon in either window to switch the entire app between light and dark.
Tomix remembers the choice the next time it opens.

To run from this checkout, install Node.js 22.12 or later and the .NET 10 SDK.
From the repository root, run:

```sh
npm ci --prefix apps/web
npm ci --prefix apps/desktop
npm start --prefix apps/desktop
```

Tomix opens a chooser. **Local model** opens a single picker for model files and
folders. **Live connection** shows the Microsoft account Tomix uses to browse
workspaces and connect to cloud models. Choose **Switch account** to open
Microsoft’s account picker. The desktop app and CLI share the selected account. On Windows,
it also lists reports open in Power BI Desktop under **Local Power BI Desktop session**.
The model opens in the chooser’s window. In an editor, use **File → Open model…**
to work on a second model alongside the first. **File → Close model** returns
the current window to the chooser.

Both **Live connection** and **Workspace mode** let you **Browse workspaces** and pick a semantic model,
or type a server and choose **Browse models**. In workspace mode you can also
type a new mirror database name. **Save and sync** writes the
local definition and deploys it to the displayed mirror. DAX queries evaluate
the saved remote version. You can also pass a path at startup:

```sh
npm start --prefix apps/desktop -- "samples/AdventureWorks Sales.SemanticModel/definition"
npm start --prefix apps/desktop -- --server "My Workspace" --database "Sales"
```

To build a standalone application for your current OS and architecture, run
`npm run package --prefix apps/desktop`. To create a downloadable archive, run
`npm run dist --prefix apps/desktop`. Both commands write to `apps/desktop/out/`.
On macOS you can also build another target, for example
`npm run dist --prefix apps/desktop -- --rid win-x64`.

### Updating

```sh
tx update --check   # preview: latest version + release notes, breaking changes flagged
tx update           # update in place (standalone binary or dotnet global tool)
```

`tx update` detects how tx was installed: a standalone binary is replaced
in place after checksum verification against the release's `checksums.txt`;
a dotnet global tool runs `dotnet tool update -g Tomix.Cli`. `--check` exits 0
whether or not an update exists (a failed check — no network, no releases —
exits 1); scripts should read `.data.updateAvailable` from
`tx update --check --output-format json`.

tx also checks for new releases in the background at most once per 24 hours
and prints a short notice on stderr when one is available. It never delays a
command and is suppressed in CI and for JSON/CSV output. Opt out entirely with
`tx config set updateCheck false` or `TOMIX_NO_UPDATE_CHECK=1`.

## Commands

Discover: `summary` (where a model lives and what it contains), `ls`, `get`,
`find`, `deps`, `query` (run DAX/DMV queries against a live model)
Modify: `add`, `set`, `mv`, `rm`, `replace`, `format` (DAX and M, via the
formatter APIs), `interactive` (alias `shell`: run commands against a model
held in memory, with undo, redo and transactions, then `save`), `serve` (the
same session for editors and agents, over JSON-RPC on stdin and stdout), `ui`
(share the session with a browser page and agents on localhost), `mcp` (the
session as MCP tools for AI agents such as Claude Code, Codex and Cursor).
Refresh policies use `get`/`set`/`rm` with `<table>/RefreshPolicy`;
`refresh --policy-only` applies a saved policy without loading data.
Connect: `connect` (interactive workspace/model pickers with `--remote`,
reconnect to a previous target with `--recent`), `deploy`, `refresh`,
`save`, `auth`
Validate: `bpa` (Best Practice Analyzer with auto-fix), `validate`, `test`
(DAX regression tests against a live model), `vertipaq` (storage statistics,
`.vpax` export/import), `diff`, `doctor`
Manage: `config`, `profile`, `init`, `completion`, `skills` (install the
agent skill for Claude Code and Codex), `stage` (mutations are
staged, then committed or discarded), `update` (self-update with
release-notes preview)

Working from a coding agent? `tx skills install` teaches Claude Code, Codex,
and other Agent Skills harnesses how to use `tx`; see
[Using tomix from your agent](https://bgarcevic.github.io/tomix/guides/agents/).

`tx <command> --help` shows options and examples. `tx doctor` checks your
environment when something seems off.

Secrets never travel on the command line or in environment variables.
`tx auth login` takes a service-principal secret from a masked prompt, a file
(`--password-file`), or stdin — in CI:
`printf '%s' "$SECRET" | tx auth login -u $APP_ID --tenant $TENANT --password -`.
Saved credentials renew silently on Windows, macOS, and Linux.

## Scripting

Object paths are the pipeline currency. `ls --paths-only` emits one path per
line; most commands accept paths as input:

```sh
# Format every object whose expression mentions CALCULATE
tx find "CALCULATE" --in expressions --paths-only | xargs -I{} tx format --path "{}"

# Count columns per table
tx ls --type column --output-format json |
  jq '.data | group_by(.path | split("/")[0]) | map({(.[0].path | split("/")[0]): length}) | add'
```

Piped or redirected, text output is plain: tables keep one row per line instead of
wrapping, and borders and symbols are ASCII, so output greps cleanly and reads
correctly in Windows PowerShell 5.1. Use `--output-format json` when a script
parses the result.

`query` runs DAX or DMV against a live model, with DAX Studio-style performance
options: `--trace` (formula- vs storage-engine timings), `--cold` (clear the
cache first), and `--runs N` (benchmark, reporting Avg/Min/Max/StdDev). Timings
print to stderr, so
the rowset on stdout stays pipeable; with `--output-format json` they are folded
into the result document instead.

```sh
# Server timings for a measure (needs workspace/server admin)
tx query 'EVALUATE ROW("Sales", [Total Sales])' --trace

# Benchmark a heavy query cold, five runs
tx query --file heavy.dax --cold --runs 5
```

The trace-based options (`--trace`, `--cold`) require admin rights on
the endpoint; when unavailable they warn and the query still returns its rows.

Exit codes are documented in [docs/error-codes.md](docs/error-codes.md).
Errors go to stderr (as JSON if you pass `--error-format json`), data goes
to stdout.

## Status

This is a proof of concept under active development. The command surface is
settling but not settled; JSON field names and exit codes may still change
before 1.0.

If you try it and something breaks or reads wrong, an issue with the output
of `tx doctor` attached is genuinely useful at this stage.

## Contributing

Build and test with `dotnet build && dotnet test`, then run the CLI from
source with `./tx doctor` (`.\tx.ps1 doctor` on Windows) — no install step,
always reflects your working tree. The architecture is documented
in `CONTEXT.md` files throughout the tree — start with
[`src/Tomix.Cli/CONTEXT.md`](src/Tomix.Cli/CONTEXT.md). Color and output
conventions live in [`docs/cli-color-strategy.md`](docs/cli-color-strategy.md).
See [CONTRIBUTING.md](CONTRIBUTING.md) for the rest.

## License

[MIT](LICENSE). Third-party components and the provenance of the bundled BPA rules are documented in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
