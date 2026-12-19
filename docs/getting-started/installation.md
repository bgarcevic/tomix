# Installation

## Standalone binary (recommended)

No runtime required. The installer downloads the right archive for your
platform, verifies its checksum, and puts `tx` on your `PATH`:

=== "Linux / macOS"

    ```sh
    curl -LsSf https://raw.githubusercontent.com/bgarcevic/tomix/main/install/install.sh | sh
    ```

=== "Windows"

    ```powershell
    powershell -ExecutionPolicy ByPass -c "irm https://raw.githubusercontent.com/bgarcevic/tomix/main/install/install.ps1 | iex"
    ```

Archives for six platforms are on the
[releases page](https://github.com/bgarcevic/tomix/releases), checksums
included, if you prefer to install manually.

## .NET tool

If you have the .NET SDK installed:

```sh
dotnet tool install -g Tomix.Cli
```

## Desktop editor

On releases that include the desktop editor, download the archive for your OS
and processor. Each contains the app and its own .NET backend. The release's
`checksums.txt` lists the SHA-256 digest for each archive. [GitHub Releases](https://github.com/bgarcevic/tomix/releases)

| Platform | x64 | Arm64 |
| --- | --- | --- |
| macOS | `tomix-desktop-osx-x64.zip` (Intel) | `tomix-desktop-osx-arm64.zip` (Apple Silicon) |
| Windows | `tomix-desktop-win-x64.zip` | `tomix-desktop-win-arm64.zip` |
| Linux | `tomix-desktop-linux-x64.tar.gz` | `tomix-desktop-linux-arm64.tar.gz` |

- **macOS** — Unzip the download, move `Tomix.app` to Applications, and open it.
- **Windows** — Extract the entire ZIP into a folder, then open `Tomix.exe` inside the extracted `Tomix` folder.
- **Linux** — Extract the archive and run `./Tomix/Tomix` in a graphical desktop session with Chromium sandbox support.

To update the desktop editor, quit the app and replace the whole bundle or
extracted folder with the new version. `tx update` updates the separately
installed CLI.

The current macOS preview uses ad hoc signing and has no Apple notarization.
Windows preview executables ship without a Tomix publisher signature.

Follow the [desktop walkthrough](desktop-editor.md) to try a measure draft,
build a DAX query and check the model.

## From source

You need the .NET 10 SDK:

```sh
git clone https://github.com/bgarcevic/tomix
cd tomix
dotnet build
./tx doctor        # .\tx.ps1 doctor on Windows
```

`./tx` wraps `dotnet run` — it always reflects your current source. To install
your build as a real global tool, run `./scripts/install-dev.sh`
(`./scripts/install-dev.ps1` on Windows).

## Verify the install

```sh
tx doctor
```

`doctor` checks that your environment is ready and is the first thing to
attach to a bug report when something seems off.

!!! note "Platform support"

    Connecting to a locally running Power BI Desktop instance (`--local`) is
    Windows-only. Everything that operates on TMDL/BIM files — including the
    full test suite — works on Linux, macOS, and Windows.

## Shell completion

```sh
tx completion bash >> ~/.bashrc          # bash
tx completion zsh                        # zsh
tx completion fish                       # fish
tx completion powershell | Invoke-Expression   # PowerShell
```
