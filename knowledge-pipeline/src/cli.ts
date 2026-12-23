import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildKnowledgePack } from './builder.ts';

interface CliArgs {
  seedDir: string;
  outDbPath: string;
  manifestPath?: string;
  packVersion: string;
  patchVersion: string;
  downloadUrl?: string;
  fetchWiki: boolean;
}

function parseArgs(argv: string[], pipelineRoot: string): CliArgs {
  const args: CliArgs = {
    seedDir: path.join(pipelineRoot, 'seed'),
    outDbPath: path.resolve(pipelineRoot, '../src-tauri/resources/knowledge-seed.sqlite'),
    packVersion: '0.1.0-seed',
    patchVersion: '0.2.0',
    fetchWiki: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const nextValue = (): string => {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        throw new Error(`Missing value for flag ${flag}`);
      }
      i += 1;
      return value;
    };

    switch (flag) {
      case '--seed-dir':
        args.seedDir = path.resolve(nextValue());
        break;
      case '--out':
        args.outDbPath = path.resolve(nextValue());
        break;
      case '--manifest':
        args.manifestPath = path.resolve(nextValue());
        break;
      case '--pack-version':
        args.packVersion = nextValue();
        break;
      case '--patch-version':
        args.patchVersion = nextValue();
        break;
      case '--download-url':
        args.downloadUrl = nextValue();
        break;
      case '--fetch-wiki':
        args.fetchWiki = true;
        break;
      default:
        throw new Error(`Unknown CLI argument: ${flag}`);
    }
  }

  return args;
}

async function main(): Promise<void> {
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  const pipelineRoot = path.resolve(thisDir, '..');
  const args = parseArgs(process.argv.slice(2), pipelineRoot);

  const result = await buildKnowledgePack({
    seedDir: args.seedDir,
    outDbPath: args.outDbPath,
    manifestPath: args.manifestPath,
    packVersion: args.packVersion,
    patchVersion: args.patchVersion,
    downloadUrl: args.downloadUrl,
    fetchWiki: args.fetchWiki,
  });

  process.stdout.write(
    `${JSON.stringify({ outDbPath: args.outDbPath, manifestPath: args.manifestPath ?? null, ...result }, null, 2)}\n`,
  );
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`knowledge-pipeline error: ${message}\n`);
  process.exitCode = 1;
});
