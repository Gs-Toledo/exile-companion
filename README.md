# Exile Companion

Assistente desktop **open-source**, **local-first** e **100% passivo** para **Path of Exile 2**, construído com **Tauri v2 + Rust + React/TypeScript**.

Projetado para rodar de forma discreta na bandeja do sistema (*System Tray*) com consumo mínimo de recursos durante o jogo, oferecendo um painel lateral sobreposto (*overlay*) ou uma janela separada para segundo monitor, captura rápida de tela e chat multimodal com IA local ou em nuvem (**BYOK** — *Bring Your Own Key*).

> **Idioma do projeto / Language note:** A documentação principal está em Português (BR) com termos técnicos e de Path of Exile 2 preservados em inglês. O aplicativo suporta conversa em **Português (BR)** ou **English**, mantendo sempre nomes oficiais de itens, gemas, *keystones* e modificadores em inglês.

---

## Conformidade com os Termos de Serviço da GGG (100% Passivo)

O **Exile Companion** foi arquitetado em conformidade estrita com os Termos de Serviço da Grinding Gear Games (Seção 7):

- **Zero leitura de memória:** nunca lê a memória do processo do Path of Exile 2.
- **Zero injeção ou modificação:** não injeta DLLs, não intercepta *DirectX/Vulkan* e não altera arquivos do jogo.
- **Zero automação de gameplay:** não envia cliques, teclas ou macros multi-ação ao cliente do jogo.
- **Interação exclusivamente passiva:** utiliza apenas recursos padrão do sistema operacional e APIs oficiais/públicas — captura de tela passiva, leitura do clipboard após `Ctrl+C` do próprio jogador e requisições HTTP padrão.

> **Dica de exibição:** Para usar o modo **Overlay Lateral** por cima do jogo, execute o Path of Exile 2 em **Windowed Fullscreen**. No modo **Janela Solta** (2º monitor), funciona com qualquer modo de exibição.

---

## Funcionalidades Entregues

### Fase 1 — Fundação, Overlay e Chat Multimodal

- **Presença discreta na bandeja (*System Tray*):** inicia minimizado na bandeja do sistema; fechar (`X`) ou pressionar `Esc` no modo overlay oculta a janela de volta para a bandeja sem encerrar o app (encerramento explícito via menu da bandeja).
- **Dois modos de janela integrados:**
  - **Overlay Lateral (`Alt+Space`):** janela sem bordas (*always-on-top*), ancorável à direita ou à esquerda, com opacidade ajustável e detecção segura de conflitos de atalho.
  - **Janela Solta (2º Monitor):** alternância instantânea no cabeçalho preservando histórico, tamanho e posição entre sessões (inclusive em cenários *mixed-DPI* e desconexão de monitores).
- **Captura de tela passiva (`Alt+S`):** captura da tela principal ou recorte interativo de região (`SnippingOverlay`), com redimensionamento automático (máx. `1600px` no maior lado em PNG) anexado diretamente ao chat.
- **Cofre nativo de credenciais:** chaves de API armazenadas exclusivamente no **Windows Credential Manager** via `keyring` (`KeyringSecretStore`), nunca gravadas em `localStorage`, SQLite ou arquivos JSON em texto puro.
- **Chat multimodal com streaming e persistência local:**
  - **Modelos locais:** **Ollama** e servidores locais compatíveis com a API OpenAI (**OpenAI-Compatible Local**).
  - **Provedores em nuvem (BYOK):** **Google Gemini**, **OpenAI**, **Anthropic** e **OpenRouter**.
  - **Guarda de capacidade visual:** bloqueia o envio de imagens quando o modelo selecionado não suporta visão, orientando a troca de modelo sem perder o rascunho.
  - **Histórico local:** conversas, anexos e citações persistidos localmente em `user-data.sqlite` (`rusqlite` bundled).
- **Modo de idioma híbrido estrito a PoE 2:** o `SystemPromptComposer` mantém as regras, mecânicas, gemas, *ascendancies* e árvore de passivas estritamente no escopo de **Path of Exile 2** (sem misturar PoE 1), respondendo no idioma escolhido (`pt-BR` ou `en`) com terminologia oficial do jogo em inglês.

### Fase 2 — RAG Local Híbrido, Busca Web Confiável e Orquestração Dual

- **Motor RAG Local Híbrido (`knowledge.sqlite`):**
  - Banco de conhecimento isolado de `user-data.sqlite` e inicializado automaticamente na primeira execução a partir de `resources/knowledge-seed.sqlite` (`bootstrap_seed_pack_if_missing`).
  - **Busca híbrida (FTS5 + ONNX opcional em CPU):** combina `FTS5` (BM25 com sanitização segura de consulta em `query_sanitizer.rs`) e embeddings opcionais `intfloat/multilingual-e5-small` (384 dimensões) via `fastembed` (`LazyFastEmbedQueryEmbedder`), fundindo rankings com *Reciprocal Rank Fusion* (`fuse_rrf`). Por padrão, o modo vetorial fica desativado para consumir zero GPU/VRAM do Path of Exile 2 e degrada de forma transparente para FTS5 se o modelo ou os vetores não estiverem disponíveis.
  - **Tabelas estruturadas do jogo:** além de `chunks`, `chunks_fts`, `chunk_embeddings` e `pack_metadata`, o pacote inclui `passive_nodes`, `item_bases`, `mod_pools` e `skill_gems` para consultas exatas de entidades (`rag_lookup_entity`).
  - **Atualizações verificadas por SHA-256:** `KnowledgePackUpdater` consulta o `manifest.json` remoto, valida as 8 tabelas obrigatórias, confere tamanho e hash SHA-256 e realiza troca atômica no Windows com serialização via `install_lock`.
- **Pipeline Offline de Conhecimento (`knowledge-pipeline/`):**
  - Constrói pacotes SQLite a partir exclusivamente de fontes abertas/oficiais: guias autorais em Markdown (`seed/mechanics/`), dados estruturados em JSON (`seed/structured/`) e extração opcional da `poe2wiki.net` via API MediaWiki (`--fetch-wiki`, com *allowlist* estrita de domínio).
  - Zero dependências nativas: utiliza `node:sqlite` (`DatabaseSync`) nativo do **Node.js 26+**.
  - Workflow automatizado no GitHub Actions ([`.github/workflows/build-knowledge-pack.yml`](.github/workflows/build-knowledge-pack.yml)) para gerar, validar (esquema, FTS5 e SHA-256) e publicar pacotes no GitHub Releases.
- **Busca Web Confiável (lado Rust, sem CORS):**
  - **Fontes Oficiais PoE 2 (zero-key, padrão):** `OfficialPoe2WebProvider` (`official-poe2`) consulta a API da `poe2wiki.net` e o feed oficial de anúncios (`pathofexile.com/news/rss`).
  - **Provedores BYOK opcionais:** `Tavily` (`tavily`) e `Brave` (`brave`), com chaves armazenadas no Windows Credential Manager e mascaradas em mensagens de erro.
- **Orquestração Dual (`Automático` vs `Local Leve`) e Citações:**
  - **`Automático` (`auto`):** usa *Tool Calling* nativo em todos os provedores suportados (`search_poe2_knowledge`, `lookup_poe2_entity`, `web_search_poe2`), com limite de até `3` rodadas (`MAX_TOOL_ROUNDS`), orçamento limitado de saída por rodada e indicador de status ao vivo no chat.
  - **`Local Leve` (`deterministicLight`):** executa pré-recuperação determinística antes da geração usando `ContextBudgetManager` (`4000` caracteres no orçamento compacto para janelas `<= 8192` tokens como modelos locais 3B–8B, ou `14000` caracteres no orçamento padrão), entregando `<retrieved_context>` enxuto sem depender de *tool calling* do modelo.
  - **Controles na UI:** toggles rápidos de **RAG Local** e **Busca Web** no `ChatPanel`, configuração completa no `SettingsModal` e exibição de fontes/citações (`MessageCitation`) abaixo das respostas em `MessageBubble`.

---

## Roadmap (Fases 3–4)

- **Fase 3 — Itens (`Ctrl+C`), Price Check com Confiança e Craft:**
  - `ItemParser` em inglês para itens copiados do jogo, `ModRelevanceSelector` com seleção interativa de *mods* prioritários pelo usuário e atalho `Alt+D`.
  - `GggTradeProvider` (com *rate-limiter* adaptativo e fallback limpo para o navegador) + `Poe2EconomyProvider` (`poe2scout` / `poe.ninja`) + `PriceEstimator` com **porcentagem de confiança** determinística e análise de craft.
- **Fase 4 — Conta GGG (OAuth 2.1), PoB2 e Diagnóstico de Build:**
  - Autenticação **GGG OAuth 2.1 (PKCE)** + importação de códigos do **Path of Building 2 (PoB2)**.
  - Resolução de árvore de passivas via dados estruturados locais, `BasicDefenseAggregator` e diagnóstico contextual de defesas, DPS, gemas e upgrades de equipamento.

---

## Arquitetura (SOLID em Rust + TypeScript)

O projeto segue uma arquitetura híbrida em camadas com fronteira IPC tipada entre o núcleo nativo (Rust) e a camada de orquestração/interface (TypeScript/React):

### Núcleo Nativo (`src-tauri/src/`)
Cada subsistema é isolado por responsabilidade atrás de *traits* injetadas em `AppState`:
- `window_manager/` — bandeja do sistema, cálculo de layout Overlay/Detached, rastreamento *throttled* de posição (`bounds_tracker`) e registro de atalhos globais com relatório de conflitos (`hotkeys`).
- `capture/` — traits `ScreenCapturer` (`XcapScreenCapturer`) e `ClipboardReader` (`TauriClipboardReader`), além de processamento/normalização de imagem (`image_processor`).
- `secrets/` — trait `SecretStore` implementada por `KeyringSecretStore` (Windows Credential Manager) + `InMemorySecretStore` para testes (chaves de LLM e busca web).
- `storage/` — traits `ChatRepository` e `SettingsRepository` implementadas por `SqliteUserStorage` (`user-data.sqlite`) com migrações idempotentes (`migrations.rs`).
- `rag/` — trait `KnowledgeStore` (`SqliteKnowledgeStore` em `knowledge.sqlite`), `LazyFastEmbedQueryEmbedder` (`embedder.rs`), fusão RRF (`hybrid.rs`), sanitização FTS5 (`query_sanitizer.rs`) e `KnowledgePackUpdater` (`updater.rs`).
- `web_search/` — `WebSearchRouter` com `OfficialPoe2WebProvider` (`official_poe2.rs`), `TavilySearchProvider` (`tavily.rs`) e `BraveSearchProvider` (`brave.rs`).
- `commands/` — comandos Tauri finos (`window`, `capture`, `secrets`, `storage`, `rag`, `web_search`) que validam entradas, delegam aos serviços em `AppState` e retornam DTOs `camelCase`.

### Pipeline Offline (`knowledge-pipeline/`)
- `knowledge-pipeline/src/` — construtor offline em TypeScript (`builder.ts`, `chunker.ts`, `schema.ts`, `wikiFetcher.ts`, `cli.ts`) usando `node:sqlite` (Node 26+) para gerar o pacote SQLite e o `manifest.json` com SHA-256.

### Frontend e Orquestração (`src/`)
Separado estritamente em quatro camadas sem dependências circulares:
- `src/domain/` — entidades puras (`chat.ts`, `rag.ts`, `webSearch.ts`, `settings.ts`), constantes, erros tipados (`LlmError`) e contratos/portas (`LlmProvider`, `ProviderLookup`, `StoragePort`, `SecretsPort`, `CapturePort`, `WindowPort`, `RagPort`, `WebSearchPort`).
- `src/application/` — casos de uso puros: `ChatOrchestrator` (streaming, guarda de visão, modo `auto` com *tool calling* e modo `deterministicLight`, cancelamento com `AbortSignal`, persistência), `ToolRegistry`, `ContextBudgetManager` e `SystemPromptComposer`.
- `src/infrastructure/` — adaptadores concretos de `LlmProvider` (`OllamaProvider`, `OpenAiProvider` para OpenAI/OpenRouter/Local, `GeminiProvider`, `AnthropicProvider`, parser SSE compartilhado, `LlmProviderRegistry`) com suporte a *tool calling* e clientes IPC tipados (`ipc/`).
- `src/ui/` — estado global com **Zustand** (`useAppStore.ts` / `createAppStore`) e componentes React/Tailwind (`ChatPanel`, `HeaderBar`, `MessageBubble`, `SettingsModal`, `SnippingOverlay`).

Documentação de design e planos detalhados:
- [Documento de Design](docs/superpowers/specs/2026-12-22-exile-companion-design.md)
- [Plano da Fase 1](docs/superpowers/plans/2026-12-22-phase1-foundation-overlay-chat.md)
- [Plano da Fase 2](docs/superpowers/plans/2026-12-23-phase2-rag-web-search.md)

---

## Requisitos de Desenvolvimento e Build

### Pré-requisitos (Windows 10 / 11)
1. **Node.js** (LTS 20+ para o frontend; **Node.js 26+** necessário para `knowledge-pipeline` devido ao `node:sqlite`) e `npm`.
2. **Rust** (toolchain `stable` via `rustup`).
3. **Visual Studio Build Tools** com a carga de trabalho **"Desktop development with C++"** (necessária para compilar crates nativas no Windows).
4. **Microsoft Edge WebView2 Runtime** (já incluso no Windows 11; disponível via instalador oficial no Windows 10).

### Comandos Principais

```powershell
# Instalar dependências do frontend
npm install

# Rodar em modo desenvolvimento (Vite + Tauri desktop)
npm run tauri dev

# Verificação de tipos TypeScript
npm run typecheck

# Testes unitários e de UI (Vitest)
npm test -- --run

# Build de produção do frontend
npm run build

# Testes e geração local do pacote de conhecimento (requer Node 26+)
npm --prefix knowledge-pipeline test
npm --prefix knowledge-pipeline run build-pack

# Testes do núcleo Rust
cargo test --manifest-path src-tauri/Cargo.toml

# Lint estrito do núcleo Rust (Clippy)
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings

# Compilar executável desktop em modo debug (sem gerador de instalador)
npm run tauri -- build --debug --no-bundle

# Gerar build/instalador de produção completo
npm run tauri build
```

---

## Licença

Distribuído sob a licença **MIT**. Consulte o arquivo [LICENSE](LICENSE) para mais detalhes.
