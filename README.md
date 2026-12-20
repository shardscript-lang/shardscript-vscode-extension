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

The extension needs the **ShardScript language server** (`ss-lsp` / `lsp`),
built from the [shardscript-lsp](https://github.com/Rikitav/shardscript-lsp)
repository. The server links dynamically against `libShardScript.dll`
(`libShardScript.so` on Linux), which the build places next to `lsp.exe`:

```powershell
cmake -B build -G Ninja
ninja -C build lsp
# -> build/bin/lsp.exe (+ libShardScript.dll)
```

Keep the runtime library beside `lsp.exe` (or on `PATH` / the loader path).

The extension locates the server in this order:

1. The `shardscript.server.path` setting.
2. `ss-lsp` / `ss-lsp.exe` on `PATH`.
3. Common build locations inside the workspace
   (`build/bin/lsp.exe`, `out/build/x64-Clang-Release/bin/lsp.exe`).

The `--stdio` transport flag is passed automatically.

## Settings

| Setting | Description |
| --- | --- |
| `shardscript.server.path` | Absolute path to the language server executable. |
| `shardscript.server.args` | Extra arguments for the server (`--stdio` is added automatically). |

## Commands

- **ShardScript: Restart Language Server**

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
