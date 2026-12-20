import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { commands, ExtensionContext, LogOutputChannel, window, workspace } from 'vscode';
import {
  LanguageClient,
  LanguageClientOptions,
  ServerOptions,
  TransportKind,
} from 'vscode-languageclient/node';
import { installServer, installedServerPath, openServerSettings } from './serverInstaller';
import {
  hasCoreLibNextTo,
  installToolchain,
  libraryPathEnvironment,
  resolveToolchain,
  TOOLCHAIN_ENV_VARS,
  Toolchain,
} from './toolchain';

const LANGUAGE_ID = 'shardscript';
const CLIENT_ID = 'shardscript-lsp';
const CLIENT_NAME = 'ShardScript Language Server';

let client: LanguageClient | undefined;
let output: LogOutputChannel | undefined;
let extensionContext: ExtensionContext | undefined;

function isExecutableFile(candidate: string): boolean {
  try {
    if (!fs.statSync(candidate).isFile()) {
      return false;
    }
    if (process.platform !== 'win32') {
      fs.accessSync(candidate, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function envVar(name: string): string | undefined {
  if (process.platform !== 'win32') {
    const val = process.env[name];
    return val && val.length > 0 ? val : undefined;
  }

  const target = name.toLowerCase();
  for (const [key, val] of Object.entries(process.env)) {
    if (key.toLowerCase() === target && val && val.length > 0) {
      return val;
    }
  }
  return undefined;
}

function expandHome(filePath: string): string {
  if (filePath === '~') {
    return os.homedir();
  }
  if (filePath.startsWith('~/') || filePath.startsWith('~\\')) {
    return path.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

function pathBinaryNames(): readonly string[] {
  if (process.platform === 'win32') {
    return ['ss-lsp.exe', 'ss-lsp', 'shardscript-lsp.exe', 'shardscript-lsp'];
  }
  return ['ss-lsp', 'shardscript-lsp'];
}

function searchPath(names: readonly string[]): string | undefined {
  const pathEnv = envVar('PATH') ?? '';
  const entries = pathEnv.split(path.delimiter);

  for (const dir of entries) {
    if (!dir) {
      continue;
    }

    for (const name of names) {
      const candidate = path.join(dir, name);

      if (isExecutableFile(candidate)) {
        return candidate;
      }
    }
  }

  return undefined;
}

function pushCandidates(
  candidates: string[],
  seen: Set<string>,
  dir: string,
  names: readonly string[],
): void {
  if (!dir) {
    return;
  }

  for (const name of names) {
    const candidate = path.join(dir, name);
    if (!seen.has(candidate)) {
      seen.add(candidate);
      candidates.push(candidate);
    }
  }
}

function knownBinaryCandidates(): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();

  if (process.platform === 'win32') {
    const dedicatedExes = ['ss-lsp.exe', 'shardscript-lsp.exe', 'lsp.exe'] as const;
    const sharedExes = ['ss-lsp.exe', 'shardscript-lsp.exe'] as const;

    const localAppData = envVar('LOCALAPPDATA');
    if (localAppData) {
      pushCandidates(candidates, seen, path.join(localAppData, 'ShardScript', 'bin'), dedicatedExes);
      pushCandidates(candidates, seen, path.join(localAppData, 'ShardScript'), dedicatedExes);
      pushCandidates(
        candidates,
        seen,
        path.join(localAppData, 'Programs', 'ShardScript', 'bin'),
        dedicatedExes,
      );
      pushCandidates(
        candidates,
        seen,
        path.join(localAppData, 'Programs', 'ShardScript'),
        dedicatedExes,
      );
    }

    const userProfile = envVar('USERPROFILE') ?? os.homedir();
    if (userProfile) {
      pushCandidates(candidates, seen, path.join(userProfile, '.shardscript', 'bin'), dedicatedExes);
      pushCandidates(candidates, seen, path.join(userProfile, '.shardscript'), dedicatedExes);
      pushCandidates(candidates, seen, path.join(userProfile, '.local', 'bin'), sharedExes);
      pushCandidates(candidates, seen, path.join(userProfile, 'bin'), sharedExes);
      pushCandidates(candidates, seen, path.join(userProfile, 'scoop', 'shims'), sharedExes);
    }

    const programFiles = envVar('ProgramFiles') ?? 'C:\\Program Files';
    pushCandidates(candidates, seen, path.join(programFiles, 'ShardScript', 'bin'), dedicatedExes);
    pushCandidates(candidates, seen, path.join(programFiles, 'ShardScript'), dedicatedExes);

    const programFilesX86 = envVar('ProgramFiles(x86)') ?? 'C:\\Program Files (x86)';
    pushCandidates(
      candidates,
      seen,
      path.join(programFilesX86, 'ShardScript', 'bin'),
      dedicatedExes,
    );
    pushCandidates(candidates, seen, path.join(programFilesX86, 'ShardScript'), dedicatedExes);

    const programData = envVar('ProgramData') ?? 'C:\\ProgramData';
    pushCandidates(candidates, seen, path.join(programData, 'ShardScript', 'bin'), dedicatedExes);
    pushCandidates(candidates, seen, path.join(programData, 'ShardScript'), dedicatedExes);
    pushCandidates(candidates, seen, path.join(programData, 'chocolatey', 'bin'), sharedExes);
  } else {
    const dedicatedExes = ['ss-lsp', 'shardscript-lsp', 'lsp'] as const;
    const sharedExes = ['ss-lsp', 'shardscript-lsp'] as const;

    const home = envVar('HOME') ?? os.homedir();
    if (home) {
      pushCandidates(candidates, seen, path.join(home, '.shardscript', 'bin'), dedicatedExes);
      pushCandidates(candidates, seen, path.join(home, '.shardscript'), dedicatedExes);
      pushCandidates(candidates, seen, path.join(home, '.local', 'bin'), sharedExes);
      pushCandidates(candidates, seen, path.join(home, 'bin'), sharedExes);
    }

    const xdgDataHome = envVar('XDG_DATA_HOME');
    if (xdgDataHome) {
      pushCandidates(candidates, seen, path.join(xdgDataHome, 'shardscript', 'bin'), dedicatedExes);
    } else if (home) {
      pushCandidates(
        candidates,
        seen,
        path.join(home, '.local', 'share', 'shardscript', 'bin'),
        dedicatedExes,
      );
    }

    pushCandidates(candidates, seen, '/usr/local/bin', sharedExes);
    pushCandidates(candidates, seen, '/usr/bin', sharedExes);
    pushCandidates(candidates, seen, '/opt/shardscript/bin', dedicatedExes);
    pushCandidates(candidates, seen, '/opt/shardscript', dedicatedExes);
    pushCandidates(candidates, seen, '/usr/local/share/shardscript/bin', dedicatedExes);

    if (process.platform === 'linux') {
      pushCandidates(candidates, seen, '/snap/bin', sharedExes);
    } else if (process.platform === 'darwin') {
      pushCandidates(candidates, seen, '/opt/homebrew/bin', sharedExes);
      pushCandidates(candidates, seen, '/opt/homebrew/opt/shardscript/bin', dedicatedExes);
      pushCandidates(candidates, seen, '/usr/local/opt/shardscript/bin', dedicatedExes);
    }
  }

  return candidates;
}

function resolveServerPath(): string | undefined {
  const configured = workspace.getConfiguration('shardscript').get<string>('server.path', '').trim();

  if (configured) {
    return expandHome(configured);
  }

  if (extensionContext) {
    const installed = installedServerPath(extensionContext);
    if (installed) {
      return installed;
    }
  }

  const onPath = searchPath(pathBinaryNames());

  if (onPath) {
    return onPath;
  }

  for (const candidate of knownBinaryCandidates()) {
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }

  return undefined;
}

/**
 * The ShardScript server only speaks LSP once it is told which transport to
 * use, so `--stdio` is appended unless one is already configured.
 */
function serverArguments(): string[] {
  const args = [...workspace.getConfiguration('shardscript').get<string[]>('server.args', [])];
  const hasTransport = args.some(
    (arg) => arg === '--stdio' || arg === '--port' || arg.startsWith('--port='),
  );

  if (!hasTransport) {
    args.push('--stdio');
  }

  return args;
}

function createClient(command: string, toolchain: Toolchain): LanguageClient {
  const serverOptions: ServerOptions = {
    command,
    args: serverArguments(),
    transport: TransportKind.stdio,
    options: hasCoreLibNextTo(command) ? undefined : { env: libraryPathEnvironment(toolchain) },
  };

  const clientOptions: LanguageClientOptions = {
    documentSelector: [{ scheme: 'file', language: LANGUAGE_ID }],
    synchronize: {
      fileEvents: workspace.createFileSystemWatcher('**/*.shard'),
    },
    outputChannel: output,
  };

  return new LanguageClient(CLIENT_ID, CLIENT_NAME, serverOptions, clientOptions);
}

async function promptForInstall(missing: string): Promise<void> {
  const context = extensionContext;
  if (!context) {
    return;
  }

  if (context.globalState.get<boolean>('install.promptSuppressed')) {
    return;
  }

  const choice = await window.showWarningMessage(
    `ShardScript: the ${missing} is required. Download and install it from the latest release now?`,
    'Install',
    'Open Settings',
    "Don't Show Again",
  );

  if (choice === 'Install') {
    await installAndRelaunch();
  } else if (choice === 'Open Settings') {
    await openServerSettings();
  } else if (choice === "Don't Show Again") {
    await context.globalState.update('install.promptSuppressed', true);
  }
}

async function installAndRelaunch(): Promise<void> {
  const context = extensionContext;
  if (!context) {
    return;
  }

  try {
    if (!resolveToolchain(context)) {
      await installToolchain(context, output);
    }
    if (!resolveServerPath()) {
      await installServer(context, output);
    }

    await context.globalState.update('install.promptSuppressed', false);
    await client?.stop();
    client = undefined;
    await launch();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    output?.appendLine(`Failed to install ShardScript components: ${message}`);
    const action = await window.showErrorMessage(
      `ShardScript: installation failed: ${message}`,
      'Open Settings',
    );
    if (action === 'Open Settings') {
      await openServerSettings();
    }
  }
}

function quoteShell(value: string): string {
  if (process.platform === 'win32') {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return `'${value.replace(/'/g, "'\\''")}'`;
}

async function runFile(): Promise<void> {
  const context = extensionContext;
  const editor = window.activeTextEditor;

  if (!context || !editor || editor.document.languageId !== LANGUAGE_ID) {
    void window.showErrorMessage('ShardScript: open a ShardScript file to run it.');
    return;
  }

  if (editor.document.isUntitled) {
    void window.showErrorMessage('ShardScript: save the file before running it.');
    return;
  }

  let toolchain = resolveToolchain(context);
  if (!toolchain) {
    const choice = await window.showWarningMessage(
      'ShardScript: the toolchain with the interpreter is required to run scripts.',
      'Install',
      'Open Settings',
    );

    if (choice === 'Open Settings') {
      await openServerSettings();
      return;
    }
    if (choice !== 'Install') {
      return;
    }

    try {
      toolchain = await installToolchain(context, output);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      output?.appendLine(`Failed to install the ShardScript toolchain: ${message}`);
      void window.showErrorMessage(`ShardScript: failed to install the toolchain: ${message}`);
      return;
    }
  }

  await editor.document.save();
  const file = editor.document.uri.fsPath;
  const terminal = window.createTerminal({
    name: 'ShardScript',
    cwd: path.dirname(file),
  });
  terminal.show();
  terminal.sendText(`${quoteShell(toolchain.interpreter)} ${quoteShell(file)}`);
}

async function launch(): Promise<void> {
  const context = extensionContext;
  const command = resolveServerPath();
  const toolchain = context ? resolveToolchain(context) : undefined;

  if (!command || !toolchain) {
    const missing = [
      !command ? 'language server' : undefined,
      !toolchain ? 'toolchain' : undefined,
    ]
      .filter((part): part is string => Boolean(part))
      .join(' and ');

    output?.appendLine(
      `ShardScript is missing the ${missing}. Set "shardscript.server.path", set one of ${TOOLCHAIN_ENV_VARS.join(', ')}, or run "ShardScript: Download & Install".`,
    );
    void promptForInstall(missing);
    return;
  }

  client = createClient(command, toolchain);

  try {
    await client.start();
    output?.appendLine(`ShardScript language server started: ${command}`);
  } catch (error) {
    output?.appendLine(`Failed to start the ShardScript language server: ${String(error)}`);
    void window.showErrorMessage(
      `ShardScript: failed to start the language server. See the "${CLIENT_NAME}" output channel for details.`,
    );
  }
}

export async function activate(context: ExtensionContext): Promise<void> {
  extensionContext = context;
  output = window.createOutputChannel(CLIENT_NAME, { log: true });
  context.subscriptions.push(output);

  context.subscriptions.push(
    commands.registerCommand('shardscript.restartServer', async () => {
      await client?.stop();
      client = undefined;
      await launch();
    }),
    commands.registerCommand('shardscript.install', async () => {
      await installAndRelaunch();
    }),
    commands.registerCommand('shardscript.runFile', async () => {
      await runFile();
    }),
    commands.registerCommand('shardscript.openServerSettings', async () => {
      await openServerSettings();
    }),
  );

  await launch();
}

export function deactivate(): Thenable<void> | undefined {
  return client?.stop();
}
