import { execFile } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as path from 'path';
import { URL } from 'url';
import {
  CancellationToken,
  commands,
  ExtensionContext,
  LogOutputChannel,
  ProgressLocation,
  window,
} from 'vscode';

/**
 * The `latest` release path resolves the asset name at download time, so the
 * server archives use stable, tag-less names.
 */
const SERVER_RELEASE_BASE_URL =
  'https://github.com/shardscript-lang/shardscript-lsp/releases/latest/download';

const SERVER_INSTALL_DIR_NAME = 'server';
const DOWNLOAD_DIR_NAME = 'downloads';
const INSTALLED_PATH_KEY = 'server.installedPath';

type ArchiveKind = 'zip' | 'tar.gz';

interface ReleaseAsset {
  file: string;
  kind: ArchiveKind;
}

function binaryNames(): readonly string[] {
  return process.platform === 'win32'
    ? ['ss-lsp.exe', 'shardscript-lsp.exe', 'lsp.exe']
    : ['ss-lsp', 'shardscript-lsp', 'lsp'];
}

function releaseAsset(): ReleaseAsset | undefined {
  switch (`${process.platform}-${process.arch}`) {
    case 'win32-x64':
      return { file: 'shardscript-lsp-win-x64-release.zip', kind: 'zip' };
    case 'linux-x64':
      return { file: 'shardscript-lsp-linux-x64-release.zip', kind: 'zip' };
    case 'linux-arm64':
      return { file: 'shardscript-lsp-linux-arm64-release.zip', kind: 'zip' };
    case 'darwin-x64':
      return { file: 'shardscript-lsp-darwin-x64-release.zip', kind: 'zip' };
    case 'darwin-arm64':
      return { file: 'shardscript-lsp-darwin-arm64-release.zip', kind: 'zip' };
    default:
      return undefined;
  }
}

export function isExecutableFile(candidate: string): boolean {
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

export function makeExecutable(file: string): void {
  if (process.platform === 'win32') {
    return;
  }
  try {
    fs.chmodSync(file, 0o755);
  } catch {
    // Leave the file as-is; isExecutableFile will report the failure.
  }
}

export function findBinary(root: string, names: readonly string[]): string | undefined {
  const wanted = new Set(names);
  const stack = [root];

  while (stack.length > 0) {
    const dir = stack.pop();
    if (!dir) {
      continue;
    }

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && wanted.has(entry.name)) {
        return full;
      }
    }
  }

  return undefined;
}

/**
 * Returns the language server previously installed by this extension, if any.
 */
export function installedServerPath(context: ExtensionContext): string | undefined {
  const stored = context.globalState.get<string>(INSTALLED_PATH_KEY);
  if (stored && isExecutableFile(stored)) {
    return stored;
  }

  const root = path.join(context.globalStorageUri.fsPath, SERVER_INSTALL_DIR_NAME);
  const found = findBinary(root, binaryNames());
  if (!found) {
    return undefined;
  }

  makeExecutable(found);
  if (!isExecutableFile(found)) {
    return undefined;
  }

  void context.globalState.update(INSTALLED_PATH_KEY, found);
  return found;
}

export async function openServerSettings(): Promise<void> {
  await commands.executeCommand('workbench.action.openSettings', 'shardscript.server.path');
}

export function download(
  url: string,
  destination: string,
  token: CancellationToken,
  onProgress: (fraction: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = (current: string, redirects: number): void => {
      let parsed: URL;
      try {
        parsed = new URL(current);
      } catch (error) {
        reject(error);
        return;
      }

      const client = parsed.protocol === 'http:' ? http : https;
      const req = client.get(
        parsed,
        { headers: { 'User-Agent': 'shardscript-vscode-extension' } },
        (res) => {
          const status = res.statusCode ?? 0;
          const location = res.headers.location;

          if (status >= 300 && status < 400 && location) {
            res.resume();
            if (redirects >= 5) {
              reject(new Error('too many redirects'));
              return;
            }
            request(new URL(location, current).toString(), redirects + 1);
            return;
          }

          if (status !== 200) {
            res.resume();
            reject(new Error(`download failed with HTTP ${status}`));
            return;
          }

          const total = Number(res.headers['content-length'] ?? 0);
          let received = 0;
          const output = fs.createWriteStream(destination);

          res.on('data', (chunk: Buffer) => {
            received += chunk.length;
            if (total > 0) {
              onProgress(Math.min(1, received / total));
            }
          });
          res.on('error', reject);
          output.on('error', reject);
          output.on('finish', () => output.close(() => resolve()));
          res.pipe(output);
        },
      );

      req.on('error', reject);
      const cancellation = token.onCancellationRequested(() => {
        req.destroy(new Error('download cancelled'));
      });
      req.on('close', () => cancellation.dispose());
    };

    request(url, 0);
  });
}

export function fetchText(url: string, token?: CancellationToken): Promise<string> {
  return new Promise((resolve, reject) => {
    const request = (current: string, redirects: number): void => {
      let parsed: URL;
      try {
        parsed = new URL(current);
      } catch (error) {
        reject(error);
        return;
      }

      const client = parsed.protocol === 'http:' ? http : https;
      const req = client.get(
        parsed,
        {
          headers: {
            'User-Agent': 'shardscript-vscode-extension',
            Accept: 'application/vnd.github+json',
          },
        },
        (res) => {
          const status = res.statusCode ?? 0;
          const location = res.headers.location;

          if (status >= 300 && status < 400 && location) {
            res.resume();
            if (redirects >= 5) {
              reject(new Error('too many redirects'));
              return;
            }
            request(new URL(location, current).toString(), redirects + 1);
            return;
          }

          if (status !== 200) {
            res.resume();
            reject(new Error(`request failed with HTTP ${status}`));
            return;
          }

          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
          res.on('error', reject);
        },
      );

      req.on('error', reject);
      if (token) {
        const cancellation = token.onCancellationRequested(() => {
          req.destroy(new Error('request cancelled'));
        });
        req.on('close', () => cancellation.dispose());
      }
    };

    request(url, 0);
  });
}

function run(command: string, args: readonly string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { windowsHide: true }, (error, _stdout, stderr) => {
      if (!error) {
        resolve();
        return;
      }
      const detail = stderr.trim();
      reject(new Error(`${command} failed: ${detail || error.message}`));
    });
  });
}

function powershellQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export async function extractArchive(
  archive: string,
  kind: ArchiveKind,
  destination: string,
): Promise<void> {
  await fs.promises.mkdir(destination, { recursive: true });

  if (kind === 'zip') {
    if (process.platform === 'win32') {
      await run('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Expand-Archive -LiteralPath ${powershellQuote(archive)} -DestinationPath ${powershellQuote(destination)} -Force`,
      ]);
      return;
    }

    try {
      await run('unzip', ['-o', archive, '-d', destination]);
      return;
    } catch (unzipError) {
      try {
        await run('python3', ['-m', 'zipfile', '-e', archive, destination]);
        return;
      } catch {
        throw unzipError;
      }
    }
  }

  await run('tar', ['-xzf', archive, '-C', destination]);
}

/**
 * Downloads the release archive for the current platform and extracts it into
 * the extension's global storage. Returns the path to the server binary.
 */
export async function installServer(
  context: ExtensionContext,
  output?: LogOutputChannel,
): Promise<string> {
  const asset = releaseAsset();
  if (!asset) {
    throw new Error(
      `no prebuilt ShardScript language server is available for ${process.platform}/${process.arch}`,
    );
  }

  const url = `${SERVER_RELEASE_BASE_URL.replace(/\/+$/, '')}/${asset.file}`;
  const storage = context.globalStorageUri.fsPath;
  const installRoot = path.join(storage, SERVER_INSTALL_DIR_NAME);
  const downloadDir = path.join(storage, DOWNLOAD_DIR_NAME);
  const archivePath = path.join(downloadDir, asset.file);

  await fs.promises.mkdir(downloadDir, { recursive: true });
  await fs.promises.rm(installRoot, { recursive: true, force: true });
  await fs.promises.mkdir(installRoot, { recursive: true });

  output?.appendLine(`Downloading ShardScript language server: ${url}`);

  await window.withProgress(
    {
      location: ProgressLocation.Notification,
      title: 'Downloading ShardScript language server',
      cancellable: true,
    },
    async (progress, token) => {
      let lastFraction = 0;
      await download(url, archivePath, token, (fraction) => {
        const delta = Math.max(0, fraction - lastFraction);
        lastFraction = fraction;
        progress.report({
          message: `${Math.round(fraction * 100)}%`,
          increment: delta * 100,
        });
      });

      if (token.isCancellationRequested) {
        throw new Error('download cancelled');
      }

      progress.report({ message: 'Extracting…' });
      await extractArchive(archivePath, asset.kind, installRoot);
    },
  );

  const binary = findBinary(installRoot, binaryNames());
  if (!binary) {
    throw new Error('the downloaded archive did not contain a language server binary');
  }

  makeExecutable(binary);
  if (!isExecutableFile(binary)) {
    throw new Error(`the downloaded server is not executable: ${binary}`);
  }

  await context.globalState.update(INSTALLED_PATH_KEY, binary);
  output?.appendLine(`Installed ShardScript language server: ${binary}`);
  return binary;
}