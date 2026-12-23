# Exile Companion — Fase 2 (RAG Local Híbrido + Busca Web Confiável) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Equipar o **Exile Companion** com conhecimento real e atualizado de **Path of Exile 2**: um motor **RAG local híbrido** (`knowledge.sqlite` isolado de `user-data.sqlite`, com FTS5 BM25 + embeddings ONNX `multilingual-e5-small` opcionais em CPU + tabelas relacionais estruturadas de jogo + auto-atualizador SHA-256 + pipeline `knowledge-pipeline/`), **busca web confiável** (API aberta da `poe2wiki.net` + anúncios oficiais sem chave, mais `Tavily` e `Brave` BYOK), **orquestração dual-mode** (Tool Calling para modelos capazes + pré-recuperação determinística com orçamento de contexto para modelos locais 3B–8B) e controles `[RAG]`/`[Web]` + citações na UI.

**Architecture:** Extensão estritamente aditiva e **SOLID** sobre a Fase 1 (branch `feat/phase2-rag-web-search` a partir de `main`). Em **Rust (`src-tauri/src/`)**, dois novos módulos desacoplados atrás de *traits* (`rag` e `web_search`) são injetados no `AppState` com `reqwest` (`rustls-tls`) livre de CORS; `knowledge.sqlite` é gerenciado separadamente de `user-data.sqlite` e suporta hot-reload atômico após validação de checksum SHA-256. Um projeto offline **`knowledge-pipeline/`** (Node 26 nativo com `node:sqlite`) constrói o pacote inicial e os pacotes de patch para GitHub Releases usando apenas fontes abertas/oficiais. Em **TypeScript (`src/`)**, `LlmProvider` ganha suporte opcional a *tool calling*, `ToolRegistry` + `ContextBudgetManager` entram na camada `application/`, e `ChatOrchestrator` alterna automaticamente entre modo *Agentic* e modo *Determinístico*.

**Tech Stack:** Rust (`rusqlite` bundled + FTS5, `reqwest` com `rustls-tls`, `sha2`, `fastembed` com `MultilingualE5Small` atrás de `QueryEmbedder` lazy em CPU, `tokio`), Node 26 (`node:sqlite` para `knowledge-pipeline/`), React 19, TypeScript 5, Zustand, Vitest + React Testing Library.

**Spec:** `C:\projects\exile-companion\docs\superpowers\specs\2026-12-22-exile-companion-design.md`

---

## Global Constraints

- **100% passivo (GGG ToS Seção 7):** zero leitura de memória, zero hooks no cliente do jogo, zero automação de inputs.
- **Isolamento total de bancos:** `knowledge.sqlite` (substituível por atualização de patch) NUNCA compartilha arquivo com `user-data.sqlite` (conversas e configurações do usuário).
- **Direitos autorais no pacote RAG público:** `knowledge-pipeline/` coleta exclusivamente fontes abertas/oficiais (`poe2wiki.net` MediaWiki API sob licença CC, patch notes oficiais da GGG, dados estruturados do jogo e resumos autorais do próprio projeto). Guias de terceiros com copyright (Maxroll, Mobalytics, etc.) NÃO entram no pacote público — são acessados apenas via busca web ao vivo citando o link original.
- **Zero impacto na GPU do PoE 2:** embeddings ONNX (`multilingual-e5-small`) rodam estritamente em CPU com carregamento *lazy* apenas quando o usuário ativa o modo híbrido vetorial; o padrão inicial é o modo ultraleve FTS5-only.
- **Segurança de credenciais:** chaves BYOK de busca web (`tavily`, `brave`) são armazenadas exclusivamente no Windows Credential Manager via `SecretStore`, nunca em `AppSettings` ou `user-data.sqlite`, e sempre redatadas em mensagens de erro.
- **Idioma híbrido:** consultas em PT-BR devem encontrar conteúdo PoE 2 em inglês; respostas seguem o idioma configurado preservando termos de jogo em inglês e citando as fontes retornadas pelo RAG/web.
- **SOLID estrito:** `src/domain/` sem imports de React/Tauri/infra; `src/application/` depende apenas de `src/domain/`; novos provedores de busca web ou ferramentas de IA entram sem alterar o orquestrador ou a UI (OCP).

## Review Focus

Cinco classes de falha/entrada reais que o design implica na Fase 2, todas cobertas por testes automatizados nas tasks donas do código:

1. **Pontuação PoE 2 quebrando sintaxe FTS5:** perguntas como `"+2 to Level of all Minion Skills"`, `"100% increased Armour/Evasion"`, `"CoC - Cast on Crit"` ou aspas não fechadas causam erro de sintaxe no SQLite FTS5 `MATCH` se não forem sanitizadas — `query_sanitizer.rs` deve produzir queries FTS5 válidas para qualquer string arbitrária sem erro (Task 2).
2. **Download corrompido ou adulterado de pacote RAG:** checksum SHA-256 divergente, arquivo truncado/HTML 404 ou banco SQLite sem as tabelas obrigatórias devem falhar na validação do arquivo temporário **sem substituir nem corromper** o `knowledge.sqlite` anterior (Task 3).
3. **Divergência de modelo de embedding ou offline no modo híbrido vetorial:** se `knowledge.sqlite` não tiver vetores, tiver vetores de outro `embedding_model`/`embedding_dim`, ou o modelo ONNX não puder ser carregado offline, `SqliteKnowledgeStore` deve degradar silenciosa e limpidamente para FTS5 BM25 (`searchMode: 'ftsFallback'`) em vez de falhar ou calcular similaridade inválida (Task 2).
4. **Falha/chave ausente na busca web BYOK:** habilitar `[Web]` com `tavily` ou `brave` sem chave configurada, ou receber HTTP 429/500/timeout, deve retornar erro tipado acionável sem vazar a chave e sem quebrar o chat (Task 4).
5. **Loop infinito de tool calling ou estouro de contexto em modelos locais 3B–8B:** chamadas repetidas de ferramentas são limitadas a `MAX_TOOL_ROUNDS = 3`, e `ContextBudgetManager` trunca resultados RAG/web respeitando o orçamento do `contextWindow` sem nunca cortar o system prompt nem a mensagem atual do usuário (Task 7).

---

## File Structure

```text
C:\projects\exile-companion\
├── .github\workflows\
│   └── build-knowledge-pack.yml               # CI para gerar e publicar poe2-knowledge-<patch>.sqlite + manifest.json
├── knowledge-pipeline\
│   ├── package.json                           # CLI Node 26 (usa node:sqlite nativo, zero node-gyp)
│   ├── tsconfig.json
│   ├── src\
│   │   ├── schema.ts                          # Schema compartilhado de knowledge.sqlite (chunks, FTS5, embeddings, tabelas estruturadas)
│   │   ├── chunker.ts                         # Normalização Markdown + chunking por seção com metadados
│   │   ├── wikiFetcher.ts                     # Coleta opcional via MediaWiki API de poe2wiki.net (CC)
│   │   ├── builder.ts                         # Monta .sqlite + calcula SHA-256 + gera manifest.json
│   │   ├── builder.test.ts                    # Testa geração, FTS5, tabelas estruturadas e checksum
│   │   └── cli.ts                             # Entrypoint: npm run build-pack [-- --fetch-wiki]
│   └── seed\
│       ├── mechanics\*.md                     # Guias autorais abertos PoE 2 (mecânicas, Spirit, Gemas, Craft, Atlas, diferenças PoE1→PoE2)
│       └── structured\
│           ├── passive_nodes.json             # Seed estruturado de keystones/notables PoE 2
│           ├── item_bases.json                # Seed estruturado de bases de itens PoE 2
│           ├── mod_pools.json                 # Seed estruturado de pools/tiers/tags de mods para craft
│           └── skill_gems.json                # Seed estruturado de skill/support gems PoE 2
├── src-tauri\
│   ├── Cargo.toml                             # + reqwest (rustls-tls), sha2, tokio, fastembed (feature padrão)
│   ├── tauri.conf.json                        # + bundle.resources ["resources/knowledge-seed.sqlite"]
│   ├── resources\
│   │   └── knowledge-seed.sqlite              # Pacote seed gerado pelo pipeline para funcionar offline no Dia 1
│   └── src\
│       ├── types.rs                           # + WebSearchProviderId, OrchestrationMode, MessageCitation
│       ├── secrets\mod.rs                     # + ProviderSecretId::Tavily, ProviderSecretId::Brave
│       ├── storage\migrations.rs / mod.rs / sqlite.rs  # Migration v3 (prefs RAG/Web/Orchestration + messages.citations_json)
│       ├── rag\
│       │   ├── mod.rs                         # Traits KnowledgeStore, QueryEmbedder + DTOs + RagError
│       │   ├── query_sanitizer.rs             # Sanitizador puro FTS5 para pontuação PoE 2
│       │   ├── hybrid.rs                      # Cosine similarity + Reciprocal Rank Fusion (RRF) + guard de modelo/dimensão
│       │   ├── embedder.rs                    # DisabledQueryEmbedder + LazyFastEmbedQueryEmbedder (CPU ONNX)
│       │   ├── sqlite_store.rs                # SqliteKnowledgeStore (FTS5 + híbrido + lookups estruturados + hot reload)
│       │   └── updater.rs                     # PackHttpFetcher trait + KnowledgePackUpdater (manifest, SHA-256, schema check, swap atômico)
│       ├── web_search\
│       │   ├── mod.rs                         # Trait WebSearchProvider + WebSearchRouter + DTOs + WebSearchError
│       │   ├── official_poe2.rs               # Zero-key: poe2wiki.net MediaWiki API + pathofexile.com RSS/anúncios
│       │   ├── tavily.rs                      # BYOK Tavily Search API
│       │   └── brave.rs                       # BYOK Brave Search API
│       └── commands\
│           ├── rag.rs                         # Comandos IPC: rag_search, rag_lookup_entity, rag_get_pack_status, rag_check_update, rag_install_update
│           └── web_search.rs                  # Comando IPC: web_search
└── src\
    ├── domain\
    │   ├── rag.ts                             # KnowledgeChunk, KnowledgeSearchResult, PackStatus, PackUpdateInfo, EntityLookupResult
    │   ├── webSearch.ts                       # WebSearchProviderId, WebSearchResult
    │   ├── llm.ts                             # + ToolDefinition, ToolCall, role:'tool', ProviderSecretId tavily/brave
    │   ├── chat.ts                            # + MessageCitation em StoredMessage / NewMessage
    │   ├── settings.ts                        # + campos RAG, WebSearch e OrchestrationMode
    │   └── ports.ts                           # + RagPort, WebSearchPort
    ├── infrastructure\
    │   ├── ipc\
    │   │   ├── ragClient.ts                   # TauriRagClient implements RagPort
    │   │   └── webSearchClient.ts             # TauriWebSearchClient implements WebSearchPort
    │   └── llm\
    │       ├── openaiProvider.ts / geminiProvider.ts / anthropicProvider.ts / ollamaProvider.ts  # + tool calling
    ├── application\
    │   ├── toolRegistry.ts                    # Registro OCP de tools (search_poe2_knowledge, lookup_game_entity, search_web)
    │   ├── contextBudgetManager.ts            # Orçamento determinístico de contexto para RAG + Web
    │   ├── systemPromptComposer.ts            # + diretrizes de grounding e citação de fontes
    │   └── chatOrchestrator.ts                # Dual-mode: Agentic (max 3 rounds) + Determinístico (pré-recuperação)
    └── ui\
        ├── store\useAppStore.ts               # + RAG/Web ports, toggles, pack status/update, toolStatus, secrets tavily/brave
        └── components\
            ├── ChatPanel.tsx                  # + pills [RAG] / [Web] + indicador de busca ativa
            ├── MessageBubble.tsx              # + chips compactos de fontes/citações (RAG / Web)
            └── SettingsModal.tsx              # + seções RAG, Busca Web (BYOK Tavily/Brave) e Modo de Execução IA
```

---

### Task 1: Branch Setup, Rust Settings Migration v3, Search Secrets & Phase 2 Domain DTOs

**Files:**
- Modify: `src-tauri/Cargo.toml` (adicionar `reqwest` `0.12` com `default-features = false, features = ["json", "rustls-tls"]`, `sha2 = "0.10"`, `tokio = { version = "1", features = ["rt-multi-thread", "macros"] }`)
- Modify: `src-tauri/src/types.rs`
- Modify: `src-tauri/src/secrets/mod.rs`
- Modify: `src-tauri/src/storage/mod.rs`
- Modify: `src-tauri/src/storage/migrations.rs`
- Modify: `src-tauri/src/storage/sqlite.rs`
- Modify: `src/domain/llm.ts`
- Modify: `src/domain/chat.ts`
- Modify: `src/domain/settings.ts`
- Modify: `src/ui/store/useAppStore.ts` (atualizar `INITIAL_SETTINGS`, `sanitizeSettings`, `EMPTY_SECRET_STATUS` para manter `typecheck` e testes da Fase 1 100% verdes!)
- Create: `docs/superpowers/plans/2026-12-23-phase2-rag-web-search.md` (copiado do artefato do plano)

**Interfaces:**
- Consumes: `src-tauri/src/{types,secrets,storage}` e `src/domain/{llm,chat,settings}` da Fase 1.
- Produces:
  - Rust & TS `ProviderSecretId`: adiciona `Tavily` (`"tavily"`) e `Brave` (`"brave"`).
  - Rust & TS `WebSearchProviderId`: `OfficialPoe2` (`"official-poe2"`), `Tavily` (`"tavily"`), `Brave` (`"brave"`).
  - Rust & TS `OrchestrationMode`: `Auto` (`"auto"`), `DeterministicLight` (`"deterministicLight"`).
  - Rust & TS `MessageCitation`: `{ sourceType: 'rag' | 'web', title: string, url: string | null, category: string | null }`.
  - Rust & TS `AppSettings`: adiciona `ragEnabled: bool` (default `true`), `ragVectorEnabled: bool` (default `false`), `ragManifestUrl: String` (default `"https://github.com/Gs-Toledo/exile-companion/releases/latest/download/manifest.json"`), `webSearchEnabled: bool` (default `false`), `webSearchProvider: WebSearchProviderId` (default `OfficialPoe2`), `orchestrationMode: OrchestrationMode` (default `Auto`).
  - `StoredMessage` & `NewMessage`: campo `citations: Vec<MessageCitation>` / `citations: MessageCitation[]` (default vazio `[]`).

- [ ] **Step 1: Create feature branch `feat/phase2-rag-web-search` from `main` and copy plan doc**

Criar branch `feat/phase2-rag-web-search` a partir de `main` e copiar o plano para `docs/superpowers/plans/2026-12-23-phase2-rag-web-search.md`.

- [ ] **Step 2: Write failing Rust tests for Migration v3, new `ProviderSecretId` variants, and `citations` roundtrip**

Em `src-tauri/src/secrets/mod.rs` e `src-tauri/src/storage/sqlite.rs`:
- Estender `test_provider_secret_id_serde_and_account_keys_align` incluindo `(ProviderSecretId::Tavily, "tavily")` e `(ProviderSecretId::Brave, "brave")`.
- Adicionar `test_migration_v3_adds_rag_web_orchestration_and_citations`: simula banco na v2, roda `run_migrations`, verifica defaults (`rag_enabled == true`, `rag_vector_enabled == false`, `web_search_enabled == false`, `web_search_provider == OfficialPoe2`, `orchestration_mode == Auto`) e roundtrip de `save_message`/`get_messages` preservando `citations`.
- Atualizar `test_app_settings_defaults_and_roundtrip_never_contains_secret_fields` verificando que os novos campos de busca web também NÃO armazenam chaves/tokens em SQLite.

- [ ] **Step 3: Run tests to verify RED**

Run: `cargo test --manifest-path src-tauri/Cargo.toml`
Expected: FAIL (variantes e colunas v3 ainda não existem).

- [ ] **Step 4: Implement Rust Migration v3, DTOs, and matching TS domain/store updates**

Implementar `MIGRATION_003_PHASE2_RAG_WEB_CITATIONS`, atualizar `sqlite.rs`, `types.rs`, `secrets/mod.rs`, `src/domain/*`, e manter `useAppStore.ts` + testes Fase 1 compilando e passando.

- [ ] **Step 5: Run full Rust + TS verification and commit**

Run: `cargo test --manifest-path src-tauri/Cargo.toml; cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings; npm run typecheck; npm test -- --run`
Expected: PASS com 0 erros e 0 warnings.

```bash
git add .
git commit -m "feat: add Phase 2 settings migration v3, search secret IDs, and citation DTOs"
```

---

### Task 2: Rust `rag` Core Engine (`SqliteKnowledgeStore`, FTS5 Sanitizer, RRF Hybrid & Lazy ONNX Embedder)

**Files:**
- Modify: `src-tauri/Cargo.toml` (adicionar `fastembed` atrás de feature `onnx-embeddings` habilitada por padrão, ou `default = ["onnx-embeddings"]`, garantindo compilação limpa em Windows MSVC)
- Create: `src-tauri/src/rag/mod.rs`
- Create: `src-tauri/src/rag/query_sanitizer.rs`
- Create: `src-tauri/src/rag/hybrid.rs`
- Create: `src-tauri/src/rag/embedder.rs`
- Create: `src-tauri/src/rag/sqlite_store.rs`
- Modify: `src-tauri/src/lib.rs` (declarar `pub mod rag;`)

**Interfaces:**
- Consumes: `rusqlite` bundled, `serde`, `thiserror`.
- Produces:
  - `pub enum SearchMode { HybridRrf, FtsOnly, FtsFallback }` (`#[serde(rename_all = "camelCase")]`)
  - `pub struct KnowledgeChunk { pub id: String, pub title: String, pub content: String, pub category: String, pub entity_name: Option<String>, pub patch: String, pub source_url: Option<String>, pub score: f64 }`
  - `pub struct KnowledgeSearchQuery { pub query: String, pub category: Option<String>, pub limit: usize, pub use_vectors: bool }`
  - `pub struct KnowledgeSearchResult { pub chunks: Vec<KnowledgeChunk>, pub mode: SearchMode, pub pack_patch: Option<String>, pub fallback_reason: Option<String> }`
  - `pub struct PackStatus { pub installed: bool, pub pack_version: Option<String>, pub patch_version: Option<String>, pub chunk_count: u64, pub embedding_model: Option<String>, pub embedding_dim: Option<usize>, pub db_path: String }`
  - `pub struct EntityLookupResult { pub passive_nodes: Vec<PassiveNodeRecord>, pub item_bases: Vec<ItemBaseRecord>, pub mod_pools: Vec<ModPoolRecord>, pub skill_gems: Vec<SkillGemRecord> }`
  - `pub trait QueryEmbedder: Send + Sync { fn model_id(&self) -> &str; fn dimensions(&self) -> usize; fn embed_query(&self, query: &str) -> Result<Vec<f32>, RagError>; }`
  - `pub trait KnowledgeStore: Send + Sync { fn search(&self, req: &KnowledgeSearchQuery) -> Result<KnowledgeSearchResult, RagError>; fn lookup_entity(&self, name: &str, limit: usize) -> Result<EntityLookupResult, RagError>; fn status(&self) -> Result<PackStatus, RagError>; fn reload(&self) -> Result<(), RagError>; }`
  - `pub fn sanitize_fts5_query(raw: &str) -> Option<String>` em `query_sanitizer.rs`.
  - `pub fn cosine_similarity(a: &[f32], b: &[f32]) -> Option<f32>` e `pub fn fuse_rrf(fts_ids: &[String], vec_ids: &[String], k: f64) -> Vec<(String, f64)>` em `hybrid.rs`.
  - `SqliteKnowledgeStore::new(db_path: PathBuf, embedder: Arc<dyn QueryEmbedder>)` (suporta `db_path` ausente retornando `installed: false` e resultados vazios sem pânico).

- [ ] **Step 1: Write failing unit tests covering FTS5 sanitization, RRF fusion, structured lookups, and graceful fallback**

Nos módulos `query_sanitizer.rs`, `hybrid.rs` e `sqlite_store.rs`:
- `test_fts5_sanitizer_handles_poe2_punctuation_and_operators` *(Review Focus #1)*: testa `"+2 to Level of all Minion Skills"`, `"100% increased Armour/Evasion"`, `"CoC - Cast on Crit"`, `"\"unclosed quote"`, `"***"`, `""` — todas as entradas com tokens alfanuméricos produzem query segura executável no SQLite `MATCH` sem erro; entrada só de pontuação retorna `None`.
- `test_rrf_combines_fts_and_vector_rankings_deterministically`: verifica fusão RRF (`k = 60.0`) promovendo item presente em ambos os rankings sobre item presente em apenas um; `cosine_similarity` com dimensões divergentes retorna `None`.
- `test_sqlite_knowledge_store_hybrid_search_and_structured_lookup`: banco SQLite temporário com schema completo (`pack_metadata`, `chunks`, `chunks_fts`, `chunk_embeddings`, `passive_nodes`, `item_bases`, `mod_pools`, `skill_gems`) + `FakeQueryEmbedder` (3 dims) → `search(use_vectors: true)` retorna `SearchMode::HybridRrf`, `search(use_vectors: false)` retorna `SearchMode::FtsOnly`, e `lookup_entity("Chaos Inoculation")` / `lookup_entity("Spark")` retorna registros estruturados exatos.
- `test_sqlite_knowledge_store_degrades_to_fts_on_embedder_error_or_model_mismatch` *(Review Focus #3)*: (a) `FailingQueryEmbedder` (simulando offline sem modelo ONNX em cache) e (b) `pack_metadata.embedding_model != embedder.model_id()` → ambos retornam resultados válidos via FTS5 com `mode == SearchMode::FtsFallback` e `fallback_reason.is_some()` (nunca `Err`).
- `test_sqlite_knowledge_store_handles_missing_db_gracefully`: caminho inexistente retorna `status().installed == false` e `search` retorna `chunks: vec![]` sem erro fatal.

- [ ] **Step 2: Run Rust tests to verify RED**

Run: `cargo test --manifest-path src-tauri/Cargo.toml rag`
Expected: FAIL.

- [ ] **Step 3: Implement `rag/{mod,query_sanitizer,hybrid,embedder,sqlite_store}.rs`**

- `query_sanitizer.rs`: extrai termos alfanuméricos Unicode (preservando palavras PT-BR/EN e números como `poe2`, `t1`), envolve cada token em aspas duplas escapadas e junta com espaço/OR seguro para FTS5 (evitando operadores `AND`/`OR`/`NOT`/`NEAR` interpretados como keywords).
- `hybrid.rs`: decodificação little-endian de `BLOB` `f32`, produto escalar/norma seguro contra NaN/zero e RRF.
- `embedder.rs`: `DisabledQueryEmbedder` + `LazyFastEmbedQueryEmbedder` usando `Mutex<Option<TextEmbedding>>` inicializado sob demanda com `EmbeddingModel::MultilingualE5Small`, prefixo `"query: "`, cache em `app_data_dir/models/fastembed` (nunca carregado em testes unitários!).
- `sqlite_store.rs`: `RwLock<Option<Connection>>` com abertura somente leitura (`SQLITE_OPEN_READ_ONLY`), suporte a `reload()` para hot-swap após atualização.

- [ ] **Step 4: Run Rust tests and Clippy to verify GREEN**

Run: `cargo test --manifest-path src-tauri/Cargo.toml; cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`
Expected: PASS com 0 warnings.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/
git commit -m "feat(rag): add hybrid FTS5/vector SqliteKnowledgeStore, PoE2 query sanitizer, and lazy ONNX embedder"
```

---

### Task 3: Rust `KnowledgePackUpdater` (SHA-256 Verification, Atomic Swap, Seed Bootstrap & RAG IPC)

**Files:**
- Create: `src-tauri/src/rag/updater.rs`
- Create: `src-tauri/src/commands/rag.rs`
- Modify: `src-tauri/src/rag/mod.rs`
- Modify: `src-tauri/src/commands/mod.rs`
- Modify: `src-tauri/src/state.rs`
- Modify: `src-tauri/src/lib.rs`

**Interfaces:**
- Consumes: `KnowledgeStore` da Task 2, `SettingsRepository` da Task 1, `reqwest` + `sha2`.
- Produces:
  - `pub struct PackManifest { pub pack_version: String, pub patch_version: String, pub download_url: String, pub sha256: String, pub size_bytes: u64, pub embedding_model: Option<String>, pub embedding_dim: Option<usize> }` (`#[serde(rename_all = "camelCase")]`)
  - `pub struct PackUpdateInfo { pub update_available: bool, pub current_version: Option<String>, pub latest: PackManifest }`
  - `pub trait PackHttpFetcher: Send + Sync { fn fetch_text(&self, url: &str) -> Result<String, RagError>; fn download_to_path(&self, url: &str, dest: &Path) -> Result<(), RagError>; }` (assíncrono ou blocking em `spawn_blocking` — `async_trait` ou `Pin<Box<dyn Future>>` limpo sem dependências extras!)
  - `KnowledgePackUpdater::new(db_path: PathBuf, fetcher: Arc<dyn PackHttpFetcher>, store: Arc<dyn KnowledgeStore>)`
  - `pub fn bootstrap_seed_pack_if_missing(seed_path: &Path, target_path: &Path) -> Result<bool, RagError>`
  - IPC commands em `commands/rag.rs`:
    - `rag_search(query: KnowledgeSearchQuery) -> Result<KnowledgeSearchResult, String>`
    - `rag_lookup_entity(name: String, limit: Option<usize>) -> Result<EntityLookupResult, String>`
    - `rag_get_pack_status() -> Result<PackStatus, String>`
    - `rag_check_update() -> Result<PackUpdateInfo, String>`
    - `rag_install_update() -> Result<PackStatus, String>`

- [ ] **Step 1: Write failing unit tests for SHA-256 verification, schema guard, atomic swap, and seed bootstrap**

Em `src-tauri/src/rag/updater.rs`:
- `test_updater_rejects_sha256_mismatch_and_preserves_existing_pack` *(Review Focus #2)*: cria `knowledge.sqlite` v1 válido, mock `PackHttpFetcher` entregando bytes adulterados cujo SHA-256 não bate com `manifest.sha256` → retorna `Err(RagError::ChecksumMismatch { .. })`, remove arquivo `.tmp`, e `knowledge.sqlite` original permanece intacto com v1.
- `test_updater_rejects_invalid_sqlite_schema_and_preserves_existing_pack` *(Review Focus #2)*: mock entrega arquivo com SHA-256 válido porém sem tabelas obrigatórias (`chunks_fts` / `passive_nodes`) → retorna `Err(RagError::InvalidPackSchema(_))` e preserva o v1 intacto.
- `test_updater_installs_valid_pack_atomically_and_reloads_store`: mock entrega `knowledge.sqlite` v2 válido com SHA-256 correto → substitui `knowledge.sqlite`, chama `store.reload()`, e `store.status().pack_version == Some("2.0.0")`.
- `test_bootstrap_seed_pack_copies_only_when_target_missing`: copia seed se destino não existe, e NÃO sobrescreve se destino já existe.

- [ ] **Step 2: Run Rust tests to verify RED**

Run: `cargo test --manifest-path src-tauri/Cargo.toml rag::updater`
Expected: FAIL.

- [ ] **Step 3: Implement `rag/updater.rs`, `commands/rag.rs`, `AppState` wiring, and `lib.rs` bootstrap**

- Validar todas as 7 tabelas obrigatórias no SQLite temporário antes do rename (`pack_metadata`, `chunks`, `chunks_fts`, `chunk_embeddings`, `passive_nodes`, `item_bases`, `mod_pools`, `skill_gems`), fechar a conexão temporária, fechar conexão ativa do `SqliteKnowledgeStore` (Windows bloqueia rename de arquivo aberto!), efetuar swap seguro (`backup` → `rename` → limpar backup; restaurar backup se falhar) e recarregar o store!
- Registrar os 5 comandos IPC em `lib.rs` e chamar `bootstrap_seed_pack_if_missing` no `setup` usando `app.path().resource_dir()`.

- [ ] **Step 4: Run Rust tests and Clippy to verify GREEN**

Run: `cargo test --manifest-path src-tauri/Cargo.toml; cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`
Expected: PASS com 0 warnings.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/
git commit -m "feat(rag): add SHA-256 KnowledgePackUpdater, atomic Windows swap, seed bootstrap, and IPC commands"
```

---

### Task 4: Rust `web_search` Module (`OfficialPoe2WebProvider`, `Tavily`, `Brave`, Router & IPC)

**Files:**
- Create: `src-tauri/src/web_search/mod.rs`
- Create: `src-tauri/src/web_search/official_poe2.rs`
- Create: `src-tauri/src/web_search/tavily.rs`
- Create: `src-tauri/src/web_search/brave.rs`
- Create: `src-tauri/src/commands/web_search.rs`
- Modify: `src-tauri/src/commands/mod.rs`
- Modify: `src-tauri/src/state.rs`
- Modify: `src-tauri/src/lib.rs`

**Interfaces:**
- Consumes: `WebSearchProviderId` (`types.rs`), `SecretStore` + `ProviderSecretId::{Tavily, Brave}` (`secrets/mod.rs`), `SettingsRepository`.
- Produces:
  - `pub struct WebSearchResult { pub title: String, pub url: String, pub snippet: String, pub source: String }` (`#[serde(rename_all = "camelCase")]`)
  - `pub struct WebSearchResponse { pub provider: WebSearchProviderId, pub results: Vec<WebSearchResult> }` (`#[serde(rename_all = "camelCase")]`)
  - `pub enum WebSearchError { EmptyQuery, MissingApiKey(WebSearchProviderId), RateLimited(String), Timeout(String), Network(String), Parse(String) }`
  - `pub trait HttpTextClient: Send + Sync` (pequena trait injetável para testes unitários 100% offline sem servidor real!) + `ReqwestHttpClient` (timeout padrão 10s, User-Agent `ExileCompanion/0.1.0`).
  - `pub trait WebSearchProvider: Send + Sync { fn id(&self) -> WebSearchProviderId; fn search(&self, query: &str, max_results: usize, api_key: Option<&str>) -> Result<Vec<WebSearchResult>, WebSearchError>; }`
  - `WebSearchRouter`: escolhe provedor registrado por `WebSearchProviderId`, busca chave em `SecretStore` quando BYOK (`Tavily`/`Brave`), redige segredos de mensagens de erro (**Review Focus #4**).
  - IPC command `web_search(query: String, max_results: Option<usize>) -> Result<WebSearchResponse, String>` (executado via `tokio::task::spawn_blocking` para nunca travar a thread de UI).

- [ ] **Step 1: Write failing unit tests for Official PoE 2, Tavily, Brave, and Router error handling**

Em `src-tauri/src/web_search/`:
- `test_official_poe2_provider_parses_mediawiki_json_and_strips_html_tags`: fixture JSON real do formato MediaWiki (`query.search[].{title, snippet}`) com `<span class="searchmatch">Spirit</span>` → retorna URL `https://www.poe2wiki.net/wiki/...` e snippet limpo sem tags HTML.
- `test_official_poe2_provider_tolerates_announcements_failure_when_wiki_succeeds`: se o feed oficial falhar mas a wiki responder, retorna os resultados da wiki sem falhar a busca.
- `test_tavily_and_brave_providers_parse_results_and_redact_keys_on_error` *(Review Focus #4)*: verifica parsing de JSON Tavily e Brave, verifica `Err(WebSearchError::MissingApiKey(_))` quando `api_key` está vazia, e verifica que se o corpo HTTP de erro ecoar a API key, ela é redatada (`[REDACTED]`) antes de subir ao frontend.
- `test_web_search_router_rejects_empty_query_and_routes_by_active_setting`: verifica roteamento por `AppSettings.web_search_provider` e erro `EmptyQuery` para string em branco.

- [ ] **Step 2: Run Rust tests to verify RED**

Run: `cargo test --manifest-path src-tauri/Cargo.toml web_search`
Expected: FAIL.

- [ ] **Step 3: Implement `web_search/{mod,official_poe2,tavily,brave}.rs`, `commands/web_search.rs`, and wire in `AppState` + `lib.rs`**

- `official_poe2.rs`: consulta `https://www.poe2wiki.net/w/api.php?action=query&list=search&srsearch=...&srlimit=...&format=json` + feed oficial `https://www.pathofexile.com/news/rss` filtrando termos relevantes a PoE 2/query, com strip simples e seguro de tags HTML/entidades básicas.
- `tavily.rs`: `POST https://api.tavily.com/search` (`{ api_key, query, max_results, search_depth: "basic" }`).
- `brave.rs`: `GET https://api.search.brave.com/res/v1/web/search?q=...&count=...` com header `X-Subscription-Token`.

- [ ] **Step 4: Run Rust tests and Clippy to verify GREEN**

Run: `cargo test --manifest-path src-tauri/Cargo.toml; cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`
Expected: PASS com 0 warnings.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/
git commit -m "feat(web-search): add reliable zero-key PoE2 official search and BYOK Tavily/Brave providers"
```

---

### Task 5: Offline `knowledge-pipeline/`, Initial PoE 2 Seed Pack & GitHub Actions Workflow

**Files:**
- Create: `knowledge-pipeline/package.json`
- Create: `knowledge-pipeline/tsconfig.json`
- Create: `knowledge-pipeline/src/schema.ts`
- Create: `knowledge-pipeline/src/chunker.ts`
- Create: `knowledge-pipeline/src/wikiFetcher.ts`
- Create: `knowledge-pipeline/src/builder.ts`
- Create: `knowledge-pipeline/src/builder.test.ts`
- Create: `knowledge-pipeline/src/cli.ts`
- Create: `knowledge-pipeline/seed/mechanics/poe2-vs-poe1-differences.md`
- Create: `knowledge-pipeline/seed/mechanics/spirit-and-gems.md`
- Create: `knowledge-pipeline/seed/mechanics/defenses-and-ailments.md`
- Create: `knowledge-pipeline/seed/mechanics/crafting-fundamentals.md`
- Create: `knowledge-pipeline/seed/mechanics/campaign-and-atlas.md`
- Create: `knowledge-pipeline/seed/structured/passive_nodes.json`
- Create: `knowledge-pipeline/seed/structured/item_bases.json`
- Create: `knowledge-pipeline/seed/structured/mod_pools.json`
- Create: `knowledge-pipeline/seed/structured/skill_gems.json`
- Create: `src-tauri/resources/knowledge-seed.sqlite` (gerado pelo próprio CLI!)
- Create: `.github/workflows/build-knowledge-pack.yml`
- Modify: `src-tauri/tauri.conf.json` (`bundle.resources: ["resources/knowledge-seed.sqlite"]`)

**Interfaces:**
- Consumes: schema exato exigido por `SqliteKnowledgeStore` e `KnowledgePackUpdater` (Tasks 2–3).
- Produces:
  - CLI `npm --prefix knowledge-pipeline run build-pack -- --patch <patch> --out <dir> [--fetch-wiki]` gerando `poe2-knowledge-<patch>.sqlite` e `manifest.json` compatíveis 100% com `PackManifest`.
  - Pacote seed funcional `src-tauri/resources/knowledge-seed.sqlite` para uso offline imediato no Dia 1 (e testado diretamente contra `SqliteKnowledgeStore` em Rust!).

- [ ] **Step 1: Write failing tests for `knowledge-pipeline` chunking, schema generation, and SHA-256 manifest**

Em `knowledge-pipeline/src/builder.test.ts` (usando `node:test` ou `vitest` + `node:sqlite`):
- `chunks markdown files by heading with category, patch, and source metadata`.
- `builds valid knowledge sqlite with all 8 required tables, working FTS5 search, structured records, and matching SHA-256 manifest`.
- `excludes any non-open third-party domains and enforces PoE 2 patch metadata`.

- [ ] **Step 2: Run pipeline tests to verify RED**

Run: `npm --prefix knowledge-pipeline test`
Expected: FAIL.

- [ ] **Step 3: Implement `knowledge-pipeline`, author open PoE 2 seed files, generate `knowledge-seed.sqlite`, and add CI workflow**

- Usar `node:sqlite` (`DatabaseSync`) nativo do Node 26 (zero `better-sqlite3` / zero compilação nativa extra!).
- Escrever conteúdo autoral factual e conciso de PoE 2 nos 5 arquivos `.md` de `seed/mechanics/` e nos 4 JSONs estruturados em `seed/structured/`.
- Executar o CLI para gerar `src-tauri/resources/knowledge-seed.sqlite` e adicionar um teste de integração em `src-tauri/src/rag/sqlite_store.rs` abrindo `resources/knowledge-seed.sqlite` real para provar compatibilidade binária exata entre o pipeline Node e o motor Rust!
- Criar `.github/workflows/build-knowledge-pack.yml` (disparo `workflow_dispatch` com input `patch` para construir e anexar `.sqlite` + `manifest.json` a um GitHub Release).

- [ ] **Step 4: Run pipeline tests + Rust integration test to verify GREEN**

Run: `npm --prefix knowledge-pipeline test; cargo test --manifest-path src-tauri/Cargo.toml rag`
Expected: PASS com 0 erros e 0 warnings.

- [ ] **Step 5: Commit**

```bash
git add knowledge-pipeline/ src-tauri/resources/knowledge-seed.sqlite src-tauri/tauri.conf.json src-tauri/src/rag/ .github/
git commit -m "feat(rag): add offline knowledge-pipeline, open PoE2 seed pack, and GitHub Release workflow"
```

---

### Task 6: TypeScript Tool Calling Across `LlmProvider` Adapters + Typed `RagPort` & `WebSearchPort`

**Files:**
- Create: `src/domain/rag.ts`
- Create: `src/domain/webSearch.ts`
- Modify: `src/domain/llm.ts`
- Modify: `src/domain/ports.ts`
- Create: `src/infrastructure/ipc/ragClient.ts`
- Create: `src/infrastructure/ipc/webSearchClient.ts`
- Modify: `src/infrastructure/llm/openaiProvider.ts`
- Modify: `src/infrastructure/llm/geminiProvider.ts`
- Modify: `src/infrastructure/llm/anthropicProvider.ts`
- Modify: `src/infrastructure/llm/ollamaProvider.ts`
- Modify: `src/infrastructure/llm/providers.test.ts`

**Interfaces:**
- Consumes: comandos IPC Rust das Tasks 3–4 (`rag_*`, `web_search`).
- Produces:
  - `ToolDefinition { name: string; description: string; parametersSchema: Record<string, unknown> }`
  - `ToolCall { id: string; name: string; arguments: Record<string, unknown> }`
  - `LlmMessage` estendido: suporta `role: 'tool'` com `toolCallId?: string`, `toolName?: string`, e `role: 'assistant'` com `toolCalls?: ToolCall[]`.
  - `LlmRequest.tools?: ToolDefinition[]` e `LlmResponse.toolCalls?: ToolCall[]`.
  - `RagPort` (`search`, `lookupEntity`, `getPackStatus`, `checkUpdate`, `installUpdate`) + `TauriRagClient`.
  - `WebSearchPort` (`search`) + `TauriWebSearchClient`.

- [ ] **Step 1: Write failing tests for tool calling across OpenAI, Gemini, Anthropic, and Ollama providers**

Em `src/infrastructure/llm/providers.test.ts`:
- `OpenAiProvider serializes tools and accumulates streamed delta tool_calls into LlmResponse.toolCalls`.
- `GeminiProvider serializes functionDeclarations and parses functionCall parts into LlmResponse.toolCalls`.
- `AnthropicProvider serializes tools and accumulates input_json_delta tool_use blocks into LlmResponse.toolCalls`.
- `OllamaProvider serializes tools and parses message.tool_calls; reports supportsTools: false for tiny/legacy text-only models (e.g. llama3.2:1b, phi3:mini) and true for tool-capable models (e.g. qwen2.5:7b, qwen2.5vl:7b, llama3.1:8b)`.

- [ ] **Step 2: Run Vitest to verify RED**

Run: `npm test -- --run src/infrastructure/llm/providers.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement domain RAG/WebSearch types, typed IPC clients, and tool calling in all 4 LLM adapters**

Garantir compatibilidade 100% retroativa com chamadas sem `tools` (todos os 12 testes existentes de `providers.test.ts` devem continuar passando sem alteração!).

- [ ] **Step 4: Run typecheck and Vitest to verify GREEN**

Run: `npm run typecheck; npm test -- --run`
Expected: 0 TS errors, todos os testes passando.

- [ ] **Step 5: Commit**

```bash
git add src/domain/ src/infrastructure/
git commit -m "feat(infra): add LLM tool calling across all providers and typed RagPort/WebSearchPort IPC clients"
```

---

### Task 7: TypeScript `ToolRegistry`, `ContextBudgetManager` & Dual-Mode `ChatOrchestrator`

**Files:**
- Create: `src/application/toolRegistry.ts`
- Create: `src/application/toolRegistry.test.ts`
- Create: `src/application/contextBudgetManager.ts`
- Create: `src/application/contextBudgetManager.test.ts`
- Modify: `src/application/systemPromptComposer.ts`
- Modify: `src/application/systemPromptComposer.test.ts`
- Modify: `src/application/chatOrchestrator.ts`
- Modify: `src/application/chatOrchestrator.test.ts`

**Interfaces:**
- Consumes: `RagPort`, `WebSearchPort`, `LlmProvider`, `ToolDefinition`, `ToolCall`, `MessageCitation`, `AppSettings` (somente `src/domain/*` — DIP estrito!).
- Produces:
  - `ContextBudgetManager`:
    - `allocateContext(params: { contextWindow?: number; ragChunks: KnowledgeChunk[]; webResults: WebSearchResult[] }): { formattedBlock: string; citations: MessageCitation[]; truncated: boolean }`
    - Usa orçamento compacto (~4.000 chars) quando `contextWindow <= 8192` e expandido (~14.000 chars) para modelos amplos, sempre priorizando chunks mais bem ranqueados.
  - `ToolRegistry`:
    - Registra tools (`search_poe2_knowledge`, `lookup_game_entity`, `search_web`) atrás de interface `AgentTool` (OCP — Fases 3 e 4 plugarão `price_check_item` e `get_active_character` sem alterar `ChatOrchestrator`!).
    - `getActiveDefinitions(flags: { ragEnabled: boolean; webSearchEnabled: boolean }): ToolDefinition[]`
    - `execute(call: ToolCall): Promise<{ output: string; citations: MessageCitation[] }>`
  - `ChatOrchestrator`:
    - Estende `SendMessageParams` com `onToolStatus?: (status: string | null) => void` e `ragEnabledOverride?: boolean` / `webSearchEnabledOverride?: boolean` (ou lê de `settings`).
    - **Modo Agentic:** quando `settings.orchestrationMode === 'auto'` && `capabilities.supportsTools` && há tools ativas — executa até `MAX_TOOL_ROUNDS = 3` rodadas de tool calls, reportando `onToolStatus`, acumulando e deduplicando `citations`, e na 4ª chamada envia sem `tools` forçando a resposta final (**Review Focus #5**).
    - **Modo Determinístico:** quando `settings.orchestrationMode === 'deterministicLight'` || `!capabilities.supportsTools` — pré-recupera RAG (se `ragEnabled`) e Web Search (se `webSearchEnabled`, tolerando falha de busca web com aviso em contexto em vez de quebrar o chat!), aplica `ContextBudgetManager`, injeta bloco `<retrieved_context>` no prompt e faz 1 chamada streaming limpa.
    - Persiste `citations` deduplicadas em `assistantMessage`.

- [ ] **Step 1: Write failing unit tests for `ContextBudgetManager`, `ToolRegistry`, and Dual-Mode `ChatOrchestrator`**

- `contextBudgetManager.test.ts`: verifica corte rigoroso dentro do orçamento para modelo local `4096` tokens (**Review Focus #5**), preservação de citações apenas dos itens que couberam no bloco, e saída vazia quando sem resultados.
- `toolRegistry.test.ts`: verifica filtragem de tools conforme `ragEnabled`/`webSearchEnabled`, execução de `search_poe2_knowledge` e `lookup_game_entity`, e tratamento limpo de erro em `search_web` sem lançar exceção não tratada.
- `chatOrchestrator.test.ts`:
  - `runs agentic tool loop, invokes RAG/Web tools, deduplicates citations, and persists them on assistantMessage`.
  - `caps infinite tool-calling loop at MAX_TOOL_ROUNDS = 3 and forces a final text answer` *(Review Focus #5)*.
  - `uses deterministic pre-retrieval mode when model has supportsTools: false or orchestrationMode is deterministicLight` *(Review Focus #5)*.
  - `continues chat gracefully when deterministic web search fails (e.g. missing BYOK key), surfacing fallback note` *(Review Focus #4)*.

- [ ] **Step 2: Run Vitest to verify RED**

Run: `npm test -- --run src/application/`
Expected: FAIL.

- [ ] **Step 3: Implement `ContextBudgetManager`, `ToolRegistry`, updated `SystemPromptComposer`, and Dual-Mode `ChatOrchestrator`**

Garantir que todos os 9 testes anteriores de `chatOrchestrator.test.ts` (sem RAG/Web ou com defaults) continuem passando!

- [ ] **Step 4: Run typecheck and Vitest to verify GREEN**

Run: `npm run typecheck; npm test -- --run`
Expected: 0 TS errors, todos os testes passando.

- [ ] **Step 5: Commit**

```bash
git add src/application/
git commit -m "feat(app): add ToolRegistry, ContextBudgetManager, and dual-mode RAG/Web ChatOrchestrator"
```

---

### Task 8: React UI — `[RAG]` & `[Web]` Composer Toggles, Source Citations, Retrieval Status & Settings

**Files:**
- Modify: `src/ui/store/useAppStore.ts`
- Modify: `src/App.tsx`
- Modify: `src/ui/components/ChatPanel.tsx`
- Modify: `src/ui/components/MessageBubble.tsx`
- Modify: `src/ui/components/SettingsModal.tsx`
- Modify: `src/ui/App.test.tsx`

**Interfaces:**
- Consumes: `RagPort`, `WebSearchPort`, `ToolRegistry`, `ContextBudgetManager`, `ChatOrchestrator` das Tasks 6–7.
- Produces: UI completa da Fase 2 responsiva tanto na aba lateral (`440px`) quanto na janela solta (`900px+`), sem chamadas diretas a `invoke` em componentes React.

- [ ] **Step 1: Write failing UI tests in `src/ui/App.test.tsx`**

Adicionar testes com React Testing Library + portas mockadas:
- `toggles RAG and Web Search pills in ChatPanel and persists settings`: clicar nos pills `[RAG]` e `[Web]` atualiza estado e chama `storagePort.updateSettings`.
- `renders source citation chips under assistant messages`: mensagem com `citations` exibe badges `RAG` / `Web` com título e link/botão de cópia.
- `displays RAG pack status and installs update from SettingsModal`: clicar em `"Verificar atualizações"` exibe nova versão e clicar em `"Instalar atualização"` chama `ragPort.installUpdate()` atualizando o patch exibido.
- `saves Tavily/Brave search API keys via secretsPort only and never in AppSettings` *(Review Focus #1 / #4)*: selecionar `Tavily (BYOK)` em Busca Web e salvar chave chama `secretsPort.saveApiKey('tavily', ...)` sem incluir chave em `storagePort.updateSettings`.
- `allows toggling orchestration mode between Auto and Local Light in SettingsModal`.

- [ ] **Step 2: Run Vitest to verify RED**

Run: `npm test -- --run src/ui/App.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement store extensions and UI components**

- `useAppStore.ts`: injetar `rag: RagPort` e `webSearch: WebSearchPort` em `AppDependencies` (com `ToolRegistry` + `ContextBudgetManager` montados na composição em `App.tsx`); carregar `ragPackStatus` e status das chaves `tavily`/`brave` em `initialize()`; expor `toolStatus`, `ragPackStatus`, `ragUpdateInfo`, `isCheckingRagUpdate`, `isInstallingRagUpdate`, `toggleRag()`, `toggleWebSearch()`, `checkRagUpdate()`, `installRagUpdate()`.
- `ChatPanel.tsx`: pills compactos `[RAG]` e `[Web]` no composer (com tooltip indicando o provedor ativo), indicador discreto de `toolStatus` durante streaming (`"Consultando base PoE 2..."` / `"Pesquisando na web..."`).
- `MessageBubble.tsx`: barra compacta de citações abaixo da resposta da IA (`RAG` em âmbar, `Web` em azul discreto, título + domínio/URL clicável ou copiável).
- `SettingsModal.tsx`: 3 novas subseções limpas (Base de Conhecimento RAG PoE 2, Busca Web zero-chave/BYOK, e Modo de Execução IA `Automático` vs `Local Leve`).

- [ ] **Step 4: Run typecheck, Vitest, and Vite production build**

Run: `npm run typecheck; npm test -- --run; npm run build`
Expected: PASS com 0 erros.

- [ ] **Step 5: Commit**

```bash
git add src/
git commit -m "feat(ui): add RAG/Web toggles, live retrieval status, citations, and knowledge/search settings"
```

---

### Task 9: Phase 2 End-to-End Verification, Clippy, Tauri Debug Build & README Update

**Files:**
- Modify: `README.md`

**Interfaces:**
- Consumes: entrega completa das Tasks 1–8.
- Produces: verificação ponta a ponta verde (TS + Node pipeline + Rust + Clippy + Tauri debug `.exe`) e `README.md` atualizado refletindo Fase 1 + Fase 2 concluídas.

- [ ] **Step 1: Run complete Phase 2 verification suite**

Run:
- `npm run typecheck`
- `npm test -- --run`
- `npm run build`
- `npm --prefix knowledge-pipeline test`
- `cargo test --manifest-path src-tauri/Cargo.toml`
- `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`
- `npm run tauri -- build --debug --no-bundle`
Expected: 0 erros, 0 warnings, executável `src-tauri/target/debug/exile-companion.exe` gerado com recurso `knowledge-seed.sqlite`.

- [ ] **Step 2: Update `README.md` for Phase 2**

Documentar: motor RAG híbrido (FTS5 + ONNX opcional `multilingual-e5-small`), uso do `knowledge-pipeline/` para gerar novos pacotes por patch, busca web zero-chave (`poe2wiki.net` + anúncios oficiais) e BYOK (`Tavily` / `Brave`), modo Dual-Mode (`Automático` vs `Local Leve`), e atualizar status do roadmap (Fases 1 e 2 entregues; Fases 3 e 4 próximas).

- [ ] **Step 3: Commit**

```bash
git add README.md
git commit -m "docs: update README for Phase 2 hybrid RAG, web search, and dual-mode orchestration"
```

---

## Self-Review Notes (Completed)

- **Spec coverage (Fase 2):** `SqliteKnowledgeStore` híbrido FTS5 + ONNX `multilingual-e5-small` em CPU + tabelas estruturadas (Task 2), `KnowledgePackUpdater` com SHA-256 e swap atômico isolado de `user-data.sqlite` (Task 3), `knowledge-pipeline/` aberto/oficial + GitHub Actions (Task 5), `WebSearchProvider` zero-chave oficial + Tavily/Brave BYOK em Windows Credential Manager (Tasks 1, 4), `ToolRegistry` + `ContextBudgetManager` + `ChatOrchestrator` dual-mode (Tasks 6, 7), toggles `[RAG]`/`[Web]` + citações + configurações (Task 8), verificação e docs (Task 9).
- **Review Focus coverage:** todos os 5 cenários críticos têm testes explícitos nas tasks donas do código (Tasks 2, 3, 4, 7).
- **Type & IPC consistency:** `ProviderSecretId` (`tavily`, `brave`), `WebSearchProviderId` (`official-poe2`, `tavily`, `brave`), `OrchestrationMode` (`auto`, `deterministicLight`), `MessageCitation`, `KnowledgeSearchQuery`/`Result`, `PackStatus`/`PackUpdateInfo` alinhados entre Rust (`camelCase`) e TypeScript.
