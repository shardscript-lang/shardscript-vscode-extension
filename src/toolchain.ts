import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ExtensionContext, LogOutputChannel, ProgressLocation, window } from 'vscode';
import {
  download,
  extractArchive,
  fetchText,
  findBinary,
  isExecutableFile,
  makeExecutable,
} from './serverInstaller';

/**
 * Environment variables that may point at an existing ShardScript toolchain.
 * The value may be the interpreter itself, its `bin` directory, or the
 * toolchain root (which contains `bin/interpreter`).
 */
export const TOOLCHAIN_ENV_VARS = [
  'SHARDSCRIPT',
  'SSPATH',
  'SHARDSCRIPTPATH',
  'SHARDSCRIPT_PATH',
] as const;

const TOOLCHAIN_INSTALL_DIR_NAME = 'toolchain';
const TOOLCHAIN_RELEASE_REPO = 'shardscript-lang/ShardScript';

export interface Toolchain {
  binDir: string;
  interpreter: string;
}

function interpreterNames(): readonly string[] {
  return process.platform === 'win32'
    ? ['shard.exe', 'shard', 'ShardScript.Interpreter.exe']
    : ['shard', 'ShardScript.Interpreter'];
}

function expandHome(value: string): string {
  if (value === '~') {
    return os.homedir();
  }
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(os.homedir(), value.slice(2));
  }
  return value;
}

function envValue(name: string): string | undefined {
  if (process.platform !== 'win32') {
    const value = process.env[name];
    return value && value.length > 0 ? value : undefined;
  }

  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(process.env)) {
    if (key.toLowerCase() === target && value && value.length > 0) {
      return value;
    }
  }
  return undefined;
}

export function toolchainFromDirectory(value: string): Toolchain | undefined {
  const expanded = expandHome(value.trim());
  if (!expanded) {
    return undefined;
  }

  const names = interpreterNames();
  const direct = path.resolve(expanded);

  if (isExecutableFile(direct) && names.includes(path.basename(direct))) {
    return { binDir: path.dirname(direct), interpreter: direct };
  }

  for (const dir of [direct, path.join(direct, 'bin')]) {
    for (const name of names) {
      const interpreter = path.join(dir, name);
      if (isExecutableFile(interpreter)) {
        return { binDir: dir, interpreter };
      }
    }
  }

  return undefined;
}

export function toolchainFromEnvironment(): Toolchain | undefined {
  for (const name of TOOLCHAIN_ENV_VARS) {
    const value = envValue(name);
    if (!value) {
      continue;
    }
    const toolchain = toolchainFromDirectory(value);
    if (toolchain) {
      return toolchain;
    }
  }
  return undefined;
}

function managedToolchain(context: ExtensionContext): Toolchain | undefined {
  const root = path.join(context.globalStorageUri.fsPath, TOOLCHAIN_INSTALL_DIR_NAME);
  const interpreter = findBinary(root, interpreterNames());
  if (!interpreter) {
    return undefined;
  }

  makeExecutable(interpreter);
  if (!isExecutableFile(interpreter)) {
    return undefined;
  }

  return { binDir: path.dirname(interpreter), interpreter };
}

export function resolveToolchain(context: ExtensionContext): Toolchain | undefined {
  return toolchainFromEnvironment() ?? managedToolchain(context);
}

export function coreLibName(): string {
  switch (process.platform) {
    case 'win32':
      return 'libShardScript.dll';
    case 'darwin':
      return 'libShardScript.dylib';
    default:
      return 'libShardScript.so';
  }
}

export function hasCoreLibNextTo(executable: string): boolean {
  try {
    return fs.existsSync(path.join(path.dirname(executable), coreLibName()));
  } catch {
    return false;
  }
}

/**
 * Returns a copy of the base environment that lets a binary find the core
 * library in the toolchain's `bin` directory.
 */
export function libraryPathEnvironment(
  toolchain: Toolchain,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  let key =
    process.platform === 'win32'
      ? 'PATH'
      : process.platform === 'darwin'
        ? 'DYLD_LIBRARY_PATH'
        : 'LD_LIBRARY_PATH';
  const separator = process.platform === 'win32' ? ';' : ':';

  if (process.platform === 'win32') {
    const existingKey = Object.keys(base).find(
      (candidate) => candidate.toLowerCase() === 'path',
    );
    if (existingKey) {
      key = existingKey;
    }
  }

  const env = { ...base };
  const existing = base[key];
  env[key] = existing ? `${toolchain.binDir}${separator}${existing}` : toolchain.binDir;
  return env;
}

interface GithubAsset {
  name: string;
  url: string;
}

interface GithubRelease {
  tag: string;
  assets: GithubAsset[];
}

async function latestRelease(): Promise<GithubRelease> {
  const text = await fetchText(
    `https://api.github.com/repos/${TOOLCHAIN_RELEASE_REPO}/releases/latest`,
  );
  const json = JSON.parse(text) as {
    tag_name?: string;
    assets?: { name?: string; browser_download_url?: string }[];
  };

  if (typeof json.tag_name !== 'string' || !Array.isArray(json.assets)) {
    throw new Error('unexpected GitHub release response');
  }

  const assets = json.assets
    .filter(
      (asset): asset is { name: string; browser_download_url: string } =>
        typeof asset.name === 'string' && typeof asset.browser_download_url === 'string',
    )
    .map((asset) => ({ name: asset.name, url: asset.browser_download_url }));

  return { tag: json.tag_name, assets };
}

interface ToolchainAsset {
  name: string;
  url: string;
  kind: 'zip' | 'tar.gz';
}

function selectToolchainAsset(assets: readonly GithubAsset[]): ToolchainAsset | undefined {
  const patterns: RegExp[] = [];

  switch (`${process.platform}-${process.arch}`) {
    case 'win32-x64':
      patterns.push(/-windows-x64-msvc\.zip$/i, /-windows-x64-itanium\.zip$/i);
      break;
    case 'linux-x64':
      patterns.push(/-linux-x64-itanium\.tar\.gz$/i, /-linux-x64-.*\.tar\.gz$/i);
      break;
    default:
      return undefined;
  }

  for (const pattern of patterns) {
    const asset = assets.find((candidate) => pattern.test(candidate.name));
    if (asset) {
      return {
        ...asset,
        kind: asset.name.endsWith('.zip') ? 'zip' : 'tar.gz',
      };
    }
  }

  return undefined;
}

export async function installToolchain(
  context: ExtensionContext,
  output?: LogOutputChannel,
): Promise<Toolchain> {
  const release = await latestRelease();
  const asset = selectToolchainAsset(release.assets);

  if (!asset) {
    throw new Error(
      `no ShardScript toolchain archive is available for ${process.platform}/${process.arch}`,
    );
  }

  const storage = context.globalStorageUri.fsPath;
  const installRoot = path.join(storage, TOOLCHAIN_INSTALL_DIR_NAME);
  const downloadDir = path.join(storage, 'downloads');
  const archivePath = path.join(downloadDir, asset.name);

  await fs.promises.mkdir(downloadDir, { recursive: true });
  await fs.promises.rm(installRoot, { recursive: true, force: true });
  await fs.promises.mkdir(installRoot, { recursive: true });

  output?.appendLine(`Downloading ShardScript toolchain ${release.tag}: ${asset.url}`);

  await window.withProgress(
    {
      location: ProgressLocation.Notification,
      title: 'Downloading ShardScript toolchain',
      cancellable: true,
    },
    async (progress, token) => {
      let lastFraction = 0;
      await download(asset.url, archivePath, token, (fraction) => {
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

  const interpreter = findBinary(installRoot, interpreterNames());
  if (!interpreter) {
    throw new Error('the downloaded toolchain did not contain the interpreter');
  }

  makeExecutable(interpreter);
  if (!isExecutableFile(interpreter)) {
    throw new Error(`the downloaded interpreter is not executable: ${interpreter}`);
  }

  if (!hasCoreLibNextTo(interpreter)) {
    throw new Error(
      `the downloaded toolchain is missing ${coreLibName()} next to ${interpreter}`,
    );
  }

  output?.appendLine(`Installed ShardScript toolchain: ${interpreter}`);
  return { binDir: path.dirname(interpreter), interpreter };
}