# ShardScript for Visual Studio Code

Language support for **ShardScript** (`.shard`) in Visual Studio Code. Syntax
highlighting is provided by a TextMate grammar, and everything semantic comes
from the ShardScript language server over LSP.

## Features

- **Syntax highlighting** — keywords, types, generics, qualified names, numeric
  literals (including volume suffixes) and operators.
- **Semantic tokens** — richer coloring from the language server.
- **Diagnostics** — parse and semantic errors as you type.
- **Hover** — signatures, parameter lists, docstrings, and the evaluated value of
  numeric literals written with a volume suffix (`1KB`) or base prefix (`0xFF`).
- **Completion** and **signature help**.
- **Navigation** — go to definition / declaration / type definition /
  implementation, find references, document highlights.
- **Rename** with `prepareRename`.
- **Document & workspace symbols**, breadcrumbs and the outline view.
- **Folding**, **formatting** and **inlay hints**.

## Grammar

Syntax highlighting comes from the shared
[shardscript-textmate](https://github.com/shardscript-lang/shardscript-textmate)
grammar. `syntaxes/shardscript.tmLanguage.json` and `language-configuration.json`
are synced from that repository by
`.github/workflows/sync-textmate.yml`; edit the source there, not here.

## Requirements

The extension needs two components:

1. The **ShardScript language server** (`ss-lsp` / `lsp`), from the
   [shardscript-lsp](https://github.com/shardscript-lang/shardscript-lsp)
   releases.
2. The **ShardScript toolchain** (interpreter, `libShardScript`, and framework
   libraries), from the
   [ShardScript](https://github.com/shardscript-lang/ShardScript) releases.

The server links dynamically against `libShardScript`, so the toolchain is
required even if you already have a server binary. If the toolchain is already
installed elsewhere, point one of `SHARDSCRIPT`, `SSPATH`, `SHARDSCRIPTPATH`, or
`SHARDSCRIPT_PATH` at its interpreter, its `bin` directory, or its root.

The extension resolves them in this order:

- **Server**: `shardscript.server.path`, the extension-managed install, `PATH`,
  then common build locations (`build/bin/lsp.exe`,
  `out/build/x64-Clang-Release/bin/lsp.exe`).
- **Toolchain**: the environment variables above, then the extension-managed
  install.

If either is missing, the extension offers to download and install both from
their latest releases. The `--stdio` transport flag is passed automatically.

## Running scripts

Press <kbd>F5</kbd> in a `.shard` file (or run **ShardScript: Run File**) to
launch the current file with the toolchain's interpreter in an integrated
terminal.

## Settings

| Setting | Description |
| --- | --- |
| `shardscript.server.path` | Absolute path to the language server executable. |
| `shardscript.server.args` | Extra arguments for the server (`--stdio` is added automatically). |

## Commands

- **ShardScript: Restart Language Server**
- **ShardScript: Download & Install Server and Toolchain**
- **ShardScript: Run File**
- **ShardScript: Configure Language Server Path**

## Development

```bash
npm install
npm run compile     # bundle src/extension.ts -> dist/extension.js
npm run watch       # rebuild on change
npm run check       # type-check only
```

Press <kbd>F5</kbd> to launch an Extension Development Host with the extension
loaded, or run `npm run package` to produce a `.vsix`.

## License

MIT. See the repository root for details.
