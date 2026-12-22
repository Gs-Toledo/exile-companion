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

## Funcionalidades Entregues (Fase 1 — Fundação, Overlay e Chat Multimodal)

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
  - **Histórico local:** conversas, anexos e preferências persistidos localmente em `user-data.sqlite` (`rusqlite` bundled).
- **Modo de idioma híbrido estrito a PoE 2:** o `SystemPromptComposer` mantém as regras, mecânicas, gemas, *ascendancies* e árvore de passivas estritamente no escopo de **Path of Exile 2** (sem misturar PoE 1), respondendo no idioma escolhido (`pt-BR` ou `en`) com terminologia oficial do jogo em inglês.

---

## Roadmap (Fases 2–4)

- **Fase 2 — RAG Local Híbrido + Busca Web Confiável:**
  - Motor `SqliteKnowledgeStore` combinando `FTS5` (BM25) + busca vetorial com embeddings ONNX leves pré-computados por patch via pipeline externo (`knowledge-pipeline/`) e `KnowledgePackUpdater`.
  - Provedores de busca web em Rust (sem CORS): fontes abertas/oficiais (`poe2wiki.net`, notas de patch oficiais) sem necessidade de chave + provedores BYOK opcionais (Tavily / Brave).
  - Modos **Agentic** (*tool calling*) e **Determinístico** (pré-recuperação automática com orçamento de tokens para modelos locais leves).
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
- `secrets/` — trait `SecretStore` implementada por `KeyringSecretStore` (Windows Credential Manager) + `InMemorySecretStore` para testes.
- `storage/` — traits `SettingsStore` e `ConversationStore` implementadas por `SqliteUserStorage` com migrações idempotentes (`migrations.rs`).
- `commands/` — comandos Tauri finos (`window`, `capture`, `secrets`, `storage`) que validam entradas, delegam aos serviços em `AppState` e retornam DTOs `camelCase`.

### Frontend e Orquestração (`src/`)
Separado estritamente em quatro camadas sem dependências circulares:
- `src/domain/` — entidades puras, constantes, erros tipados (`LlmError`) e contratos/portas (`LlmProvider`, `ProviderLookup`, `StoragePort`, `SecretsPort`, `CapturePort`, `WindowPort`).
- `src/application/` — casos de uso puros: `ChatOrchestrator` (streaming, guarda de visão, cancelamento com `AbortSignal`, persistência) e `SystemPromptComposer`.
- `src/infrastructure/` — adaptadores concretos de `LlmProvider` (`OllamaProvider`, `OpenAiProvider` para OpenAI/OpenRouter/Local, `GeminiProvider`, `AnthropicProvider`, parser SSE compartilhado, `LlmProviderRegistry`) e clientes IPC tipados (`ipc/`).
- `src/ui/` — estado global com **Zustand** (`useAppStore`) e componentes React/Tailwind (`ChatPanel`, `HeaderBar`, `MessageBubble`, `SettingsModal`, `SnippingOverlay`).

Documentação de design e plano detalhado da Fase 1:
- [Documento de Design](docs/superpowers/specs/2026-12-22-exile-companion-design.md)
- [Plano da Fase 1](docs/superpowers/plans/2026-12-22-phase1-foundation-overlay-chat.md)

---

## Requisitos de Desenvolvimento e Build

### Pré-requisitos (Windows 10 / 11)
1. **Node.js** (LTS 20+ recomendado) e `npm`.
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
