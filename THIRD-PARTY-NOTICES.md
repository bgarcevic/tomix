# Third-Party Notices

`tomix` is licensed under the [MIT License](LICENSE). It redistributes, depends on, or derives
from the third-party components below. Each remains under its own license, reproduced or linked here
to satisfy that license's attribution requirements.

## Bundled Best Practice Analyzer rules

The bundled rule set at `src/Tomix.App/Bpa/Rules/bpa-rules.json` is **derived from the Microsoft
Analysis Services Best Practice Rules** (the standard Tabular/Power BI BPA ruleset, authored and
maintained primarily by Michael Kovalsky and Microsoft).

- Source: <https://github.com/microsoft/Analysis-Services/tree/master/BestPracticeRules>
- License: MIT — Copyright (c) Microsoft Corporation.

The `tx bpa` engine and CLI are an independent implementation; see
[Tabular Editor](#tabular-editor-interoperability-no-code-used) below for the conventions it shares.

## Vendored DAX language engine

The DAX lexer, parser, and syntax classifier under `src/Tomix.Core/Dax/Engine/` are **used and
adapted from the SQLBI Whiteboard DAX engine**, used under the MIT License.

- License: MIT — Copyright (c) 2026 SQLBI Corp.

  > Permission is hereby granted, free of charge, to any person obtaining a copy of this software
  > and associated documentation files (the "Software"), to deal in the Software without
  > restriction, including without limitation the rights to use, copy, modify, merge, publish,
  > distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
  > Software is furnished to do so, subject to the following conditions:
  >
  > The above copyright notice and this permission notice shall be included in all copies or
  > substantial portions of the Software.
  >
  > THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING
  > BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
  > NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
  > DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
  > OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

The files carry the copyright header and are adapted to this repository (namespaces, the doubled
closing-bracket escape in the lexer's bracket scan, and comment rewording). The `Tomix.Core.Dax`
facade, the offline `DaxSyntaxCheck` analyzer, and the offline DAX formatter that powers
`tx format` (`DaxCodeFormatter`/`DaxPrinter`/`Doc`) are tomix code built on that engine.

## Bundled Power Query (M) engine

`src/Tomix.App/Format/M/powerquery-engine.js` is generated from `engines/powerquery` and embedded in
`Tomix.App`. It bundles the npm packages below, each under the MIT License; their notices are
also appended to the bundle itself.

| Package | Version | License | Copyright / Project |
|---------|---------|---------|---------------------|
| @microsoft/powerquery-parser | 2.0.0 | MIT | Copyright (c) Microsoft Corporation — <https://github.com/microsoft/powerquery-parser> |
| @microsoft/powerquery-formatter | 1.0.1 | MIT | Copyright (c) Microsoft Corporation — <https://github.com/microsoft/powerquery-formatter> |

The parser's other two dependencies, `grapheme-splitter` (MIT, Copyright (c) 2015 Orlin Georgiev)
and `performance-now` (MIT, Copyright (c) 2013 Braveg1rl), are replaced at build time by small shims
written for tomix, so no code from either ships. The bundling tool `esbuild` (MIT) is build-time
only and is not redistributed.

## Tabular Editor (interoperability; no code used)

`tomix` is not affiliated with, endorsed by, or sponsored by Tabular Editor ApS. "Tabular
Editor" is used in this repository only to describe compatibility and prior art.

**No Tabular Editor source code, binaries, or other files are used, included, or redistributed**,
and none of its packages is a dependency. This covers Tabular Editor 2 (open source, MIT License,
Copyright (c) Tabular Editor ApS, <https://github.com/TabularEditor/TabularEditor>) and Tabular
Editor 3 (proprietary).

`tx` reads and writes these conventions so that models and rule files shared with Tabular Editor
users keep working:

- the `BestPracticeAnalyzer`, `BestPracticeAnalyzer_IgnoreRules`, and related model annotations;
- the Best Practice Analyzer rule JSON schema and its dynamic-LINQ rule expression dialect (evaluated
  with `System.Linq.Dynamic.Core`).

Some features follow techniques described in Tabular Editor 2's public, MIT-licensed source and
documentation. Each is an independent implementation:

- rewriting DAX references on rename by splicing exact token spans, so formatting and comments are
  preserved (`src/Tomix.App/Mutations/RenameFixup.cs`, `src/Tomix.App/Dax/DaxReferenceExtractor.cs`),
  built on the SQLBI DAX lexer above;
- expanding transitive dependencies with a visited set so each object is expanded once
  (`src/Tomix.App/Deps/DependencyGraph.cs`);
- the list of DAX-bearing object properties scanned for dependencies
  (`src/Tomix.App/Dax/DaxExpressions.cs`), which follows the Analysis Services Tabular Object
  Model.

Code comments that name Tabular Editor types or methods only credit the source of an idea.

## Desktop workflow references

The model explorer and property editor draw on publicly documented
[Tabular Editor explorer](https://docs.tabulareditor.com/en/features/views/tom-explorer-view.html)
and [property editing](https://docs.tabulareditor.com/en/how-tos/edit-properties.html) workflows.
The query workspace draws on the DAX Studio documentation for
[query building](https://daxstudio.org/docs/features/query-builder/),
[query-scoped measures](https://daxstudio.org/docs/features/define-measure/),
[model metrics](https://daxstudio.org/docs/features/model-metrics/) and
[server timings](https://daxstudio.org/docs/features/traces/server-timings-trace/).

Additional design references include [Linear's visual hierarchy](https://linear.app/now/how-we-redesigned-the-linear-ui),
[VS Code's preview tabs](https://code.visualstudio.com/docs/editing/getting-started/userinterface),
[Raycast's action panel](https://manual.raycast.com/action-panel) and
[DataGrip's query result comparison](https://www.jetbrains.com/help/datagrip/viewing-query-results.html).

These desktop features are Tomix implementations. They use Tomix's own session
protocol, DAX tools and provider adapters. No source files, binaries, icons or
other assets from these applications were imported for these features.
[DAX Studio](https://daxstudio.org/docs/license/) has its own Microsoft Reciprocal
License. Tomix is an independent project with no affiliation to DAX Studio.

## NuGet dependencies (redistributed)

| Package | Version | License | Copyright / Project |
|---------|---------|---------|---------------------|
| System.Linq.Dynamic.Core | 1.8.1 | Apache-2.0 | Copyright (c) ZZZ Projects / Stef Heyenrath — <https://github.com/zzzprojects/System.Linq.Dynamic.Core> |
| Dax.Metadata / Dax.Model.Extractor / Dax.ViewModel / Dax.ViewVpaExport / Dax.Vpax (VertiPaq-Analyzer) | 1.13.0 | MIT | Copyright (c) 2019 SQLBI — <https://github.com/sql-bi/VertiPaq-Analyzer> |
| Dax.Vpax.Obfuscator | 1.2.1 | MIT | SQLBI — <https://github.com/sql-bi/Vpax-Obfuscator> |
| Dax.Vpax.Obfuscator.Common | 1.0.3 | MIT | Copyright (c) 2024 SQLBI |
| Microsoft.AnalysisServices (TOM) | 19.120.4 | [Microsoft Software License Terms](https://go.microsoft.com/fwlink/?linkid=852989) | Copyright (c) Microsoft Corporation — <https://www.nuget.org/packages/Microsoft.AnalysisServices> |
| Microsoft.AnalysisServices.AdomdClient | 19.120.4 | [Microsoft Software License Terms](https://go.microsoft.com/fwlink/?linkid=852895) | Copyright (c) Microsoft Corporation — <https://www.nuget.org/packages/Microsoft.AnalysisServices.AdomdClient> |
| Spectre.Console / Spectre.Console.Ansi | 0.57.2 | MIT | Copyright (c) Patrik Svensson, Phil Scott, Nils Andresen, Cédric Luthi — <https://github.com/spectreconsole/spectre.console> |
| System.CommandLine | 3.0.1 | MIT | Copyright (c) .NET Foundation — <https://github.com/dotnet/command-line-api> |
| Microsoft.Identity.Client (MSAL) | 4.94.0 | MIT | Copyright (c) Microsoft Corporation — <https://github.com/AzureAD/microsoft-authentication-library-for-dotnet> |
| Microsoft.Identity.Client.Extensions.Msal | 4.94.0 | MIT | Copyright (c) Microsoft Corporation — (same project as above) |
| Microsoft.Identity.Client.Broker | 4.83.3 | MIT | Copyright (c) Microsoft Corporation |
| Microsoft.Identity.Client.NativeInterop | 0.20.4 | MIT | Copyright (c) Microsoft Corporation |
| Microsoft.IdentityModel.Abstractions | 8.14.0 | MIT | Copyright (c) Microsoft Corporation |
| Newtonsoft.Json | 13.0.3 | MIT | Copyright (c) 2008 James Newton-King |
| System.IO.Packaging | 8.0.1 | MIT | Copyright (c) Microsoft Corporation |
| System.CodeDom / System.Management / System.Security.Cryptography.ProtectedData | 11.0.1 | MIT | Copyright (c) Microsoft Corporation — <https://github.com/dotnet/runtime> |
| Jint | 4.18.2 | BSD-2-Clause | Copyright (c) 2013, Sebastien Ros — <https://github.com/sebastienros/jint> |
| Antlr4.Runtime.Standard | 4.13.1 | [BSD-3-Clause](licenses/ANTLR.txt) | Copyright (c) 2012–2020 The ANTLR Project — [upstream license](https://github.com/antlr/antlr4/blob/4.13.1/LICENSE.txt) |
| Acornima (Jint dependency) | 1.9.1 | BSD-3-Clause | Copyright (c) Adam Simon — <https://github.com/adams85/acornima> |

The MIT terms reproduced above apply to each MIT component with its respective
copyright notice. The desktop distribution also includes the .NET and ASP.NET
Core runtime packs under their own MIT licenses. The versions and packaged
license files are in `licenses/NuGet` beside this document.

`MinVer` (build-time only, not redistributed) and the test-only packages (`xunit`,
`Microsoft.NET.Test.Sdk`, `coverlet.collector`) are not shipped in released artifacts and are
omitted here.

### Apache-2.0 components

The [Apache License 2.0](licenses/Apache-2.0.txt) applies to `System.Linq.Dynamic.Core`.
The original text is available from the [Apache Software Foundation](https://www.apache.org/licenses/LICENSE-2.0.txt).

### BSD components

`Jint` runs the bundled Power Query (M) engine in-process. It and its parser dependency `Acornima`
are redistributed in binary form under the following licenses.

**Jint**: BSD 2-Clause License

```text
Copyright (c) 2013, Sebastien Ros
All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted
provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions
   and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice, this list of
   conditions and the following disclaimer in the documentation and/or other materials provided
   with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR
IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR
CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER
IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT
OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

**Acornima**: BSD 3-Clause License

```text
Copyright (c) Adam Simon. All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted
provided that the following conditions are met:

* Redistributions of source code must retain the above copyright notice, this list of conditions
  and the following disclaimer.

* Redistributions in binary form must reproduce the above copyright notice, this list of
  conditions and the following disclaimer in the documentation and/or other materials provided
  with the distribution.

* Neither the name of Acornima nor the names of its contributors may be used to endorse or
  promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR
IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR
CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER
IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT
OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

---

## Desktop editor

Use **Help → Show Third-Party Notices** to locate this file. `licenses/Web.md`
contains the notices for React, React DOM, Scheduler, Lucide, Monaco and
react-resizable-panels. `licenses/Monaco-ThirdPartyNotices.txt` contains Monaco's
upstream third-party notices. Electron's license and Chromium's notices are in
`electron-notices` on macOS and alongside the executable on Windows and Linux.

The desktop editor uses [Monaco Editor](https://github.com/microsoft/monaco-editor) under the MIT
License. Its bundled [Codicons](https://github.com/microsoft/vscode-codicons) icon font is by
Microsoft and contributors and is distributed unmodified under the
[Creative Commons Attribution 4.0 International License](https://creativecommons.org/licenses/by/4.0/).

The editor uses [react-resizable-panels](https://github.com/bvaughn/react-resizable-panels) for workspace splitters.

```text
The MIT License (MIT)

Copyright (c) 2018 Brian Vaughn

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

If you believe an attribution is missing or incorrect, please open an issue.
