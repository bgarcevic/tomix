# Work in the desktop editor

Use the [desktop app](installation.md#desktop-editor) to explore a model, try DAX and
review changes in one Tomix session. To follow along without touching your project,
open a copy of the [QA sample](https://github.com/bgarcevic/tomix/tree/main/samples/qa-fixture).
You can edit it, check it and generate queries offline. Running queries requires
a live server or a workspace mirror with the corresponding tables and data.

## Open a model and find a field

1. Choose **Local model** or drop a model folder or file onto the welcome screen.
   For a server, choose **Live connection** and select the database.
2. Open **Quick access** with **Ctrl+P** (**⌘P** on Mac). Type `sales total`
   and select **Total Sales**. The path distinguishes objects with similar names.
   Use **Tab** to switch between objects, actions and query history.
3. In **Explorer options**, filter on object type or visibility. Turn on
   **Group by display folder** and **Show data types** to inspect a large model.
   Click the grip beside a panel title to swap sides, or drag a divider to resize.
4. Choose **Model → Relationships** to follow a relationship to either endpoint.
   From DAX, press **F12** on a reference or hold **Ctrl** (**⌘** on Mac) and
   click it. Use **Alt+←** (**⌥←** on Mac) outside a text field to go back.

The welcome screen remembers up to eight successfully opened local paths in
your desktop profile. **Clear list** removes the entries. Turning off
**Remember local models** clears them and stops recording new paths.
Remote connections are excluded from this list.

## Try a measure before saving

In the sample, select **Total Sales** and try this expression in the editor.

```dax
ROUND ( SUM ( Sales[Amount] ), 0 )
```

Choose **Test draft**. A new query tab opens with a `DEFINE MEASURE` and a
one-row result expression. Inspect the DAX and the server shown above the editor,
then choose **Run** if you have the sample on that server. The definition lasts
for that statement. Any other objects referenced by the query come from the
saved server model. Private changes to other measures are excluded.

Go back to **Model editor** and change a second object's description.
**Review & save** lets you inspect both drafts together.

| Action | Who sees it | What changes |
| --- | --- | --- |
| Edit a field | This window | A private draft for that object |
| **Apply edits** | Clients sharing this session | One undoable edit |
| **Apply all to session** | Clients sharing this session | One undo step for the group. If an edit fails, the group rolls back. |
| **Save model** or **Save and sync** | Users of the saved model | Writes the primary and syncs its configured mirror |

If another client changes the same property, compare the values and choose
**Use session value** or **Keep my edit**. **Model → Check model** checks the
current session for DAX and best practice findings. Apply drafts first to
include them. Click a finding to open the object.

**Ctrl+S** (**⌘S** on Mac) saves the model, including an eligible current draft.
With multiple drafts or a draft on another object it takes you to **Changes**
for review first. Use **Save query as…** to keep a `.dax` file.

## Build and run a script

Right-click a table and choose **Preview 100 rows in DAX** or **Count rows in
DAX**. For a column, try **Preview distinct values in DAX**. These commands
open editable queries. **Preview data** runs a sample immediately on the
connected model.

For a grouped result, choose **Queries → Build query**. Add `Customer/Country`
and `Sales/Total Sales`, set filters and sorting, then select **Open in new tab**.
Reopening the builder from that tab starts with the original field choices.
It generates a fresh tab so your hand edits stay intact.

To compare a total with a breakdown, separate independent statements with
a semicolon at the top level. Quoted text and comments can contain semicolons.

```dax
EVALUATE
ROW ( "All sales", [Total Sales] );

EVALUATE
SUMMARIZECOLUMNS (
    'Customer'[Country],
    "Amount", [Total Sales]
)
ORDER BY [Amount] DESC
```

**Run** executes selected text when present and the full script otherwise.
Statements run in order with separate result tabs. An error or cancellation
stops the remaining statements and keeps completed results. Each statement
needs its own definitions. **Run options** sets a per-tab limit of 100, 500,
1,000 (default) or 5,000 returned rows per statement.

## Inspect results and performance

- Click a column header to cycle between ascending, descending and original
  order. Drag the divider to resize a column or double-click it to fit.
  The filter, sort order, widths and page stay with the result as you switch tabs.
- Drag over cells or use **Shift+Arrow**. The strip below the grid shows a count,
  plus the sum and average of numeric cells. Copy a range with **Ctrl+C** or
  **Ctrl+Shift+C** to include headers. On Mac use **⌘C** or **⇧⌘C**.
- **Copy rows** and **Export CSV** include all filtered rows across pages in
  display order. A truncated result only includes rows returned to Tomix.
  Multi-cell copy and export prefix formula-like text with an apostrophe to
  help spreadsheets treat it as text. Single-cell copy preserves the value.
- **History** searches completed queries from you and connected agents.
  Open an entry to recover its text without running it. The window keeps up
  to 100 recent queries with a one-million-character budget and ten recent
  result grids in memory. Open tabs also retain their latest script results.
- Choose **Run options → Run with server timings** to review one statement and
  its target before execution. Tomix requests a temporary XMLA trace and leaves
  the server cache alone. The result shows aggregate timings when available.
  If tracing is denied, check the warning alongside the query result.
- **Model → Storage metrics → Analyze** reads the saved primary server or
  workspace mirror. Sort tables, columns, partitions and relationships by
  size. Click a matched object to inspect it. **Stop waiting** closes the
  report while the server may still finish its work.

## Keyboard shortcuts

Press **?** outside a text field or choose **Help → Keyboard Shortcuts**
to search all shortcuts. Function keys may require **Fn** on a Mac.

| Action | macOS | Windows / Linux |
| --- | --- | --- |
| Find an action | ⇧⌘P | Ctrl+Shift+P |
| Search the explorer | ⌘K | Ctrl+K |
| Toggle the explorer | ⇧⌘S | Ctrl+Shift+S |
| Rename an object or focused query tab | F2 | F2 |
| Find a property | F4 | F4 |
| Apply a draft to the session | ⌘Enter | Ctrl+Enter |
| Check model | ⇧⌘M | Ctrl+Shift+M |
| Open a DAX file | ⇧⌘O | Ctrl+Shift+O |
| Create a query tab | ⌘T | Ctrl+T |
| Next or previous query tab | Ctrl+Tab or Ctrl+Shift+Tab | Ctrl+Tab or Ctrl+Shift+Tab |
| Run selection or script | ⌘Enter | Ctrl+Enter |
| Run only the statement at the cursor | ⌥⌘Enter | Ctrl+Alt+Enter |
| Run the entire script | ⇧⌘Enter | Ctrl+Shift+Enter |

See also [Connections and sessions](../guides/connections.md) and
[Using Tomix from your agent](../guides/agents.md).
