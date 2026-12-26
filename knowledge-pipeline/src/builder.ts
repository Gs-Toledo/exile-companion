import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { chunkMarkdown, slugify } from './chunker.ts';
import {
  PACK_SCHEMA_SQL,
  type BuildPackOptions,
  type BuildPackResult,
  type ItemBaseInput,
  type KnowledgeChunkInput,
  type ModPoolInput,
  type PackManifest,
  type PassiveNodeInput,
  type SkillGemInput,
} from './schema.ts';
import { fetchWikiPages } from './wikiFetcher.ts';

const REPO_DOWNLOAD_BASE =
  'https://github.com/Gs-Toledo/exile-companion/releases/download/knowledge-pack-latest';

const MECHANIC_CATEGORY_BY_FILE: Record<string, string> = {
  'poe2-vs-poe1-differences.md': 'mechanic',
  'spirit-and-gems.md': 'skill',
  'defenses-and-ailments.md': 'mechanic',
  'crafting-fundamentals.md': 'craft',
  'campaign-and-atlas.md': 'route',
};

export const DEFAULT_WIKI_TITLES = [
  'Spirit',
  'Uncut gem',
  'Jeweller\'s Orb',
  'Chaos Inoculation',
  'Mind Over Matter',
  'Eldritch Battery',
  'Acrobatics',
  'Giant\'s Blood',
  'Armour',
  'Evasion',
  'Energy Shield',
  'Freeze',
  'Shock',
  'Ignite',
  'Trial of the Sekhemas',
  'Trial of Chaos',
  'Waystone',
];

function listMarkdownFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) {
    return [];
  }
  const results: string[] = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listMarkdownFiles(fullPath));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
      results.push(fullPath);
    }
  }
  return results;
}

function readJsonArray<T>(filePath: string): T[] {
  if (!fs.existsSync(filePath)) {
    return [];
  }
  const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!Array.isArray(parsed)) {
    throw new Error(`Expected JSON array in ${filePath}`);
  }
  return parsed as T[];
}

function assertNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Expected non-empty string for ${label}`);
  }
  return value;
}

function loadStructuredData(structuredDir: string): {
  passiveNodes: PassiveNodeInput[];
  itemBases: ItemBaseInput[];
  modPools: ModPoolInput[];
  skillGems: SkillGemInput[];
} {
  const passiveNodes = readJsonArray<PassiveNodeInput>(
    path.join(structuredDir, 'passive_nodes.json'),
  );
  for (const node of passiveNodes) {
    if (!Number.isInteger(node.id)) {
      throw new Error(`Invalid passive_nodes entry id: ${String(node.id)}`);
    }
    assertNonEmptyString(node.name, `passive_nodes[${node.id}].name`);
    assertNonEmptyString(node.nodeType, `passive_nodes[${node.id}].nodeType`);
    if (!Array.isArray(node.stats)) {
      throw new Error(`Expected stats array for passive_nodes[${node.id}]`);
    }
  }

  const itemBases = readJsonArray<ItemBaseInput>(
    path.join(structuredDir, 'item_bases.json'),
  );
  for (const base of itemBases) {
    assertNonEmptyString(base.id, 'item_bases.id');
    assertNonEmptyString(base.name, `item_bases[${base.id}].name`);
    assertNonEmptyString(base.itemClass, `item_bases[${base.id}].itemClass`);
    if (!Array.isArray(base.implicitMods) || typeof base.requirements !== 'object' || base.requirements === null) {
      throw new Error(`Invalid item_bases entry: ${base.id}`);
    }
  }

  const modPools = readJsonArray<ModPoolInput>(
    path.join(structuredDir, 'mod_pools.json'),
  );
  for (const mod of modPools) {
    assertNonEmptyString(mod.id, 'mod_pools.id');
    assertNonEmptyString(mod.modGroup, `mod_pools[${mod.id}].modGroup`);
    assertNonEmptyString(mod.affixType, `mod_pools[${mod.id}].affixType`);
    assertNonEmptyString(mod.itemClass, `mod_pools[${mod.id}].itemClass`);
    assertNonEmptyString(mod.text, `mod_pools[${mod.id}].text`);
    if (!Number.isInteger(mod.tier) || !Number.isInteger(mod.minIlvl) || !Array.isArray(mod.tags)) {
      throw new Error(`Invalid mod_pools entry: ${mod.id}`);
    }
  }

  const skillGems = readJsonArray<SkillGemInput>(
    path.join(structuredDir, 'skill_gems.json'),
  );
  for (const gem of skillGems) {
    assertNonEmptyString(gem.id, 'skill_gems.id');
    assertNonEmptyString(gem.name, `skill_gems[${gem.id}].name`);
    assertNonEmptyString(gem.gemType, `skill_gems[${gem.id}].gemType`);
    assertNonEmptyString(gem.description, `skill_gems[${gem.id}].description`);
    if (!Array.isArray(gem.tags)) {
      throw new Error(`Expected tags array for skill_gems[${gem.id}]`);
    }
  }

  return { passiveNodes, itemBases, modPools, skillGems };
}

export async function buildKnowledgePack(
  options: BuildPackOptions,
): Promise<BuildPackResult> {
  const packVersion = assertNonEmptyString(options.packVersion, 'packVersion').trim();
  const patchVersion = assertNonEmptyString(options.patchVersion, 'patchVersion').trim();
  const builtAt = options.builtAt ?? new Date().toISOString();
  const embeddingModel = options.embeddingModel ?? null;
  const embeddingDim = options.embeddingDim ?? null;
  const downloadUrl =
    options.downloadUrl ?? `${REPO_DOWNLOAD_BASE}/poe2-knowledge-${patchVersion}.sqlite`;

  const mechanicsDir = path.join(options.seedDir, 'mechanics');
  const structuredDir = path.join(options.seedDir, 'structured');
  const chunks: KnowledgeChunkInput[] = [];

  for (const mdFile of listMarkdownFiles(mechanicsDir)) {
    const fileName = path.basename(mdFile);
    const relId = path.relative(mechanicsDir, mdFile).replace(/\.md$/i, '');
    const category = MECHANIC_CATEGORY_BY_FILE[fileName] ?? 'mechanic';
    const raw = fs.readFileSync(mdFile, 'utf8');
    chunks.push(
      ...chunkMarkdown(raw, {
        sourceId: relId,
        category,
        patch: patchVersion,
        sourceUrl: null,
        defaultTitle: path.basename(relId),
      }),
    );
  }

  let wikiPagesCount = 0;
  if (options.fetchWiki) {
    const pages = await fetchWikiPages(options.wikiTitles ?? DEFAULT_WIKI_TITLES, {
      fetchFn: options.wikiFetchFn,
    });
    wikiPagesCount = pages.length;
    for (const page of pages) {
      chunks.push(
        ...chunkMarkdown(`# ${page.title}\n\n${page.content}`, {
          sourceId: `wiki-${slugify(page.title)}`,
          category: 'mechanic',
          patch: patchVersion,
          sourceUrl: page.sourceUrl,
          entityName: page.title,
          defaultTitle: page.title,
        }),
      );
    }
  }

  const { passiveNodes, itemBases, modPools, skillGems } = loadStructuredData(structuredDir);

  fs.mkdirSync(path.dirname(options.outDbPath), { recursive: true });
  const tmpDbPath = `${options.outDbPath}.tmp`;
  fs.rmSync(tmpDbPath, { force: true });

  const db = new DatabaseSync(tmpDbPath);
  try {
    db.exec(PACK_SCHEMA_SQL);
    db.exec('BEGIN');
    try {
      const insertMeta = db.prepare(
        'INSERT INTO pack_metadata (key, value) VALUES (?, ?)',
      );
      insertMeta.run('pack_version', packVersion);
      insertMeta.run('patch_version', patchVersion);
      insertMeta.run('embedding_model', embeddingModel ?? '');
      insertMeta.run('embedding_dim', embeddingDim !== null ? String(embeddingDim) : '');
      insertMeta.run('built_at', builtAt);

      const insertChunk = db.prepare(
        `INSERT INTO chunks (id, title, content, category, entity_name, patch, source_url)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      const insertFts = db.prepare(
        `INSERT INTO chunks_fts (chunk_id, title, entity_name, content, category)
         VALUES (?, ?, ?, ?, ?)`,
      );
      for (const chunk of chunks) {
        insertChunk.run(
          chunk.id,
          chunk.title,
          chunk.content,
          chunk.category,
          chunk.entityName,
          chunk.patch,
          chunk.sourceUrl,
        );
        insertFts.run(
          chunk.id,
          chunk.title,
          chunk.entityName ?? '',
          chunk.content,
          chunk.category,
        );
      }

      const insertPassive = db.prepare(
        `INSERT INTO passive_nodes (id, name, node_type, stats_json, description)
         VALUES (?, ?, ?, ?, ?)`,
      );
      for (const node of passiveNodes) {
        insertPassive.run(
          node.id,
          node.name,
          node.nodeType,
          JSON.stringify(node.stats),
          node.description ?? null,
        );
      }

      const insertBase = db.prepare(
        `INSERT INTO item_bases (id, name, item_class, implicit_mods_json, requirements_json)
         VALUES (?, ?, ?, ?, ?)`,
      );
      for (const base of itemBases) {
        insertBase.run(
          base.id,
          base.name,
          base.itemClass,
          JSON.stringify(base.implicitMods),
          JSON.stringify(base.requirements),
        );
      }

      const insertMod = db.prepare(
        `INSERT INTO mod_pools (id, mod_group, affix_type, item_class, tier, min_ilvl, text, tags_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const mod of modPools) {
        insertMod.run(
          mod.id,
          mod.modGroup,
          mod.affixType,
          mod.itemClass,
          mod.tier,
          mod.minIlvl,
          mod.text,
          JSON.stringify(mod.tags),
        );
      }

      const insertGem = db.prepare(
        `INSERT INTO skill_gems (id, name, gem_type, tags_json, spirit_cost, description)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const gem of skillGems) {
        insertGem.run(
          gem.id,
          gem.name,
          gem.gemType,
          JSON.stringify(gem.tags),
          gem.spiritCost,
          gem.description,
        );
      }

      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    db.exec('VACUUM');
  } finally {
    db.close();
  }

  fs.rmSync(options.outDbPath, { force: true });
  fs.renameSync(tmpDbPath, options.outDbPath);

  const dbBytes = fs.readFileSync(options.outDbPath);
  const sha256 = createHash('sha256').update(dbBytes).digest('hex');
  const sizeBytes = fs.statSync(options.outDbPath).size;

  const manifest: PackManifest = {
    packVersion,
    patchVersion,
    downloadUrl,
    sha256,
    sizeBytes,
    embeddingModel,
    embeddingDim,
  };

  if (options.manifestPath) {
    fs.mkdirSync(path.dirname(options.manifestPath), { recursive: true });
    fs.writeFileSync(options.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  }

  return {
    manifest,
    counts: {
      chunks: chunks.length,
      passiveNodes: passiveNodes.length,
      itemBases: itemBases.length,
      modPools: modPools.length,
      skillGems: skillGems.length,
      wikiPages: wikiPagesCount,
    },
  };
}
