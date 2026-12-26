import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { chunkMarkdown } from './chunker.ts';
import { buildKnowledgePack } from './builder.ts';
import { REQUIRED_TABLES, type PackManifest } from './schema.ts';
import { assertAllowedOpenUrl, fetchWikiPages } from './wikiFetcher.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('knowledge-pipeline', () => {
  it('chunks markdown files by heading with category, patch, and source metadata', () => {
    const markdown = [
      '# Spirit and Gems',
      '',
      'Intro paragraph about Spirit reservation and Uncut Gems.',
      '',
      '## Spirit Reservation',
      '',
      'Persistent buffs and minions reserve Spirit instead of Mana.',
      '',
      '```bash',
      '# not a heading inside code fence',
      'echo test',
      '```',
      '',
      '## Jeweller Orbs',
      '',
      'Jeweller Orbs increase support sockets on Skill Gems directly.',
    ].join('\n');

    const chunks = chunkMarkdown(markdown, {
      sourceId: 'spirit-and-gems',
      category: 'skill',
      patch: '0.2.0',
      sourceUrl: 'https://www.poe2wiki.net/wiki/Spirit',
      entityName: 'Spirit',
    });

    assert.equal(chunks.length, 3);

    assert.equal(chunks[0].title, 'Spirit and Gems');
    assert.equal(chunks[0].category, 'skill');
    assert.equal(chunks[0].patch, '0.2.0');
    assert.equal(chunks[0].sourceUrl, 'https://www.poe2wiki.net/wiki/Spirit');
    assert.equal(chunks[0].entityName, 'Spirit');
    assert.match(chunks[0].content, /Uncut Gems/);

    assert.equal(chunks[1].title, 'Spirit and Gems — Spirit Reservation');
    assert.match(chunks[1].content, /# not a heading inside code fence/);
    assert.equal(chunks[1].category, 'skill');
    assert.equal(chunks[1].patch, '0.2.0');

    assert.equal(chunks[2].title, 'Spirit and Gems — Jeweller Orbs');
    assert.match(chunks[2].content, /support sockets on Skill Gems/);

    const uniqueIds = new Set(chunks.map((c) => c.id));
    assert.equal(uniqueIds.size, chunks.length);
  });

  it('builds valid knowledge sqlite with all 8 required tables, working FTS5 search, structured records, and matching SHA-256 manifest', async () => {
    const tempDir = makeTempDir('exile-pipeline-build-');
    try {
      const seedDir = path.join(tempDir, 'seed');
      const mechanicsDir = path.join(seedDir, 'mechanics');
      const structuredDir = path.join(seedDir, 'structured');
      fs.mkdirSync(mechanicsDir, { recursive: true });
      fs.mkdirSync(structuredDir, { recursive: true });

      fs.writeFileSync(
        path.join(mechanicsDir, 'spirit-and-gems.md'),
        [
          '# Spirit and Gems',
          '',
          'Spirit is reserved by persistent buffs and minions.',
          '',
          '## Uncut Gems',
          '',
          'Uncut Gems engrave directly into Skill, Spirit, or Support gems.',
        ].join('\n'),
        'utf8',
      );

      fs.writeFileSync(
        path.join(structuredDir, 'passive_nodes.json'),
        JSON.stringify([
          {
            id: 1001,
            name: 'Chaos Inoculation',
            nodeType: 'keystone',
            stats: ['Maximum Life becomes 1', 'Immune to Chaos Damage'],
            description: 'Sets Life to 1 and grants Chaos immunity.',
          },
        ]),
        'utf8',
      );
      fs.writeFileSync(
        path.join(structuredDir, 'item_bases.json'),
        JSON.stringify([
          {
            id: 'sceptre_rattling',
            name: 'Rattling Sceptre',
            itemClass: 'Sceptres',
            implicitMods: ['Grants Skill: Level 1 Skeletal Warrior'],
            requirements: { int: 16, str: 10 },
          },
        ]),
        'utf8',
      );
      fs.writeFileSync(
        path.join(structuredDir, 'mod_pools.json'),
        JSON.stringify([
          {
            id: 'mod_life_t1',
            modGroup: 'IncreasedLife',
            affixType: 'prefix',
            itemClass: 'Body Armours',
            tier: 1,
            minIlvl: 73,
            text: '+(145-169) to maximum Life',
            tags: ['life'],
          },
        ]),
        'utf8',
      );
      fs.writeFileSync(
        path.join(structuredDir, 'skill_gems.json'),
        JSON.stringify([
          {
            id: 'gem_spark',
            name: 'Spark',
            gemType: 'skill',
            tags: ['Spell', 'Lightning', 'Projectile'],
            spiritCost: null,
            description: 'Launches erratic lightning projectiles that travel across the ground.',
          },
        ]),
        'utf8',
      );

      const outDbPath = path.join(tempDir, 'out', 'knowledge.sqlite');
      const manifestPath = path.join(tempDir, 'out', 'manifest.json');

      const result = await buildKnowledgePack({
        seedDir,
        outDbPath,
        manifestPath,
        packVersion: '0.1.0-test',
        patchVersion: '0.2.0',
        builtAt: '2026-12-23T00:00:00.000Z',
      });

      assert.equal(result.counts.chunks, 2);
      assert.equal(result.counts.passiveNodes, 1);
      assert.equal(result.counts.itemBases, 1);
      assert.equal(result.counts.modPools, 1);
      assert.equal(result.counts.skillGems, 1);

      // Verify manifest file matches actual DB bytes SHA-256 and size.
      const dbBytes = fs.readFileSync(outDbPath);
      const expectedSha = createHash('sha256').update(dbBytes).digest('hex');
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as PackManifest;

      assert.equal(manifest.packVersion, '0.1.0-test');
      assert.equal(manifest.patchVersion, '0.2.0');
      assert.equal(manifest.sha256, expectedSha);
      assert.match(manifest.sha256, /^[0-9a-f]{64}$/);
      assert.equal(manifest.sizeBytes, dbBytes.byteLength);
      assert.equal(manifest.embeddingModel, null);
      assert.equal(manifest.embeddingDim, null);
      assert.equal(
        manifest.downloadUrl,
        'https://github.com/Gs-Toledo/exile-companion/releases/download/knowledge-pack-latest/poe2-knowledge-0.2.0.sqlite',
      );

      // Verify all 8 required tables, metadata keys, FTS5 query, and structured rows.
      const db = new DatabaseSync(outDbPath, { readOnly: true });
      try {
        const tableRows = db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all() as { name: string }[];
        const tableNames = new Set(tableRows.map((r) => r.name));
        for (const required of REQUIRED_TABLES) {
          assert.ok(tableNames.has(required), `missing required table: ${required}`);
        }

        const metaRows = db
          .prepare('SELECT key, value FROM pack_metadata')
          .all() as { key: string; value: string }[];
        const meta = new Map(metaRows.map((r) => [r.key, r.value]));
        assert.equal(meta.get('pack_version'), '0.1.0-test');
        assert.equal(meta.get('patch_version'), '0.2.0');
        assert.equal(meta.get('embedding_model'), '');
        assert.equal(meta.get('embedding_dim'), '');
        assert.equal(meta.get('built_at'), '2026-12-23T00:00:00.000Z');

        const ftsHits = db
          .prepare("SELECT chunk_id, title FROM chunks_fts WHERE chunks_fts MATCH 'Spirit Uncut'")
          .all() as { chunk_id: string; title: string }[];
        assert.ok(ftsHits.length >= 1, 'FTS5 search should return matching rows');

        const passive = db
          .prepare('SELECT name, node_type FROM passive_nodes WHERE id = 1001')
          .get() as { name: string; node_type: string } | undefined;
        assert.ok(passive);
        assert.deepEqual({ ...passive }, { name: 'Chaos Inoculation', node_type: 'keystone' });

        const base = db
          .prepare('SELECT name, item_class FROM item_bases WHERE id = ?')
          .get('sceptre_rattling') as { name: string; item_class: string } | undefined;
        assert.ok(base);
        assert.deepEqual({ ...base }, { name: 'Rattling Sceptre', item_class: 'Sceptres' });

        const mod = db
          .prepare('SELECT mod_group, tier FROM mod_pools WHERE id = ?')
          .get('mod_life_t1') as { mod_group: string; tier: number } | undefined;
        assert.ok(mod);
        assert.deepEqual({ ...mod }, { mod_group: 'IncreasedLife', tier: 1 });

        const gem = db
          .prepare('SELECT name, gem_type FROM skill_gems WHERE id = ?')
          .get('gem_spark') as { name: string; gem_type: string } | undefined;
        assert.ok(gem);
        assert.deepEqual({ ...gem }, { name: 'Spark', gem_type: 'skill' });
      } finally {
        db.close();
      }
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('wikiFetcher rejects disallowed non-open third-party domains', async () => {
    assert.throws(() => assertAllowedOpenUrl('https://maxroll.gg/poe2/guides/spark'), /disallowed/i);
    assert.throws(() => assertAllowedOpenUrl('https://mobalytics.gg/poe-2/builds'), /disallowed/i);
    assert.throws(() => assertAllowedOpenUrl('https://evil-poe2wiki.net/w/api.php'), /disallowed/i);
    assert.throws(() => assertAllowedOpenUrl('http://www.poe2wiki.net/w/api.php'), /https/i);

    assert.equal(
      assertAllowedOpenUrl('https://www.poe2wiki.net/w/api.php').hostname,
      'www.poe2wiki.net',
    );
    assert.equal(
      assertAllowedOpenUrl('https://www.pathofexile.com/api/trade2').hostname,
      'www.pathofexile.com',
    );

    let called = false;
    await assert.rejects(
      () =>
        fetchWikiPages(['Spirit'], {
          baseApiUrl: 'https://maxroll.gg/api',
          fetchFn: async () => {
            called = true;
            throw new Error('fetch should never be called for disallowed domain');
          },
        }),
      /disallowed/i,
    );
    assert.equal(called, false);

    const pages = await fetchWikiPages(['Spirit', 'Missing Page'], {
      baseApiUrl: 'https://www.poe2wiki.net/w/api.php',
      fetchFn: async (input) => {
        const url = String(input);
        assert.match(url, /^https:\/\/www\.poe2wiki\.net\/w\/api\.php\?/);
        return new Response(
          JSON.stringify({
            query: {
              pages: {
                '10': { pageid: 10, title: 'Spirit', extract: 'Spirit is a resource in Path of Exile 2.' },
                '-1': { title: 'Missing Page', missing: '' },
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      },
    });

    assert.equal(pages.length, 1);
    assert.equal(pages[0].title, 'Spirit');
    assert.equal(pages[0].sourceUrl, 'https://www.poe2wiki.net/wiki/Spirit');
    assert.match(pages[0].content, /resource in Path of Exile 2/);
  });
});
