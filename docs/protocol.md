# Session protocol (v0)

The tomix session protocol lets other programs work on a model that tomix holds
open: editors, the tomix UI, and AI agents through `tx mcp`. Every client
attached to a session sees the same model, the same undo history and the same
change events as `tx interactive`.

This page is the v0 specification. `tx serve` implements it on stdin and
stdout ([`tx serve`](commands/modify.md#serve-serve-a-session-to-other-programs)).
A localhost WebSocket carries the same messages to several clients of one
session; [`tx ui`](commands/modify.md#ui-share-a-session-with-the-browser-and-agents) opens it. The design behind it is
[ADR 0001](design/adr-0001-live-model-session.md).

`initialize` lists the methods and notifications supported by the running host.

## Transport

Messages are [JSON-RPC 2.0](https://www.jsonrpc.org/specification) on either
transport.

### stdio

- JSON-RPC over the server's stdin and stdout. stderr carries logs only and is
  never part of the protocol.
- Each message is framed like the
  [Language Server Protocol](https://microsoft.github.io/language-server-protocol/specifications/base/0.9/specification/):
  a `Content-Length` header giving the body's length in bytes, a blank line,
  then the UTF-8 JSON body.

  ```text
  Content-Length: 59\r\n
  \r\n
  {"jsonrpc":"2.0","id":1,"method":"session.status"}
  ```

- Batch requests (a JSON array of messages) are not supported in v0 and are
  answered with error `-32600`.
- The client may send several requests without waiting for answers. The server
  answers each one; answers can arrive in a different order from the requests.

### WebSocket

A session shared by several clients (the browser UI, agents, other tools)
listens on `ws://127.0.0.1:<port>/ws`.

- One JSON-RPC message per WebSocket text message, with no `Content-Length`
  header. Binary messages are answered with error `-32600`.
- Each connection is one client, with its own `initialize`, `clientId`,
  requests and transaction. Every client receives every session event.
- The server listens on `127.0.0.1` only. Every request must:
  - carry the session token, as `Authorization: Bearer <token>` or, from a
    browser, which cannot set headers on a WebSocket, as `?token=<token>`;
  - name the server in `Host` (`127.0.0.1:<port>` or `localhost:<port>`);
  - send no `Origin`, or the server's own (`http://127.0.0.1:<port>`).

  A request without the token is answered with HTTP 401 and
  `TOMIX_UI_UNAUTHORIZED`; one naming another host or origin with 403 and
  `TOMIX_UI_FORBIDDEN`.

The optional desktop editor uses `/desktop/<token>/` for its page and bundled assets. A token-bearing asset path authenticates only that editor directory. The regular page redirects there when the editor bundle is installed.

### Status endpoint

`GET http://127.0.0.1:<port>/status` answers a small JSON object for tools
that poll, such as a status bar. It needs the token like every other request.
It reads counters the session already keeps and never waits for the model, so
polling it every second is fine. Fields may be added; none are renamed or
removed within a protocol version.

```json
{
  "protocolVersion": "0",
  "model": "C:/models/Sales",
  "state": "dirty",
  "dirty": true,
  "version": 42,
  "undoSteps": 7,
  "redoSteps": 0,
  "canReload": true,
  "sourceUnavailable": false,
  "transaction": { "id": "t18", "client": "mcp-1", "label": "rename measures" },
  "clients": ["tomix-ui-1", "mcp-1"],
  "lastChange": { "version": 42, "client": "mcp-1", "at": "2026-10-05T14:03:11Z" }
}
```

- `state` is a session state (`clean`, `dirty`, …), or `closed` when no model is
  open.
- `canReload` is `false` for a model on a server or in Power BI Desktop, which
  the session cannot read again; `stale` then ends only with a forced save.
- `sourceUnavailable` is `true` when the session's last check could not reach
  its server, for example because Power BI Desktop has closed. Saving there
  fails; `session.save` with `outputFile` still writes the model to files.
- `transaction` is the open explicit transaction, or `null`.
- `clients` lists the connected clients that have sent `initialize`.
- `lastChange` is the last `model.changed` batch since the model was opened, or
  `null`.

### Discovery

`tx ui` writes one file per open model to `~/.tomix/live/` (only the current
user can read it):

```json
{
  "model": "C:/models/Sales",
  "pid": 18244,
  "port": 51873,
  "url": "http://127.0.0.1:51873/",
  "token": "q3V…",
  "startedAt": "2026-10-05T14:00:02Z"
}
```

A server entry with a named database also carries a `database` field. The endpoint and catalog together identify the session.

The file is removed when the process ends. A file whose `pid` is no longer
running is stale: ignore it (tx deletes such files when it finds them). No
file, or a refused connection, means no session is open.

`tx serve <model>` reads this file: when `tx ui` holds the model, it joins that
session over the WebSocket instead of opening a second one.

### The page

`GET http://127.0.0.1:<port>/?token=<token>` serves the session's browser page,
the URL `tx ui` prints. Its script and style run under a per-response
`Content-Security-Policy` nonce, it sends no referrer, and it connects to `/ws`
like any other client (`clientInfo.name` `tomix-ui`).

## Lifecycle

1. The client sends `initialize`. Until it has an answer, any other request
   fails with `-32002` (not initialized).
2. The client works with the session: requests, and notifications from the
   server.
3. The client sends `shutdown`, waits for its answer, then sends the `exit`
   notification. The server exits with code 0 after a `shutdown`, and 1 if
   `exit` arrives without one.

A client that disconnects without `shutdown` detaches. It never closes the
session (only the host does), and an explicit transaction it left open is
rolled back; the other clients receive `transaction.closed` with outcome
`rolledBack`.

## Conventions

### Method names

Methods are named `area.verb`: `session.open`, `object.set`, `model.changed`.
Names starting with `$/` belong to the protocol itself (`$/cancelRequest`,
`$/progress`). A server ignores a `$/` notification it does not know, and
answers an unknown `$/` request with `-32601`.

### Requests and results

- Parameters use the same camelCase names as the matching CLI command's JSON.
  `object.set` takes the `path` and the property assignments `tx set` takes,
  for example. The model is always the session's, so no request names one,
  and the `--save`, `--stage` and `--revert` choices of the CLI do not exist:
  every edit applies to the session, and `session.save` persists it.
- A result is the same envelope the CLI writes with `--output-format json`,
  plus the session version it reflects:

  ```json
  { "data": { "...": "..." }, "diagnostics": [], "version": 42 }
  ```

  `data` has exactly the shape of the command's `data`, so a client can share
  code between the CLI and the protocol. `diagnostics` holds warnings.
  `version` is the session version after the request; a read reports the
  version it read.

### Addressing objects

Every object in a session has an ID, an opaque string such as `o1k3` that stays
the same through renames and moves and is never reused within the session.
Requests that take an object accept either `path` or `id`, never both:

```json
{ "path": "Sales/Total Sales" }
```

```json
{ "id": "o1k3" }
```

IDs do not survive the session: store paths (or lineage tags), not IDs.

### Transactions

Each metadata edit runs as one transaction and creates one undo step.
`transaction.begin` groups the client's following
requests into one step until `transaction.commit` or `transaction.rollback`.
While a client's transaction is open, other clients' edits wait for it, and
their reads see the last committed version.

### Errors

A failed request is answered with a JSON-RPC error. Errors from tomix carry the
same code, message and hint as the CLI's
[error output](error-codes.md):

```json
{
  "jsonrpc": "2.0",
  "id": 30,
  "error": {
    "code": -32000,
    "message": "Object not found: Sales/Profit",
    "data": {
      "code": "TOMIX_OBJECT_NOT_FOUND",
      "hint": "Run 'tx get' to list the tables, or 'tx get \"Sa*\"' to filter.",
      "exitCode": 2
    }
  }
}
```

| `code` | Meaning |
|--------|---------|
| `-32700` | The body is not valid JSON. |
| `-32600` | The message is not a valid JSON-RPC request (including batches). |
| `-32601` | Unknown method. |
| `-32602` | The parameters do not match the method. `data.code` names the problem when tomix can, for example `TOMIX_INVALID_TYPE`. |
| `-32603` | Internal error (`data.code` is `TOMIX_UNEXPECTED`). |
| `-32002` | A request arrived before `initialize`. |
| `-32800` | The request was cancelled with `$/cancelRequest`. |
| `-32000` | Any other tomix error: `data.code` is its `TOMIX_*` code, `data.hint` the remediation and `data.exitCode` the exit code the CLI would use. |

Clients should branch on `data.code`, not on `message`.

### Cancellation and progress

- `$/cancelRequest` (notification, `{ "id": <request id> }`) cancels a
  request. One not yet started is dropped; an edit in progress rolls back;
  a query stops. Hosts advertising `refreshCancellation` can also stop table or
  model processing on the primary server or workspace mirror. The cancelled
  request is answered with error `-32800`.
- Include a string or integer `progressToken` in `workspace.configure`, `workspace.deploy`,
  `deploy.preview`, `deploy.apply`, `data.refresh`, or `model.refresh` to receive `$/progress` notifications for that request.
  The host sends them only to the requesting client. Other methods may accept
  the token without reporting progress.

### Versioning

- The protocol version is `"0"`. `initialize` returns it, and the client sends
  the version it speaks.
- Additive changes stay in v0: new methods, new notifications, new optional
  parameters, new result or event fields, new `TOMIX_*` codes. Clients must
  ignore fields and notifications they do not know, and should check
  `capabilities.methods` before calling a method added later.
- Anything else (removing or renaming a method, field or value, changing a
  type or a default) is a new protocol version.

## Methods

| Method | Kind | Purpose |
|--------|------|---------|
| `initialize` | request | Agree on the protocol version; learn the server's capabilities. |
| `shutdown` | request | Detach; the next message is `exit`. |
| `exit` | notification | End the connection. |
| `session.open` | request | Open a model as the session. |
| `session.close` | request | Close the session, saving or discarding unsaved changes. |
| `session.status` | request | Model, state, unsaved changes, undo depth, open transaction. |
| `session.save` | request | Write the session to its source, or a copy elsewhere. |
| `session.snapshot` | request | The whole model at the current version, to (re)synchronize. |
| `session.history` | request | The steps undo and redo walk through. |
| `session.undo` | request | Revert the last step. |
| `session.redo` | request | Reapply the last undone step. |
| `session.reload` | request | Read the model's files again after they changed outside the session. |
| `transaction.begin` | request | Group the following requests into one undo step. |
| `transaction.commit` | request | Keep the group as one step. |
| `transaction.rollback` | request | Discard the group. |
| `model.summary` | request | Model name, format and object counts. |
| `model.tree` | request | One level of the object tree, for lazy loading. |
| `object.get` | request | One object's properties, or a listing. |
| `object.find` | request | Search names and expressions. |
| `deps.get` | request | Upstream and downstream dependencies of an object. |
| `object.add` | request | Create an object. |
| `object.set` | request | Change properties. |
| `object.remove` | request | Remove an object. |
| `object.move` | request | Rename or move an object. |
| `model.replace` | request | Find and replace across the model. |
| `bpa.run` | request | Run the Best Practice Analyzer. |
| `bpa.fix` | request | Apply the analyzer's fixes. |
| `dax.format` | request | Format an expression, or an object's. |
| `expression.diagnose` | request | Check the syntax of a DAX or M draft. |
| `dax.vocabulary` | request | List DAX keywords and built-in function names for completion. |
| `dax.check` | request | Check the model's DAX and references. |
| `query.run` | request | Run a DAX or DMV query against the connected server or workspace mirror. |
| `query.profile` | request | Run a query once with aggregate server timings on the reviewed target. |
| `data.refresh` | request | Process a table on the reviewed server model or workspace mirror. |
| `model.metrics` | request | Read VertiPaq storage statistics for the reviewed primary server or workspace mirror. |
| `model.refresh` | request | Process the entire saved model on the reviewed primary server or workspace mirror. |
| `workspace.configure` | request | Configure the active connection's remote mirror for the open local model. |
| `workspace.parameters` | request | Read Power Query parameters from the saved primary and the overrides for a particular mirror. |
| `workspace.deploy` | request | Deploy the saved local model definition to its confirmed workspace mirror. |
| `deploy.preview` | request | Preview a deployment from the saved local model to a chosen server and database. |
| `deploy.apply` | request | Apply the reviewed deployment to that destination. |
| `deploy.discard` | request | Release a deployment preview when its review closes. |
| `deploy.parameters` | request | List saved Power Query parameters and override defaults for a one-off deployment. |
| `workspace.list` | request | Browse XMLA-capable workspaces visible to the signed-in account. |
| `workspace.models` | request | Browse semantic models on a workspace or XMLA server. |
| `command.run` | request | Run a `tx` command in the session, as `tx` does for a model a `tx ui` holds. |
| `$/cancelRequest` | notification | Cancel a request. |
| `$/progress` | notification | Progress of a long request. |
| `model.changed` | notification | A transaction was committed. |
| `session.state` | notification | The session's state changed. |
| `session.saved` | notification | The session was saved. |
| `workspace.changed` | notification | The workspace mirror configuration changed through this host. |
| `transaction.opened` | notification | A client opened a transaction. |
| `transaction.closed` | notification | That transaction was committed or rolled back. |
| `diagnostics.updated` | notification | Dependency, DAX and BPA results were recomputed. |
| `query.completed` | notification | A query from another client returned a result preview. |

Reserved for later versions: `session.merge` (#374).

### Lifecycle methods

#### `initialize`

`clientInfo` names the client in change events (`origin.client`); the server
returns the ID it will use for this client: the name, numbered per name in the
session (`tomix-ui-1`, `tomix-ui-2`).

`capabilities.diagnostics` asks the host to keep dependencies and DAX
diagnostics up to date after every change and to send this client
`diagnostics.updated`: `true`, or `{ "bpa": true }` to include BPA findings.
Leave it out, or send `false`, for neither.

Set `capabilities.queryResults` to `true` to receive successful queries run by other clients
in the same session while connected.

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "initialize",
  "params": {
    "protocolVersion": "0",
    "clientInfo": { "name": "tomix-ui", "version": "0.1.0" },
    "capabilities": { "diagnostics": { "bpa": true } }
  }
}
```

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "protocolVersion": "0",
    "serverInfo": { "name": "tx", "version": "0.8.1" },
    "clientId": "tomix-ui-1",
    "capabilities": {
      "methods": ["session.open", "session.close", "session.status", "object.get", "object.set", "session.undo"],
      "notifications": ["model.changed", "session.state", "session.saved", "diagnostics.updated"]
    }
  }
}
```

A server that does not speak the requested version answers with error
`-32000` and `data.code` `TOMIX_PROTOCOL_VERSION`, listing the versions it
speaks in `data.supported`.

#### `shutdown`

```json
{ "jsonrpc": "2.0", "id": 99, "method": "shutdown" }
```

```json
{ "jsonrpc": "2.0", "id": 99, "result": null }
```

#### `exit`

```json
{ "jsonrpc": "2.0", "method": "exit" }
```

### Session methods

#### `session.open`

Opens a model, in the same forms `tx interactive` and `tx connect` take:
`model` is a TMDL folder or `.bim` file, or `server` and `database` name a
remote model. A session already open is closed first; when it has unsaved
changes the request fails with `TOMIX_SESSION_DIRTY` unless `discard` is
`true`, and while other clients are connected it fails with
`TOMIX_SESSION_IN_USE`. The result is the new session's status.

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "session.open",
  "params": { "model": "/models/sales" }
}
```

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "result": {
    "data": {
      "model": "/models/sales",
      "source": "/models/sales",
      "state": "clean",
      "dirty": false,
      "version": 0,
      "undoSteps": 0,
      "redoSteps": 0,
      "transaction": null
    },
    "diagnostics": [],
    "version": 0
  }
}
```

#### `session.close`

Closes the session. With unsaved changes it fails with `TOMIX_SESSION_DIRTY`
unless `save` or `discard` is `true`. While other clients are connected it
fails with `TOMIX_SESSION_IN_USE`: the session is theirs too.

```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "method": "session.close",
  "params": { "save": true }
}
```

```json
{ "jsonrpc": "2.0", "id": 3, "result": { "data": { "closed": true, "saved": true }, "diagnostics": [], "version": 6 } }
```

#### `session.status`

The `status` payload of `tx interactive`.

```json
{ "jsonrpc": "2.0", "id": 4, "method": "session.status" }
```

```json
{
  "jsonrpc": "2.0",
  "id": 4,
  "result": {
    "data": {
      "model": "/models/sales",
      "source": "/models/sales",
      "state": "dirty",
      "dirty": true,
      "version": 6,
      "undoSteps": 4,
      "redoSteps": 0,
      "transaction": null,
      "canReload": true,
      "sourceUnavailable": false
    },
    "diagnostics": [],
    "version": 6
  }
}
```

#### `session.save`

The `tx save` payload. Without `outputFile` it writes back to the source and
makes the current version the save point; with it, it writes a copy and the
session keeps saving to its source. `serialization` and `fixBpa` work as in
`tx save`.

When syncing a local primary to its remote mirror, `parameter` accepts a map
of parameter names to string values and `clearParameter` accepts an array of
names. For example, `{"parameter":{"WarehouseName":"Sales QA"},"clearParameter":["Environment"]}`
updates the warehouse and restores the primary's environment on the mirror.
A committed sync remembers the selection for subsequent CLI and desktop use.

When the model's files changed outside the session since it opened, reloaded
or last saved (the session is `stale`), a save to the source fails with
`TOMIX_SESSION_STALE` and writes nothing. Pass `"force": true` to keep the
session's version and overwrite the files, or call `session.reload` to take
theirs.

```json
{ "jsonrpc": "2.0", "id": 5, "method": "session.save", "params": {} }
```

```json
{
  "jsonrpc": "2.0",
  "id": 5,
  "result": {
    "data": {
      "format": "tmdl",
      "status": "saved",
      "saved": true,
      "savedTo": "/models/sales",
      "persistence": "file",
      "sync": { "status": "notConfigured" }
    },
    "diagnostics": [],
    "version": 6
  }
}
```

#### `session.snapshot`

Every object with its ID and path, at the current version. The `root` field
identifies the model at path `.`. Pass its ID to `object.get` with
`editable: true` to discover writable model properties such as
`compatibilityLevel`, or to `object.set` to edit them. A client calls the snapshot
after connecting, and again whenever it sees a gap in `model.changed`
versions.

Pass `{ "includeMetadata": true }` to include `isHidden` on each entry in
`objects` and `displayFolder` and `dataType` where available. This lets a client
group and filter the explorer in a single request. Older hosts may omit these
fields. Fetch expressions and other details on demand with `object.get`.

```json
{ "jsonrpc": "2.0", "id": 6, "method": "session.snapshot" }
```

```json
{
  "jsonrpc": "2.0",
  "id": 6,
  "result": {
    "data": {
      "name": "sales",
      "root": { "id": "o4", "type": "Model", "path": ".", "name": "sales" },
      "objects": [
        { "id": "o1", "type": "Table", "path": "Sales", "name": "Sales" },
        { "id": "o2", "type": "Column", "path": "Sales/Amount", "name": "Amount" },
        { "id": "o3", "type": "Measure", "path": "Sales/Total Sales", "name": "Total Sales" }
      ]
    },
    "diagnostics": [],
    "version": 6
  }
}
```

#### `session.history`

The `history` payload of `tx interactive`: undo steps oldest first, then the
steps redo would reapply, next one first. `label` is what made the step: the
command line in `tx interactive`, or the method name for protocol clients.

```json
{ "jsonrpc": "2.0", "id": 7, "method": "session.history" }
```

```json
{
  "jsonrpc": "2.0",
  "id": 7,
  "result": {
    "data": {
      "steps": [
        { "transaction": "t1", "label": "object.add", "changes": 1, "undone": false },
        { "transaction": "t2", "label": "object.set", "changes": 1, "undone": true }
      ]
    },
    "diagnostics": [],
    "version": 3
  }
}
```

#### `session.undo`

Reverts the last step, whoever made it. Fails with
`TOMIX_SESSION_NOTHING_TO_UNDO` when there is none, and with
`TOMIX_SESSION_IN_TRANSACTION` while the client has a transaction open.
`changes` lists what the undo changed, as in `model.changed`.

```json
{ "jsonrpc": "2.0", "id": 8, "method": "session.undo" }
```

```json
{
  "jsonrpc": "2.0",
  "id": 8,
  "result": {
    "data": {
      "action": "undo",
      "transaction": "t4",
      "label": "object.remove",
      "changes": [
        { "id": "ol", "objectKind": "Measure", "change": "added", "path": "Sales/Avg Sale" }
      ],
      "version": 5,
      "dirty": true
    },
    "diagnostics": [],
    "version": 5
  }
}
```

#### `session.redo`

Reapplies the last undone step. Fails with `TOMIX_SESSION_NOTHING_TO_REDO`
when there is none.

```json
{ "jsonrpc": "2.0", "id": 9, "method": "session.redo" }
```

```json
{
  "jsonrpc": "2.0",
  "id": 9,
  "result": {
    "data": {
      "action": "redo",
      "transaction": "t4",
      "label": "object.remove",
      "changes": [
        { "id": "ol", "objectKind": "Measure", "change": "removed", "path": "Sales/Avg Sale" }
      ],
      "version": 6,
      "dirty": true
    },
    "diagnostics": [],
    "version": 6
  }
}
```

#### `session.reload`

Reads the model's files again, after they changed outside the session (a
`git checkout`, another editor). It discards unsaved changes and clears undo
history, so on a dirty session it fails with `TOMIX_SESSION_DIRTY` unless
`discard` is `true`. Objects that keep their path keep their `id`. Every client
gets one `model.changed` with `origin.kind` `reload`, naming what differs from
the model before; modified objects carry no `properties`. Fails with
`TOMIX_MODEL_LOAD_FAILED`, leaving the session as it was, when the files no
longer load, and with `TOMIX_SESSION_SOURCE_UNSUPPORTED` on a server-backed
session.

```json
{ "jsonrpc": "2.0", "id": 32, "method": "session.reload", "params": { "discard": true } }
```

```json
{
  "jsonrpc": "2.0",
  "id": 32,
  "result": {
    "data": {
      "action": "reload",
      "transaction": "t9",
      "label": null,
      "changes": [
        { "id": "oh", "objectKind": "Measure", "change": "modified", "path": "Sales/Total Sales" }
      ],
      "version": 7,
      "dirty": false
    },
    "diagnostics": [],
    "version": 7
  }
}
```

#### `transaction.begin`

Opens a transaction for this client; `label` names it in history. Fails with
`TOMIX_SESSION_TRANSACTION_OPEN` when the client already has one. A
transaction idle for 15 minutes is rolled back.

```json
{ "jsonrpc": "2.0", "id": 10, "method": "transaction.begin", "params": { "label": "Margin measures" } }
```

```json
{
  "jsonrpc": "2.0",
  "id": 10,
  "result": {
    "data": { "action": "begin", "transaction": "t7", "label": "Margin measures", "changes": [], "version": 6, "dirty": true },
    "diagnostics": [],
    "version": 6
  }
}
```

#### `transaction.commit`

Keeps the transaction's requests as one undo step and publishes one
`model.changed`. Fails with `TOMIX_SESSION_NO_TRANSACTION` when none is open,
and with `TOMIX_SESSION_TRANSACTION_ENDED` when the session already rolled it
back.

```json
{ "jsonrpc": "2.0", "id": 13, "method": "transaction.commit" }
```

```json
{
  "jsonrpc": "2.0",
  "id": 13,
  "result": {
    "data": {
      "action": "commit",
      "transaction": "t7",
      "label": "Margin measures",
      "changes": [
        { "id": "o2a", "objectKind": "Measure", "change": "added", "path": "Sales/Margin" },
        { "id": "o2b", "objectKind": "Measure", "change": "added", "path": "Sales/Margin %" }
      ],
      "version": 7,
      "dirty": true
    },
    "diagnostics": [],
    "version": 7
  }
}
```

#### `transaction.rollback`

Discards everything the transaction did.

```json
{ "jsonrpc": "2.0", "id": 14, "method": "transaction.rollback" }
```

```json
{
  "jsonrpc": "2.0",
  "id": 14,
  "result": {
    "data": { "action": "rollback", "transaction": "t8", "label": null, "changes": [], "version": 7, "dirty": true },
    "diagnostics": [],
    "version": 7
  }
}
```

### Reading the model

#### `model.summary`

The `tx summary` payload.

```json
{ "jsonrpc": "2.0", "id": 15, "method": "model.summary" }
```

```json
{
  "jsonrpc": "2.0",
  "id": 15,
  "result": {
    "data": {
      "name": "sales",
      "source": "/models/sales",
      "format": "tmdl",
      "compatibilityLevel": 1601,
      "culture": "en-US",
      "defaultMode": "Import",
      "counts": {
        "tables": 3, "columns": 12, "measures": 4, "relationships": 2, "roles": 0,
        "partitions": 3, "calculationGroups": 0, "perspectives": 0, "cultures": 0
      }
    },
    "diagnostics": [],
    "version": 6
  }
}
```

#### `model.tree`

One level of the object tree, for a tree view that loads children on demand.
Without `path` or `id` it returns the model's top level (tables, relationships,
roles, ...). `hasChildren` says whether to show an expander.

```json
{ "jsonrpc": "2.0", "id": 16, "method": "model.tree", "params": { "path": "Sales" } }
```

```json
{
  "jsonrpc": "2.0",
  "id": 16,
  "result": {
    "data": {
      "parent": { "id": "o1", "path": "Sales" },
      "children": [
        { "id": "o2", "type": "Column", "path": "Sales/Amount", "name": "Amount", "hasChildren": false },
        { "id": "o3", "type": "Measure", "path": "Sales/Total Sales", "name": "Total Sales", "hasChildren": false },
        { "id": "o9", "type": "Partition", "path": "Sales/Partitions/Sales", "name": "Sales", "hasChildren": false }
      ]
    },
    "diagnostics": [],
    "version": 6
  }
}
```

#### `object.get`

Pass `"editable": true` to include `writableProperties` beside each object's
`properties`. The list contains the property keys supported by `object.set`
for that object's kind and subtype. Relationship details also include
`relationshipName`, the editable name stored in the model. The display label
in `properties.name` shows the endpoint columns.

On the model root, editable details can include `propertyChoices`. Each key
names a property and its array contains string values a client can offer in
a selector. For example, a client can pass a selected compatibility level to
`object.set` using the `compatibilityLevel` property.

The `tx get` payload, with the same parameters: one object (`path` or `id`), or
a listing with `ls`, `where` and `type`. Results add each object's `id`.

```json
{ "jsonrpc": "2.0", "id": 17, "method": "object.get", "params": { "path": "Sales/Total Sales" } }
```

```json
{
  "jsonrpc": "2.0",
  "id": 17,
  "result": {
    "data": {
      "id": "o3",
      "type": "Measure",
      "path": "Sales/Total Sales",
      "properties": {
        "name": "Total Sales",
        "description": "",
        "isHidden": false,
        "expression": "SUM ( Sales[Amount] )",
        "formatString": "",
        "displayFolder": "",
        "lineageTag": ""
      }
    },
    "diagnostics": [],
    "version": 6
  }
}
```

#### `object.find`

The `tx find` payload.

```json
{ "jsonrpc": "2.0", "id": 18, "method": "object.find", "params": { "pattern": "Amount" } }
```

```json
{
  "jsonrpc": "2.0",
  "id": 18,
  "result": {
    "data": {
      "pattern": "Amount",
      "matchCount": 2,
      "matches": [
        { "objectPath": "Sales/Amount", "objectType": "Column", "property": "Name", "matchedText": "Amount", "line": 1, "position": 1 },
        { "objectPath": "Sales/Total Sales", "objectType": "Measure", "property": "Expression", "matchedText": "Amount", "line": 1, "position": 13 }
      ]
    },
    "diagnostics": [],
    "version": 6
  }
}
```

#### `deps.get`

The `tx deps` payload. `direction` is `upstream`, `downstream` or `both` (the
default); `unused` lists objects nothing depends on instead.

`deps.get`, `dax.check` and `bpa.run` read the last committed version, so they
do not wait for another client's transaction; inside the client's own
transaction they read its uncommitted changes. `version` is the version they
read.

```json
{ "jsonrpc": "2.0", "id": 19, "method": "deps.get", "params": { "path": "Sales/Total Sales" } }
```

```json
{
  "jsonrpc": "2.0",
  "id": 19,
  "result": {
    "data": {
      "path": "Sales/Total Sales",
      "objectType": "Measure",
      "upstream": [
        { "objectName": "'Sales'[Amount]", "objectType": "Column", "path": "Sales/Amount" }
      ],
      "downstream": []
    },
    "diagnostics": [],
    "version": 6
  }
}
```

### Editing the model

Every edit applies to the session at once, as in `tx interactive`, so `status`
is `applied`. A rename rewrites the DAX that refers to the object unless
`fixRefs` is `false`, exactly as `tx set` and `tx mv` do.

#### `object.add`

The `tx add` parameters: `path`, `type`, `expression` and `set` (property
assignments).

```json
{
  "jsonrpc": "2.0",
  "id": 20,
  "method": "object.add",
  "params": { "path": "Sales/Margin", "type": "Measure", "expression": "[Total Sales] * 0.1" }
}
```

```json
{
  "jsonrpc": "2.0",
  "id": 20,
  "result": {
    "data": { "added": "Sales/Margin", "status": "applied", "saved": false, "sync": { "status": "notAttempted" } },
    "diagnostics": [],
    "version": 7
  }
}
```

#### `object.set`

`set` maps property names (as `tx get` prints them) to values.

```json
{
  "jsonrpc": "2.0",
  "id": 21,
  "method": "object.set",
  "params": { "path": "Sales/Margin", "set": { "formatString": "0.0%" } }
}
```

```json
{
  "jsonrpc": "2.0",
  "id": 21,
  "result": {
    "data": {
      "set": "Sales/Margin",
      "property": "formatString",
      "value": "0.0%",
      "validationErrors": 0,
      "status": "applied",
      "saved": false,
      "sync": { "status": "notAttempted" }
    },
    "diagnostics": [],
    "version": 8
  }
}
```

#### `object.remove`

Fails with `TOMIX_RM_BREAKS_REFS` when other objects refer to it, unless
`force` is `true`.

```json
{ "jsonrpc": "2.0", "id": 22, "method": "object.remove", "params": { "path": "Sales/Avg Sale" } }
```

```json
{
  "jsonrpc": "2.0",
  "id": 22,
  "result": {
    "data": { "removed": "Sales/Avg Sale", "status": "applied", "saved": false, "sync": { "status": "notAttempted" } },
    "diagnostics": [],
    "version": 9
  }
}
```

#### `object.move`

Renames or moves `path` (or `id`) to `to`. The object keeps its ID.

```json
{
  "jsonrpc": "2.0",
  "id": 23,
  "method": "object.move",
  "params": { "path": "Sales/Margin", "to": "Sales/Margin %" }
}
```

```json
{
  "jsonrpc": "2.0",
  "id": 23,
  "result": {
    "data": { "moved": "Sales/Margin", "to": "Sales/Margin %", "status": "applied", "saved": false, "sync": { "status": "notAttempted" } },
    "diagnostics": [],
    "version": 10
  }
}
```

#### `model.replace`

The `tx replace` parameters (`pattern`, `replacement`, `regex`,
`caseSensitive`, `in`, `type`). All matches change in one transaction.

```json
{
  "jsonrpc": "2.0",
  "id": 24,
  "method": "model.replace",
  "params": { "pattern": "Amount", "replacement": "Amt" }
}
```

```json
{
  "jsonrpc": "2.0",
  "id": 24,
  "result": {
    "data": {
      "pattern": "Amount",
      "replacement": "Amt",
      "changeCount": 1,
      "previews": [
        { "objectPath": "Sales/Total Sales", "property": "Expression", "before": "SUM ( Sales[Amount] )", "after": "SUM ( Sales[Amt] )" }
      ],
      "status": "applied",
      "saved": false,
      "sync": { "status": "notAttempted" }
    },
    "diagnostics": [],
    "version": 11
  }
}
```

### Analysis

#### `bpa.run`

The `tx bpa run` payload, without fixes. `rules` adds rule files and `rule`
limits the run to some rule IDs, as on the CLI.

```json
{ "jsonrpc": "2.0", "id": 25, "method": "bpa.run", "params": { "progressToken": "bpa-1" } }
```

```json
{
  "jsonrpc": "2.0",
  "id": 25,
  "result": {
    "data": {
      "rulesEvaluated": 26,
      "violations": 1,
      "remaining": 1,
      "ruleErrors": 0,
      "fixesApplied": 0,
      "results": [
        {
          "ruleId": "MODEL_SHOULD_HAVE_A_DATE_TABLE",
          "ruleName": "[Performance] Model should have a date table",
          "category": "Performance",
          "severity": 2,
          "severityLabel": "Warning",
          "objectName": "Model",
          "objectType": "Model",
          "objectPath": "Model",
          "description": "Generally speaking, models should generally have a date table.",
          "canFix": false
        }
      ],
      "status": "unchanged",
      "saved": false
    },
    "diagnostics": [],
    "version": 11
  }
}
```

#### `bpa.fix`

`bpa.run` with fixes applied to the session, as one transaction.
`allowDelete` permits fixes that remove objects.

```json
{ "jsonrpc": "2.0", "id": 26, "method": "bpa.fix", "params": { "allowDelete": false } }
```

```json
{
  "jsonrpc": "2.0",
  "id": 26,
  "result": {
    "data": {
      "rulesEvaluated": 26,
      "violations": 3,
      "remaining": 1,
      "ruleErrors": 0,
      "fixesApplied": 2,
      "results": [],
      "status": "applied",
      "saved": false
    },
    "diagnostics": [],
    "version": 12
  }
}
```

#### `dax.format`

The `tx format` payload. With `expression` it formats that text and changes
nothing; with `path` (or `id`) it formats the object's expression in the
session; with neither, every expression in the model. `lang` is `dax`
(default) or `m`.

```json
{ "jsonrpc": "2.0", "id": 27, "method": "dax.format", "params": { "path": "Sales/Total Sales" } }
```

```json
{
  "jsonrpc": "2.0",
  "id": 27,
  "result": {
    "data": {
      "success": true,
      "path": "Sales/Total Sales",
      "language": "dax",
      "formatStatus": "unchanged",
      "formatted": "SUM ( Sales[Amount] )",
      "status": "unchanged",
      "saved": false
    },
    "diagnostics": [],
    "version": 12
  }
}
```

#### `expression.diagnose`

Pass `expression` as a string and `lang` as `dax` (the default) or `m`.
The offline parser checks the supplied text, including unsaved edits.
The response's `data.diagnostics` array contains a `message`, a parser
`code`, and the zero-based UTF-16 `start` and `length` of each syntax
issue. A length of zero marks an insertion point. Valid expressions return
an empty array. This method also works before opening a model.

```json
{ "jsonrpc": "2.0", "id": 33, "method": "expression.diagnose", "params": { "lang": "dax", "expression": "SUM(Sales[Amount]" } }
```

```json
{
  "jsonrpc": "2.0",
  "id": 33,
  "result": {
    "data": { "diagnostics": [{ "start": 3, "length": 1, "message": "'(' has no matching closing bracket.", "code": "unbalancedGroup" }] },
    "diagnostics": [],
    "version": 0
  }
}
```

#### `dax.vocabulary`

With empty parameters, returns `data.functions` and `data.keywords`,
two sorted arrays of canonical DAX spellings. An editor can combine these
with table, column and measure names from its session snapshot.

```json
{ "jsonrpc": "2.0", "id": 34, "method": "dax.vocabulary", "params": {} }
```

The example shows a few entries from each array.

```json
{
  "jsonrpc": "2.0",
  "id": 34,
  "result": {
    "data": { "functions": ["ABS", "ACCRINT", "ACCRINTM"], "keywords": ["DEFINE", "EVALUATE", "RETURN"] },
    "diagnostics": [],
    "version": 0
  }
}
```

#### `dax.check`

The `tx validate` payload: DAX syntax and broken references across the model.
For a client that asked for `capabilities.diagnostics`, the host also runs it
after every change and announces new results with `diagnostics.updated`;
`dax.check` without parameters then answers with those results.

```json
{ "jsonrpc": "2.0", "id": 28, "method": "dax.check" }
```

```json
{
  "jsonrpc": "2.0",
  "id": 28,
  "result": {
    "data": { "modelName": "sales", "valid": true, "durationMs": 191, "errors": [], "warnings": [] },
    "diagnostics": [],
    "version": 12
  }
}
```

#### `workspace.list`

Lists workspaces even before a model is opened. `hiddenCount` counts workspaces
without XMLA capacity. Browsing leaves the active connection and model untouched.

```json
{ "jsonrpc": "2.0", "id": "browse-1", "method": "workspace.list" }
```

```json
{
  "jsonrpc": "2.0", "id": "browse-1",
  "result": { "data": {
    "workspaces": [{ "id": "00000000-0000-0000-0000-000000000001", "name": "Design", "server": "powerbi://api.powerbi.com/v1.0/myorg/Design" }],
    "hiddenCount": 1
  }, "diagnostics": [], "version": 0 }
}
```

#### `workspace.models`

Pass the `server` and `id` from the same workspace entry to browse its semantic
models by REST with an XMLA fallback. For manual entry, pass only `server`. A
workspace name or public-cloud Power BI `myorg` endpoint uses REST when the name
matches one XMLA-capable workspace. Duplicate names require selection by ID.
Other servers and unavailable catalog lookups use XMLA. This method returns model
names with null compatibility and update metadata.

```json
{
  "jsonrpc": "2.0", "id": "browse-2", "method": "workspace.models",
  "params": { "server": "powerbi://api.powerbi.com/v1.0/myorg/Design", "workspaceId": "00000000-0000-0000-0000-000000000001" }
}
```

```json
{
  "jsonrpc": "2.0", "id": "browse-2",
  "result": { "data": {
    "server": "powerbi://api.powerbi.com/v1.0/myorg/Design",
    "models": [{ "name": "Sales", "compatibilityLevel": null, "lastUpdate": null }]
  }, "diagnostics": [], "version": 0 }
}
```

#### `workspace.parameters`

For a local primary, pass the proposed mirror's `server` and `database`.
The result includes the supported Power Query parameters from the saved model,
the override values for this primary and destination, and an opaque revision.
A parameter's `expression` is its primary M expression before the parameter
metadata. The server does not need to deploy or refresh the mirror to list parameters.
If the local model is a working copy of a live primary, choose a separate
destination. Mirror parameter overrides cannot target that upstream primary.

```json
{
  "jsonrpc": "2.0", "id": "parameters-1", "method": "workspace.parameters",
  "params": { "server": "Finance", "database": "Sales Sandbox" }
}
```

```json
{
  "jsonrpc": "2.0", "id": "parameters-1",
  "result": { "data": {
    "parameters": [{ "name": "Environment", "type": "Text", "expression": "\"production\"" }],
    "overrides": { "Environment": "sandbox" }, "revision": "opaque-revision"
  }, "diagnostics": [], "version": 0 }
}
```

#### `workspace.configure`

Send `{"enabled":true,"server":"Finance","database":"Sales"}` while a local model is open.
Tomix validates the primary and probes the mirror using the same connection setup as
`tx connect <local-model> Sales -w Finance`. The default behavior configures the
mirror for future saves. Pass `overwrite: true` to acknowledge replacement of
an existing mirror. Hosts advertising `workspace.deploy` also accept
`deploy: true` to deploy the saved primary immediately. Send the reviewed
previous mirror as `expectedWorkspace`, or `null` when enabling a first mirror.
The host activates the new settings after the deployment succeeds. Its reply
and `workspace.changed` include `deployed: true` for this operation.
When the host advertises `workspace.parameters`, the deploy request can
also include `parameterOverrides` and the `expectedParameterRevision` returned by
`workspace.parameters`. Send the full map of parameter names to mirror values.
Omit it to reuse the saved overrides for the primary and destination, or send
`{}` to restore all primary values on the mirror. Enter text as raw strings,
numbers using invariant notation, logical values as `true` or `false`, and dates
and times in ISO format. The host validates the values before deployment.
Subsequent `workspace.deploy` and mirror syncs apply the saved overrides.
A stale revision returns `TOMIX_WORKSPACE_CHANGED`. Read `workspace.parameters`
again before submitting updated values.
Send `{"enabled":false}` to keep editing the local model independently.
While enabling a mirror, the host reports when it reads the local model,
checks the XMLA server, and saves the connection settings. The connection
check has a 90-second deadline. Deployment can run longer. A progress event
with `stage: "deploying"` marks the start of the remote write. After cancellation
or a lost reply, read `session.status.data.workspace` to see which mirror is
active. Its identity alone cannot verify the result of a redeployment to the same target.

```json
{
  "jsonrpc": "2.0",
  "id": "workspace-1",
  "method": "workspace.configure",
  "params": {
    "enabled": true, "server": "Finance", "database": "Sales",
    "deploy": true, "overwrite": true, "expectedWorkspace": null, "progressToken": "workspace-1"
  }
}
```

```json
{
  "jsonrpc": "2.0",
  "id": "workspace-1",
  "result": {
    "data": {
      "enabled": true, "deployed": true,
      "workspace": { "server": "powerbi://api.powerbi.com/v1.0/myorg/Finance", "database": "Sales" }
    },
    "diagnostics": [],
    "version": 12
  }
}
```

While enabled, `session.status.data.workspace` identifies the mirror by `server` and
`database`. A `session.save` or `query.run` request may include that object as
`expectedWorkspace`, or null when the client expects no mirror. A mismatch fails before
a write or query. The `session.save` response includes `data.sync` when a mirror was targeted.
It reports whether deployment succeeded after the primary save.

#### `workspace.deploy`

Send this request after the user confirms the displayed server and database.
The host checks that the current mirror matches `expectedWorkspace` and deploys
the local primary definition saved on disk, including connections, roles, role
memberships, partitions, and incremental-refresh policies. This can replace
processed partitions. Existing databases retain their model culture and
collation. A new mirror uses the primary’s locale settings. Use `model.refresh`
to load data afterward. Unapplied drafts and pending session edits remain
available for editing.

The reply identifies the database, server and deployment status. A successful
deployment can include a `warning` for differing locale settings or from
post-deployment validation. A lost
connection after the XMLA write starts leaves its outcome uncertain. Check
the database before repeating the deployment.

```json
{
  "jsonrpc": "2.0",
  "id": "deploy-1",
  "method": "workspace.deploy",
  "params": {
    "expectedWorkspace": { "server": "powerbi://api.powerbi.com/v1.0/myorg/Finance", "database": "Sales" },
    "progressToken": "deploy-1"
  }
}
```

```json
{
  "jsonrpc": "2.0",
  "id": "deploy-1",
  "result": {
    "data": {
      "server": "powerbi://api.powerbi.com/v1.0/myorg/Finance",
      "database": "Sales",
      "status": "updated",
      "durationMs": 3200,
      "validation": { "issues": [], "errors": 0, "warnings": 0, "unprocessed": 0 }
    },
    "diagnostics": [],
    "version": 12
  }
}
```

#### `deploy.parameters`, `deploy.preview`, `deploy.apply` and `deploy.discard`

An editor can deploy a saved local primary directly to a Power BI workspace or
XMLA server. Send `deploy.preview` with an explicit `server` (workspace name or
server address) and `database`. The host opens the definition from disk and
runs the same deployment checks and best practice rules as `tx deploy`. The
active connection and any configured workspace mirror keep their settings.

When the host advertises `deploy.parameters`, send that method with the same
`server` and `database` to list supported Power Query parameters from the saved
source. The response includes `parameters` with each `name`, `type`, and
primary value `expression`. The `overrides` map contains remembered values if
the chosen destination is the source's configured remote mirror. Other
destinations start with an empty map.

On `deploy.preview`, the optional `parameterOverrides` object specifies the
complete set of substitutions for this deployment. Map each selected name to
a string value, for example `{"Environment":"sandbox","LoadHistory":"false"}`.
The host validates the values against the saved source's parameter types.
Omitting the field uses the destination's normal defaults. Sending `{}`
explicitly uses zero substitutions. One-off substitutions apply to the
outgoing server definition and never update the source or remembered settings.

The reply includes the resolved `server`, `database`, and an opaque `previewId`.
Hosts supporting `deploy.parameters` also return the effective `parameterOverrides`
for display, including when the destination is new.
For a new database, `createsDatabase: true` means the full source will be
deployed. For an existing database, `diff` contains the changes under the CLI
preservation defaults for connections, partitions, shared expressions, roles,
and members. Explicitly selected parameters take their reviewed values.
If the destination cannot be read,
`diffError` gives the reason. Show this reason before asking the user to
confirm a deployment with an unavailable comparison.

After confirmation, send `deploy.apply` with the returned `server`, `database`
and `previewId` on the same connection. It deploys the saved source captured
during preview. An editor can continue to hold unsaved changes. The host
rechecks the destination and rejects a changed plan with
`TOMIX_CONFIRMATION_REQUIRED`. A reviewed creation uses a create-only write.
The response includes the deployment status, elapsed milliseconds, and
available validation results. A diagnostic can report a committed deployment
whose post-deployment checks failed.

On dismissal, send `deploy.discard` with the `previewId`. The response field `data.discarded`
indicates whether the client still held that preview. Applying consumes the
preview. Another preview, closing the model, or disconnecting also releases
it. Both preview and apply support `progressToken`.

Here a client reads the saved parameters and previews creating a database.

```json
{
  "jsonrpc": "2.0", "id": "direct-1", "method": "deploy.parameters",
  "params": { "server": "Finance", "database": "Sales Sandbox" }
}
```

```json
{
  "jsonrpc": "2.0", "id": "direct-1",
  "result": { "data": {
    "parameters": [{ "name": "Environment", "type": "Text", "expression": "\"production\"" }],
    "overrides": {}
  }, "diagnostics": [], "version": 12 }
}
```

```json
{
  "jsonrpc": "2.0", "id": "direct-2", "method": "deploy.preview",
  "params": {
    "server": "Finance", "database": "Sales Sandbox",
    "parameterOverrides": { "Environment": "sandbox" }
  }
}
```

```json
{
  "jsonrpc": "2.0", "id": "direct-2",
  "result": { "data": {
    "server": "powerbi://api.powerbi.com/v1.0/myorg/Finance", "database": "Sales Sandbox",
    "status": "preview", "durationMs": null, "diff": null, "createsDatabase": true,
    "previewId": "reviewed-plan", "parameterOverrides": { "Environment": "sandbox" }
  }, "diagnostics": [], "version": 12 }
}
```

If the user confirms the plan, apply it once.

```json
{
  "jsonrpc": "2.0", "id": "direct-3", "method": "deploy.apply",
  "params": {
    "server": "powerbi://api.powerbi.com/v1.0/myorg/Finance", "database": "Sales Sandbox",
    "previewId": "reviewed-plan"
  }
}
```

```json
{
  "jsonrpc": "2.0", "id": "direct-3",
  "result": { "data": {
    "server": "powerbi://api.powerbi.com/v1.0/myorg/Finance", "database": "Sales Sandbox",
    "status": "created", "durationMs": 1840,
    "validation": { "issues": [], "errors": 0, "warnings": 0, "unprocessed": 2 }
  }, "diagnostics": [], "version": 12 }
}
```

If the user dismisses the review, discard the plan in place of applying it.

```json
{
  "jsonrpc": "2.0", "id": "direct-4", "method": "deploy.discard",
  "params": { "previewId": "reviewed-plan" }
}
```

```json
{
  "jsonrpc": "2.0", "id": "direct-4",
  "result": { "data": { "discarded": true }, "diagnostics": [], "version": 12 }
}
```

#### `query.run`

The `tx query` payload, for server-backed sessions. `maxRows` caps the rows
returned (default 1,000). `truncated` reports whether there were more rows. Queries evaluate the saved server model, even while the session has pending edits. File-backed sessions query their configured workspace mirror or return `TOMIX_QUERY_NO_REMOTE_TARGET` when no mirror is configured. Cancel a query with `$/cancelRequest`.

```json
{
  "jsonrpc": "2.0",
  "id": 29,
  "method": "query.run",
  "params": { "query": "EVALUATE TOPN(2, Sales)", "maxRows": 1000, "progressToken": "q-1" }
}
```

```json
{
  "jsonrpc": "2.0",
  "id": 29,
  "result": {
    "data": {
      "server": "powerbi://api.powerbi.com/v1.0/myorg/Finance",
      "database": "Sales",
      "columns": [
        { "name": "Sales[Amount]", "type": "decimal" },
        { "name": "Sales[Date]", "type": "dateTime" }
      ],
      "rows": [
        [120.5, "2024-01-03T00:00:00"],
        [80, "2024-01-04T00:00:00"]
      ],
      "rowCount": 2,
      "truncated": false,
      "durationMs": 231
    },
    "diagnostics": [],
    "version": 12
  }
}
```

#### `query.profile`

Use this opt-in action for one query on the saved primary server or workspace
mirror. Show the user the statement and destination before requesting a trace.
Pass the `dataTarget` from `session.status` as `expectedTarget`. A changed
destination requires another review. The host requests one run, keeps the
server cache intact and collects aggregate timings only.

```json
{
  "jsonrpc": "2.0", "id": "profile-1", "method": "query.profile",
  "params": {
    "query": "EVALUATE ROW(\"Result\", 1)", "maxRows": 1000,
    "expectedTarget": { "server": "localhost:53001", "database": "Sales" }
  }
}
```

```json
{
  "jsonrpc": "2.0", "id": "profile-1",
  "result": { "data": {
    "server": "localhost:53001", "database": "Sales",
    "columns": [{ "name": "[Result]", "type": "int64" }],
    "rows": [[1]], "rowCount": 1, "truncated": false, "durationMs": 24,
    "timings": {
      "totalMs": 21, "totalCpuMs": 18, "formulaEngineMs": 12,
      "storageEngineMs": 9, "storageEngineCpuMs": 6,
      "storageEngineQueryCount": 3, "storageEngineCacheHits": 1
    }
  }, "diagnostics": [], "version": 12 }
}
```

`durationMs` is client elapsed time. The server's formula engine time is an
estimate based on total time minus storage engine time, floored at zero.
Parallel storage scans can overlap. If the server cannot provide timings,
the grid can still be available with a `TOMIX_QUERY_TRACE_UNAVAILABLE`
diagnostic. Inspect `capabilities.methods` before offering profiling. Ordinary
`query.run` requests always run without a trace.

#### `model.metrics`

Reads the saved engine's VertiPaq statistics with the same analyzer as
`tx vertipaq`. Send the `dataTarget` from `session.status` as `expectedTarget`.
It identifies the primary server database for a live model or the mirror for
a local model in workspace mode. The server rejects a changed destination.
A local definition by itself has no storage statistics.

```json
{
  "jsonrpc": "2.0", "id": "metrics-1", "method": "model.metrics",
  "params": { "expectedTarget": { "server": "localhost:53001", "database": "Sales" } }
}
```

```json
{
  "jsonrpc": "2.0", "id": "metrics-1",
  "result": { "data": {
    "target": { "server": "localhost:53001", "database": "Sales" },
    "stats": {
      "modelName": "Sales", "serverName": null, "extractionDate": "2026-02-20T13:00:00Z",
      "totalSize": 0, "tableCount": 0, "columnCount": 0, "maxRowCount": 0,
      "tables": [], "columns": [], "relationships": [], "partitions": []
    }
  }, "diagnostics": [], "version": 12 }
}
```

The response contains `data.target` and `data.stats`. The latter reports the
model name, extraction time, total size, counts and arrays of `tables`,
`columns`, `relationships` and `partitions`. Sizes use bytes and percentages
range from 0 to 100. Only the reviewed destination identifies the server.
The request has no file, annotation or save options. Drafts and the undo
journal are unchanged. Check for `model.metrics` in the session capabilities
before offering this action on an older host.

#### `data.refresh`

For a server-backed session or a local model with a named remote mirror,
`session.status` includes `dataTarget` with its `server` and `database`.
Display that target and the selected table when confirming a refresh. Send
the reviewed target back as `expectedTarget`. The host checks it again and
runs a full data refresh for the named table against the saved server model,
honoring its incremental refresh policy. The operation preserves the editor's
pending metadata changes and undo history. Server refresh requires processing
permission. A file-only session returns `TOMIX_REFRESH_NO_REMOTE_TARGET`.
When table names differ from the saved definition, `session.status` lists the
affected current names in `unsavedTables`. Disable table refresh for these
names until the changes are saved and synced or undone. Send the selected
table's session ID as `expectedTableId` to guard against name reuse while a
confirmation dialog is open. The host rejects a changed identity with
`TOMIX_CONFIRMATION_REQUIRED`. Unrelated edits do not block a refresh.

The result includes the same table statistics as `model.refresh`. A `progressToken`
enables request-scoped trace events. Cancellation uses the request ID.

```json
{
  "jsonrpc": "2.0",
  "id": 35,
  "method": "data.refresh",
  "params": {
    "table": "Sales",
    "expectedTableId": "o12",
    "expectedTarget": { "server": "powerbi://api.powerbi.com/v1.0/myorg/Finance", "database": "Reporting" }
  }
}
```

```json
{
  "jsonrpc": "2.0",
  "id": 35,
  "result": {
    "data": {
      "server": "powerbi://api.powerbi.com/v1.0/myorg/Finance", "database": "Reporting",
      "refreshType": "full", "durationMs": 1580, "tables": [], "totals": null
    },
    "diagnostics": [], "version": 12
  }
}
```

#### `model.refresh`

Display the server and database from `dataTarget` in the `session.status` result and ask
the user to confirm a refresh of the whole model. Pass that target as
`expectedTarget`. The host checks it again and returns
`TOMIX_CONFIRMATION_REQUIRED` if it changed. A local session without a
remote mirror returns `TOMIX_REFRESH_NO_REMOTE_TARGET`.

The server runs one full database refresh using the saved definition and its
incremental refresh policies. This requires processing permission. Pending
metadata edits and the editor's undo history are preserved. The reply
arrives when processing finishes. An editor rollback affects metadata edits
only. Processed data stays on the server.

Hosts that support stopping server processing advertise `capabilities.refreshCancellation: true`
in the `initialize` result. For either refresh method, send `$/cancelRequest` with the original
request ID on the same connection. This targets the running XMLA command on the primary server
or workspace mirror and keeps the model session open. Wait for the refresh reply. Error
`-32800` confirms cancellation, a normal result means processing completed, and other errors
describe failures.

Pass a unique `progressToken` to receive activity from the XMLA session trace on
the primary server or workspace mirror. Each `$/progress` message describes one
update. Track tables by name because several can run concurrently. A completed
table can become active again during post-load processing.

```json
{
  "jsonrpc": "2.0",
  "id": 36,
  "method": "model.refresh",
  "params": {
    "progressToken": "refresh-36",
    "expectedTarget": { "server": "powerbi://api.powerbi.com/v1.0/myorg/Finance", "database": "Reporting" }
  }
}
```

While the request is running, a client might receive this notification.

```json
{
  "jsonrpc": "2.0",
  "method": "$/progress",
  "params": {
    "token": "refresh-36",
    "message": "Refreshing Sales…",
    "refresh": { "table": "Sales", "partition": "2026", "phase": "read", "rowsRead": 12500, "completed": false }
  }
}
```

`rowsRead` is the running count for the table. The partition, row count and
phase are optional. Model-level updates omit `table` and can report phases such
as committing. Use the response to determine success or failure, even if a
commit notification arrives. When trace events are unavailable, the refresh
still returns its normal response. Clients can measure elapsed time from
submission independently of these notifications.

The response's `durationMs` is the server operation's elapsed time. Each
entry in `tables` can include `rows`, `queryMs`, `readMs`, `processMs`,
and `totalMs` with a `partitions` breakdown. When tracing is unavailable,
the host may still name in-scope tables with all counters zero and no
partitions. Clients should display these metrics as unavailable. `totals`
sums the table counters, including work that ran in parallel. Optional
`phases` report object counts and wall-clock durations for model phases.

```json
{
  "jsonrpc": "2.0",
  "id": 36,
  "result": {
    "data": {
      "server": "powerbi://api.powerbi.com/v1.0/myorg/Finance", "database": "Reporting",
      "refreshType": "full", "durationMs": 8274, "tables": [], "totals": null
    },
    "diagnostics": [], "version": 12
  }
}
```

#### `command.run`

How a one-shot `tx` command runs on a model that a `tx ui` holds: rather than
open the files, which the session would later overwrite, `tx` connects as a
client named after the command (`tx set`), sends its command line here and
prints the output (#400). The command runs as in `tx interactive`: an edit is
one undo step and stays unsaved until a save, and `save` writes the session.

`args` is the command line after `tx`, with local paths absolute, since the
session runs in its own folder. Only `add`, `bpa run`, `deps`, `find`,
`format`, `get`, `ls`, `mv`, `replace`, `rm`, `save`, `set`, `summary` and
`validate` run; anything else is invalid params. Nothing can prompt, so a
command that would ask fails instead, as with `--non-interactive`. `stdin` is
what the command reads for a `-` value. `colorSystem` (`NoColors`, `Legacy`,
`Standard`, `EightBit` or `TrueColor`; default `NoColors`) and `width` shape
the text output for the caller's terminal.

The result carries the command's exit code and what it wrote to stdout and
stderr, whatever the exit code; a command that fails is not a JSON-RPC error.

```json
{
  "jsonrpc": "2.0",
  "id": 31,
  "method": "command.run",
  "params": {
    "args": ["set", "Sales/Revenue", "--set", "FormatString=#,0", "--model", "/models/sales"],
    "colorSystem": "TrueColor",
    "width": 120
  }
}
```

```json
{
  "jsonrpc": "2.0",
  "id": 31,
  "result": {
    "data": {
      "exitCode": 0,
      "stdout": "Set: Sales/Revenue.FormatString\n",
      "stderr": ""
    },
    "diagnostics": [],
    "version": 13
  }
}
```

### Protocol notifications

#### `$/cancelRequest`

```json
{ "jsonrpc": "2.0", "method": "$/cancelRequest", "params": { "id": 29 } }
```

#### `$/progress`

`message` is what the CLI's spinner or progress bar would show; `percentage`
is present when the work is measurable.

```json
{
  "jsonrpc": "2.0",
  "method": "$/progress",
  "params": { "token": "workspace-1", "message": "Checking the mirror on the XMLA server…" }
}
```

### Session events

Model change events reach every attached client, including the one whose request caused
the change. Fetch changed object values with `object.get` at the event's version.

#### `query.completed`

After a successful `query.run` or `query.profile`, each other client that subscribed with `capabilities.queryResults`
receives the originating `client` ID, the `query` text and a `result` with the same fields as
`query.run` response data. The preview contains up to 1,000 rows. Its `rowCount` is the number
of rows shown, and `truncated` indicates additional rows. The caller receives the requested
rows in its normal response. Query previews are live and are not replayed on reconnect.

```json
{
  "jsonrpc": "2.0",
  "method": "query.completed",
  "params": {
    "client": "agent-1",
    "query": "EVALUATE ROW(\"value\", 1)",
    "result": {
      "server": "powerbi://api.powerbi.com/v1.0/myorg/Finance", "database": "Sales",
      "columns": [{ "name": "[value]", "type": "int64" }], "rows": [[1]],
      "rowCount": 1, "truncated": false, "durationMs": 12
    }
  }
}
```

#### `model.changed`

One per committed transaction, whether it touched one object or four hundred.
`version` goes up by exactly one per event; a client that sees a gap calls
`session.snapshot`. `change` is `added`, `removed`, `modified`, `renamed` or
`moved`; `origin.kind` is `apply`, `undo`, `redo` or `reload`.

```json
{
  "jsonrpc": "2.0",
  "method": "model.changed",
  "params": {
    "version": 42,
    "transaction": "t17",
    "origin": { "client": "mcp-1", "kind": "apply" },
    "changes": [
      { "id": "o1k3", "objectKind": "Measure", "change": "renamed", "path": "Sales/Sales Amount", "oldPath": "Sales/Total Sales" },
      { "id": "o1k9", "objectKind": "Measure", "change": "modified", "path": "Sales/Margin %", "properties": ["expression"] }
    ]
  }
}
```

#### `session.state`

`state` is `clean`, `dirty`, `saving`, `stale` or `closed`. A client shows
unsaved changes from it, and offers reload when the session is `stale`.

A session on a TMDL folder or `.bim` file watches its files. When their
content differs from what the session last opened, reloaded or saved, it turns
`stale` (it may also have unsaved changes; `session.status` reports `dirty`
separately), and back again if the files return to that content. `stale` ends
with `session.reload` or a `session.save` with `force`.

A session on a server or Power BI Desktop asks the server whether any object
in the model changed (every 10 seconds for Power BI Desktop, 30 for a remote
server), and turns `stale` when something else changed it
(including a refresh it did not run). It cannot reload: `session.status`
reports `canReload: false`, and `stale` ends with a `session.save` with
`force`. When the server cannot be reached (Power BI Desktop closed), requests
that need it fail with `TOMIX_SESSION_SOURCE_UNAVAILABLE`, and
`session.status` reports `sourceUnavailable: true` from the next check;
`session.save` with `outputFile` still writes the model to files.

```json
{
  "jsonrpc": "2.0",
  "method": "session.state",
  "params": { "previous": "clean", "state": "dirty", "version": 43 }
}
```

#### `workspace.changed`

Clients can refresh `session.status` to update the save and query destination.

```json
{ "jsonrpc": "2.0", "method": "workspace.changed", "params": { "enabled": false, "workspace": null } }
```

#### `session.saved`

```json
{
  "jsonrpc": "2.0",
  "method": "session.saved",
  "params": { "version": 43, "savedTo": "/models/sales", "persistence": "file" }
}
```

#### `transaction.opened`

```json
{
  "jsonrpc": "2.0",
  "method": "transaction.opened",
  "params": { "transaction": "t18", "client": "mcp-1", "label": "Margin measures" }
}
```

#### `transaction.closed`

`outcome` is `committed`, `rolledBack` or `timedOut`. A commit is followed by
its `model.changed`.

```json
{
  "jsonrpc": "2.0",
  "method": "transaction.closed",
  "params": { "transaction": "t18", "client": "mcp-1", "outcome": "committed" }
}
```

#### `diagnostics.updated`

The host recomputed dependencies, DAX diagnostics and, when asked, BPA findings
for `version`, 250 ms after the last change. A burst of changes causes one
recompute. Only clients that sent `capabilities.diagnostics` in `initialize`
get it. Fetch the results with `dax.check`, `bpa.run` or `deps.get`: without
parameters, `dax.check` and `bpa.run` answer with the recomputed results for the
current version instead of running again. BPA results follow the rule files as
they were at that recompute; pass any parameter to `bpa.run` to run it again.

```json
{ "jsonrpc": "2.0", "method": "diagnostics.updated", "params": { "version": 43 } }
```
