# Exile Companion — Fase 1 (Fundação, Overlay e Chat Multimodal) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Entregar a Fase 1 jogável e testada do **Exile Companion**: um app desktop Tauri v2 open-source em Windows que inicia sempre minimizado na bandeja, abre uma aba lateral por atalho global (`Alt+Space`) com opção de janela solta para 2º monitor, captura prints da tela (`Alt+S`) e conversa via LLM local (Ollama/OpenAI-compatible) ou nuvem (Gemini, OpenAI, Anthropic, OpenRouter) com histórico em SQLite, cofre seguro de chaves e regras de idioma híbrido (PoE 2 em inglês / conversa adaptada).

**Architecture:** Tauri Híbrido (Opção 3 do design) organizado sob princípios **SOLID**. O backend **Rust (`src-tauri/`)** concentra módulos nativos desacoplados atrás de *traits* (`secrets`, `storage`, `capture`, `window_manager`) injetados no `AppState`, expostos por comandos IPC finos. O frontend **TypeScript/React (`src/`)** separa estritamente `domain/` (interfaces puras), `application/` (`ChatOrchestrator`, `SystemPromptComposer`), `infrastructure/` (adaptadores `LlmProvider` + clientes IPC) e `ui/` (componentes React + Zustand). *(Nota de escopo: as Fases 2 — RAG + Busca Web, 3 — Itens/Price Check e 4 — GGG OAuth/PoB2 receberão planos próprios em seguida, apoiados diretamente nas interfaces criadas aqui.)*

**Tech Stack:** Tauri v2, Rust (Edition 2021, `rusqlite` bundled, `keyring`, `xcap`, `image`, `tauri-plugin-global-shortcut`, `tauri-plugin-clipboard-manager`), React 19, TypeScript 5, Vite, Tailwind CSS v4, Zustand, Vitest + React Testing Library, npm.

**Spec:** `C:\Users\Giovanni\.gemini\antigravity-cli\brain\206ebe10-f779-4a89-9324-a9d0a79a1489\poe2-copilot-design.md` (copiado para `docs/superpowers/specs/2026-12-22-poe2-copilot-design.md` na Task 1)

---

## Global Constraints

- **100% passivo (GGG ToS Seção 7):** zero leitura de memória, zero hooks no executável do PoE 2, zero envio automático de cliques/teclas ao jogo.
- **Sempre minimizado por padrão:** inicia oculto na bandeja do sistema (System Tray); clicar em fechar (`X`) ou pressionar `Esc` no modo overlay apenas recolhe para a bandeja (encerramento real somente pelo menu da bandeja).
- **Dois modos de janela:** Aba Lateral (`always-on-top`, sem borda, ancorada à direita ou esquerda, opacidade ajustável) e Janela Solta (janela padrão redimensionável para 2º monitor, preservando conversa e posição).
- **Segurança de credenciais:** chaves de API nunca são gravadas em `localStorage`, `user-data.sqlite` ou arquivos JSON — somente no Windows Credential Manager via trait `SecretStore`.
- **Idioma híbrido:** jogo/termos/itens/skills/mods de PoE 2 sempre preservados em **inglês**; interface e conversa adaptadas ao idioma configurado pelo usuário (`pt-BR` ou `en`).
- **SOLID estrito:** cada módulo/arquivo tem uma única responsabilidade; casos de uso (`application/`) dependem apenas de interfaces (`domain/`), nunca de Tauri `invoke` ou SDKs concretos; novos provedores de LLM entram sem alterar orquestrador ou UI.
- **Open-source e empacotamento limpo:** repositório Git com licença MIT, binário nativo Tauri sem Python/UPX.
- **Pré-requisito de ambiente detectado:** Node v26 / npm 11 / Git / Visual Studio já instalados; **Rust (`rustup` / `cargo`) precisa ser instalado** antes da compilação na Task 1.

## Review Focus

Cinco classes de falha/entrada reais que o design implica e que devem ter testes automatizados explícitos nas respectivas tasks:

1. **Vazamento de API key em storage plaintext:** salvar ou atualizar configurações de provedor não pode gravar a chave em `user-data.sqlite` nem devolvê-la em texto puro em `AppSettings` (testado na Task 2 e Task 8).
2. **Seleção inválida ou nula de região de print (`Alt+S`):** clique sem arrastar (`width == 0 || height == 0`) ou coordenadas fora dos limites do monitor devem retornar erro tipado/clamping seguro sem pânico em Rust (testado na Task 3).
3. **Janela solta salva em 2º monitor desconectado:** se o usuário desconecta o 2º monitor e reabre o app, coordenadas salvas fora dos monitores ativos devem ser reposicionadas dentro do monitor primário (testado na Task 4).
4. **Colisão de atalho global com outro overlay/jogo:** se `Alt+Space` ou `Alt+S` já estiver registrado por outro programa, o app deve inicializar normalmente e retornar aviso estruturado de conflito para reconfiguração (testado na Task 4).
5. **Envio de print em modelo sem visão ou Ollama offline:** anexar imagem com modelo `supportsVision: false` deve falhar rápido antes de chamada de rede (`VISION_NOT_SUPPORTED`), e Ollama desligado deve retornar erro acionável (`PROVIDER_UNREACHABLE`) sem travar a sessão (testado na Task 6 e Task 7).

---

## File Structure

```text
C:\projects\exile-companion\
├── LICENSE                                    # MIT License
├── README.md                                  # Setup, visão geral, aviso GGG ToS, status Fase 1
├── package.json                               # Scripts Vite/Tauri/Vitest/Typecheck
├── tsconfig.json / vite.config.ts / vitest.config.ts
├── docs/superpowers/
│   ├── specs/2026-12-22-poe2-copilot-design.md
│   └── plans/2026-12-22-phase1-foundation-overlay-chat.md
├── src-tauri/
│   ├── Cargo.toml / tauri.conf.json / capabilities/default.json
│   └── src/
│       ├── main.rs                            # Entrypoint Windows subsystem
│       ├── lib.rs                             # Montagem DI do AppState + registro de comandos/tray
│       ├── state.rs                           # AppState com Arc<dyn Trait> (DIP)
│       ├── secrets/
│       │   ├── mod.rs                         # Trait SecretStore + ProviderSecretId + erros
│       │   └── keyring_store.rs               # KeyringSecretStore (Windows Credential Manager)
│       ├── storage/
│       │   ├── mod.rs                         # Traits ChatRepository, SettingsRepository + DTOs
│       │   ├── sqlite.rs                      # SqliteUserStorage + migrações versionadas
│       │   └── migrations.rs                  # Schema user-data.sqlite (conversations, messages, settings)
│       ├── capture/
│       │   ├── mod.rs                         # Traits ClipboardReader, ScreenCapturer + CaptureRect/CapturedImage
│       │   ├── image_processor.rs             # Downscale + encode PNG/WebP + validação de região
│       │   └── native.rs                      # Implementações reais (xcap + clipboard)
│       ├── window_manager/
│       │   ├── mod.rs                         # WindowMode, DockSide, Tray + alternância overlay/solta
│       │   ├── layout.rs                      # Cálculo puro de geometria + clamping multi-monitor
│       │   └── hotkeys.rs                     # Registro/rebind de atalhos globais com relatório de conflito
│       └── commands/
│           ├── mod.rs
│           ├── secrets.rs                     # Comandos IPC finos de credenciais
│           ├── storage.rs                     # Comandos IPC finos de conversas e configurações
│           ├── capture.rs                     # Comandos IPC finos de print e clipboard
│           └── window.rs                      # Comandos IPC finos de modo de janela e atalhos
└── src/
    ├── main.tsx / App.tsx / index.css
    ├── domain/
    │   ├── llm.ts                             # LlmProvider, ProviderCapabilities, LlmMessage, LlmError
    │   ├── chat.ts                            # Conversation, StoredMessage, ImageAttachment
    │   └── settings.ts                        # AppSettings, WindowMode, DockSide, ConversationLanguage
    ├── application/
    │   ├── systemPromptComposer.ts            # Regras PoE 2 + idioma híbrido (EN game / user chat)
    │   └── chatOrchestrator.ts                # Orquestração streaming + pre-flight visão + persistência
    ├── infrastructure/
    │   ├── ipc/
    │   │   ├── secretsClient.ts
    │   │   ├── storageClient.ts
    │   │   ├── captureClient.ts
    │   │   └── windowClient.ts
    │   └── llm/
    │       ├── providerRegistry.ts            # Registro OCP de provedores LLM
    │       ├── sseParser.ts                   # Parser compartilhado de SSE/NDJSON
    │       ├── ollamaProvider.ts              # Ollama + OpenAI-compatible local (/api/chat + /api/tags)
    │       ├── openaiProvider.ts              # OpenAI + OpenAI-compatible (OpenRouter reutiliza base)
    │       ├── geminiProvider.ts              # Google Gemini API (streamGenerateContent + visão)
    │       └── anthropicProvider.ts           # Anthropic Messages API (streaming + visão)
    └── ui/
        ├── store/useAppStore.ts               # Estado Zustand consumindo casos de uso
        └── components/
            ├── HeaderBar.tsx                  # Título, badge modelo, pop-out/dock, config, recolher
            ├── ChatPanel.tsx                  # Histórico, streaming, previews de print, composer
            ├── MessageBubble.tsx              # Renderização limpa de mensagem + anexos
            ├── SnippingOverlay.tsx            # Seleção de região da tela após Alt+S
            └── SettingsModal.tsx              # Provedores, chaves seguras, aviso VRAM, janela/atalhos, idioma
```

---

### Task 1: Environment Prerequisite, Repository Scaffold & Test Harnesses

**Files:**
- Create: `C:\projects\exile-companion\LICENSE`
- Create: `C:\projects\exile-companion\package.json`
- Create: `C:\projects\exile-companion\tsconfig.json`
- Create: `C:\projects\exile-companion\vite.config.ts`
- Create: `C:\projects\exile-companion\vitest.config.ts`
- Create: `C:\projects\exile-companion\src-tauri\Cargo.toml`
- Create: `C:\projects\exile-companion\src-tauri\tauri.conf.json`
- Create: `C:\projects\exile-companion\src-tauri\capabilities\default.json`
- Create: `C:\projects\exile-companion\src-tauri\src\main.rs`
- Create: `C:\projects\exile-companion\src-tauri\src\lib.rs`
- Create: `C:\projects\exile-companion\docs\superpowers\specs\2026-12-22-exile-companion-design.md`
- Create: `C:\projects\exile-companion\docs\superpowers\plans\2026-12-22-phase1-foundation-overlay-chat.md`
- Test: `src/domain/smoke.test.ts` (removido ou substituído na Task 5)

**Interfaces:**
- Consumes: nenhum (bootstrap do repositório).
- Produces: scripts npm (`dev`, `build`, `test`, `typecheck`, `tauri`) e workspace Cargo compilável em `src-tauri/`.

- [ ] **Step 1: Verify/install Rust toolchain on Windows**

Run: `rustc --version; cargo --version`
Expected: se `NOT_FOUND`, instalar via `winget install Rustlang.Rustup` (ou `rustup-init.exe`) com target `x86_64-pc-windows-msvc` e validar que `cargo --version` retorna versão estável.

- [ ] **Step 2: Initialize Git repository and copy design/plan docs**

Criar pasta `C:\projects\exile-companion`, rodar `git init`, adicionar `.gitignore` (Node + Rust/Tauri `target/` + `.env`), adicionar `LICENSE` (MIT) e copiar os artefatos de design e plano para `docs/superpowers/specs/2026-12-22-exile-companion-design.md` e `docs/superpowers/plans/2026-12-22-phase1-foundation-overlay-chat.md`.

- [ ] **Step 3: Scaffold Tauri v2 + React 19 + TypeScript + Tailwind v4 + Vitest**

Configurar `package.json` (dependências: `react`, `react-dom`, `zustand`, `@tauri-apps/api`, `@tauri-apps/plugin-global-shortcut`, `@tauri-apps/plugin-clipboard-manager`, `lucide-react`; devDependencies: `typescript`, `vite`, `@vitejs/plugin-react`, `tailwindcss`, `@tailwindcss/vite`, `vitest`, `@testing-library/react`, `@testing-library/jest-dom`, `jsdom`, `@tauri-apps/cli`) e `src-tauri/Cargo.toml` (dependências: `tauri` v2 com feature `tray-icon`, `tauri-plugin-global-shortcut`, `tauri-plugin-clipboard-manager`, `serde`, `serde_json`, `rusqlite` com `bundled`, `keyring`, `xcap`, `image`, `base64`, `thiserror`, `uuid`, `chrono`). Configurar janela principal em `tauri.conf.json` com `visible: false`, `decorations: false`, `alwaysOnTop: true`, `skipTaskbar: true` (estado inicial sempre minimizado na bandeja).

- [ ] **Step 4: Write smoke test and verify both TS and Rust toolchains compile and pass**

Criar `src/domain/smoke.test.ts` validando `expect(1 + 1).toBe(2)` e teste unitário mínimo em `src-tauri/src/lib.rs`.
Run: `npm run typecheck; npm test -- --run; cargo test --manifest-path src-tauri/Cargo.toml`
Expected: PASS em todas as 3 verificações.

- [ ] **Step 5: Commit**

```bash
git add .
git commit -m "chore: scaffold Tauri v2 + React + Rust project with MIT license and design docs"
```

---

### Task 2: Rust `secrets` & `storage` Modules (Keyring + `user-data.sqlite` + IPC)

**Files:**
- Create: `src-tauri/src/secrets/mod.rs`
- Create: `src-tauri/src/secrets/keyring_store.rs`
- Create: `src-tauri/src/storage/mod.rs`
- Create: `src-tauri/src/storage/migrations.rs`
- Create: `src-tauri/src/storage/sqlite.rs`
- Create: `src-tauri/src/state.rs`
- Create: `src-tauri/src/commands/mod.rs`
- Create: `src-tauri/src/commands/secrets.rs`
- Create: `src-tauri/src/commands/storage.rs`
- Modify: `src-tauri/src/lib.rs`

**Interfaces:**
- Consumes: `AppState` bootstrap da Task 1.
- Produces:
  - `pub trait SecretStore: Send + Sync { fn set_secret(&self, key: ProviderSecretId, value: &str) -> Result<(), SecretError>; fn get_secret(&self, key: ProviderSecretId) -> Result<Option<String>, SecretError>; fn delete_secret(&self, key: ProviderSecretId) -> Result<(), SecretError>; fn has_secret(&self, key: ProviderSecretId) -> Result<bool, SecretError>; }`
  - `pub enum ProviderSecretId { OpenAi, Gemini, Anthropic, OpenRouter, CustomLocal }`
  - `pub trait ChatRepository: Send + Sync { fn list_conversations(&self) -> Result<Vec<ConversationSummary>, StorageError>; fn create_conversation(&self, title: &str) -> Result<ConversationSummary, StorageError>; fn get_messages(&self, conversation_id: &str) -> Result<Vec<StoredMessage>, StorageError>; fn save_message(&self, msg: NewMessage) -> Result<StoredMessage, StorageError>; fn delete_conversation(&self, conversation_id: &str) -> Result<(), StorageError>; }`
  - `pub trait SettingsRepository: Send + Sync { fn get_settings(&self) -> Result<AppSettings, StorageError>; fn update_settings(&self, settings: &AppSettings) -> Result<(), StorageError>; }`
  - `AppSettings` (somente campos não sensíveis: `window_mode`, `dock_side`, `overlay_opacity`, `toggle_hotkey`, `screenshot_hotkey`, `conversation_language`, `active_provider`, `active_model`, `ollama_base_url`, `detached_bounds`).
  - IPC commands: `save_api_key`, `has_api_key`, `delete_api_key`, `get_api_key` (uso restrito para o adaptador de IA autenticar requisição no provedor), `get_settings`, `update_settings`, `list_conversations`, `create_conversation`, `get_messages`, `save_message`, `delete_conversation`.

- [ ] **Step 1: Write failing unit tests for `SecretStore` and `SqliteUserStorage`**

Em `src-tauri/src/secrets/mod.rs` (`#[cfg(test)]`) e `src-tauri/src/storage/sqlite.rs` (`#[cfg(test)]`), escrever testes cobrindo:
- `test_in_memory_secret_store_roundtrip_and_rejects_empty_value`: `set_secret(ProviderSecretId::Gemini, "   ")` retorna `Err(SecretError::EmptyValue)`; `set_secret` → `has_secret == true` → `get_secret == Some(...)` → `delete_secret` → `has_secret == false`.
- `test_sqlite_migrations_are_idempotent`: abrir `:memory:` e rodar `run_migrations` duas vezes sem erro.
- `test_conversation_and_message_crud_with_image_attachments`: criar conversa, salvar mensagem com `attachments: vec![MessageAttachment { mime_type: "image/png", data_base64: "..." }]`, ler via `get_messages` preservando ordem e anexos, deletar conversa em cascata.
- `test_app_settings_defaults_and_roundtrip_never_contains_secret_fields` *(Review Focus #1)*: serializar `AppSettings` em JSON e verificar que não possui nenhum campo `api_key`, `token` ou `secret`, e que valores salvos em `user-data.sqlite` persistem corretamente (`conversation_language: "pt-BR"`, `toggle_hotkey: "Alt+Space"`, `screenshot_hotkey: "Alt+S"`).

- [ ] **Step 2: Run Rust tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml`
Expected: FAIL (módulos `secrets` e `storage` não existem).

- [ ] **Step 3: Implement `secrets`, `storage`, `AppState`, and thin IPC commands**

- Implementar `secrets/mod.rs` (trait `SecretStore`, `InMemorySecretStore` para testes, `ProviderSecretId` com chave fixa por serviço `"exile-companion"`) e `secrets/keyring_store.rs` usando crate `keyring`.
- Implementar `storage/migrations.rs` criando tabelas `schema_migrations`, `conversations`, `messages` (com `ON DELETE CASCADE` e coluna `attachments_json`), `app_settings` (singleton `id = 1`).
- Implementar `storage/sqlite.rs` (`SqliteUserStorage` encapsulando `Mutex<Connection>` com WAL mode e `PRAGMA foreign_keys = ON`).
- Implementar `state.rs` mantendo `Arc<dyn SecretStore>`, `Arc<dyn ChatRepository>`, `Arc<dyn SettingsRepository>` e comandos finos em `commands/secrets.rs` e `commands/storage.rs` registrados em `lib.rs`.

- [ ] **Step 4: Run Rust tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml`
Expected: PASS (todos os testes de `secrets` e `storage` verdes).

- [ ] **Step 5: Commit**

```bash
git add src-tauri/
git commit -m "feat(rust): add trait-based SecretStore and SQLite user storage with IPC commands"
```

---

### Task 3: Rust `capture` Module (Passive Clipboard + Screen/Region Screenshot)

**Files:**
- Create: `src-tauri/src/capture/mod.rs`
- Create: `src-tauri/src/capture/image_processor.rs`
- Create: `src-tauri/src/capture/native.rs`
- Create: `src-tauri/src/commands/capture.rs`
- Modify: `src-tauri/src/state.rs`
- Modify: `src-tauri/src/lib.rs`

**Interfaces:**
- Consumes: `AppState` da Task 2.
- Produces:
  - `pub struct CaptureRect { pub x: i32, pub y: i32, pub width: u32, pub height: u32 }`
  - `pub struct CapturedImage { pub mime_type: String, pub data_base64: String, pub width: u32, pub height: u32 }`
  - `pub struct MonitorInfo { pub id: u32, pub name: String, pub x: i32, pub y: i32, pub width: u32, pub height: u32, pub is_primary: bool }`
  - `pub trait ScreenCapturer: Send + Sync { fn list_monitors(&self) -> Result<Vec<MonitorInfo>, CaptureError>; fn capture_primary_screen(&self) -> Result<CapturedImage, CaptureError>; fn capture_region(&self, rect: CaptureRect) -> Result<CapturedImage, CaptureError>; }`
  - `pub trait ClipboardReader: Send + Sync { fn read_text(&self) -> Result<Option<String>, CaptureError>; }`
  - IPC commands: `capture_primary_screen`, `capture_region`, `list_monitors`, `read_clipboard_text`.

- [ ] **Step 1: Write failing unit tests for `image_processor` and region validation**

Em `src-tauri/src/capture/image_processor.rs` (`#[cfg(test)]`):
- `test_rejects_zero_width_or_height_capture_rect` *(Review Focus #2)*: `validate_and_clamp_rect(CaptureRect { x: 10, y: 10, width: 0, height: 100 }, 1920, 1080)` e `height: 0` retornam `Err(CaptureError::InvalidRegion)`.
- `test_clamps_partially_out_of_bounds_rect_to_screen` *(Review Focus #2)*: retângulo começando em `x: -20, y: 1000, width: 200, height: 200` numa tela `1920x1080` é recortado para `x: 0, y: 1000, width: 180, height: 80`; retângulo totalmente fora retorna `Err(CaptureError::InvalidRegion)`.
- `test_downscales_oversized_image_preserving_aspect_ratio`: imagem sintética `3840x2160` processada com `MAX_EDGE = 1600` gera `CapturedImage` com `width == 1600`, `height == 900`, `mime_type == "image/png"` e base64 decodificável válido.

- [ ] **Step 2: Run Rust tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml capture`
Expected: FAIL (módulo `capture` não existe).

- [ ] **Step 3: Implement `capture` traits, `image_processor`, native `xcap` adapter, and IPC commands**

- Implementar `validate_and_clamp_rect` e `encode_rgba_to_captured_image(rgba: RgbaImage, max_edge: u32) -> Result<CapturedImage, CaptureError>` em `image_processor.rs` (usando `image` crate com filtro `Triangle` rápido + `base64`).
- Implementar `XcapScreenCapturer` e `TauriClipboardReader` em `native.rs`, injetar no `AppState` e expor comandos em `commands/capture.rs`.

- [ ] **Step 4: Run Rust tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml capture`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/
git commit -m "feat(rust): add passive screenshot/region capture and clipboard module"
```

---

### Task 4: Rust `window_manager` Module (Tray, Overlay Drawer, Detached Window & Hotkeys)

**Files:**
- Create: `src-tauri/src/window_manager/mod.rs`
- Create: `src-tauri/src/window_manager/layout.rs`
- Create: `src-tauri/src/window_manager/hotkeys.rs`
- Create: `src-tauri/src/commands/window.rs`
- Modify: `src-tauri/src/state.rs`
- Modify: `src-tauri/src/lib.rs`

**Interfaces:**
- Consumes: `MonitorInfo` da Task 3, `SettingsRepository` / `AppSettings` da Task 2.
- Produces:
  - `pub enum WindowMode { OverlayDrawer, Detached }`
  - `pub enum DockSide { Left, Right }`
  - `pub struct WindowRect { pub x: i32, pub y: i32, pub width: u32, pub height: u32 }`
  - `pub struct HotkeyRegistrationReport { pub toggle_registered: bool, pub screenshot_registered: bool, pub conflicts: Vec<String> }`
  - Funções puras em `layout.rs`:
    - `compute_overlay_drawer_rect(monitor: &MonitorInfo, side: DockSide, drawer_width: u32) -> WindowRect`
    - `resolve_detached_rect(saved: Option<&WindowRect>, monitors: &[MonitorInfo]) -> WindowRect`
  - IPC commands: `set_window_mode`, `get_window_mode`, `hide_to_tray`, `toggle_main_window`, `set_dock_side`, `update_hotkeys`.
  - Eventos Tauri emitidos para UI: `poe2://window-mode-changed`, `poe2://hotkey-screenshot-triggered`, `poe2://hotkey-conflict`.

- [ ] **Step 1: Write failing unit tests for `layout.rs` and `hotkeys.rs`**

Em `src-tauri/src/window_manager/layout.rs` (`#[cfg(test)]`) e `hotkeys.rs` (`#[cfg(test)]`):
- `test_overlay_drawer_docks_right_and_left_full_height`: monitor `1920x1080` em `(0, 0)` com `drawer_width = 440` → `Right` dá `(1480, 0, 440, 1080)`; `Left` dá `(0, 0, 440, 1080)`.
- `test_detached_rect_clamps_to_primary_when_second_monitor_disconnected` *(Review Focus #3)*: `saved = Some(WindowRect { x: 2200, y: 120, width: 520, height: 800 })` com apenas monitor primário `1920x1080` conectado → retorna retângulo centralizado dentro do monitor primário (`x >= 0 && x + width <= 1920`).
- `test_detached_rect_preserves_position_when_second_monitor_present`: com monitor secundário em `x: 1920, width: 1920`, preserva `x: 2200, y: 120`.
- `test_hotkey_registrar_collects_conflicts_without_failing_startup` *(Review Focus #4)*: usando mock `HotkeyBackend` onde `"Alt+Space"` retorna erro `AlreadyRegistered` e `"Alt+S"` retorna `Ok(())`, `register_configured_hotkeys` retorna `Ok(HotkeyRegistrationReport { toggle_registered: false, screenshot_registered: true, conflicts: vec!["Alt+Space"] })`.

- [ ] **Step 2: Run Rust tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml window_manager`
Expected: FAIL (módulo `window_manager` não existe).

- [ ] **Step 3: Implement `layout.rs`, `hotkeys.rs`, tray lifecycle, and window mode switching**

- Implementar `layout.rs` (funções puras acima).
- Implementar `hotkeys.rs` atrás da trait `HotkeyBackend` + adaptador `TauriHotkeyBackend` com registro não-fatal em caso de conflito (emitindo `poe2://hotkey-conflict`).
- Implementar `window_manager/mod.rs`:
  - System Tray com menu (`Abrir / Ocultar`, `Modo Janela Solta`, `Sair`) e clique simples abrindo/focando a janela.
  - Interceptar evento `CloseRequested` na janela principal para esconder na bandeja (`api.prevent_close(); window.hide()`) em vez de encerrar o processo.
  - Alternância limpa entre `OverlayDrawer` (`decorations(false)`, `always_on_top(true)`, `skip_taskbar(true)`, posicionado via `compute_overlay_drawer_rect`) e `Detached` (`decorations(true)`, `always_on_top(false)`, `skip_taskbar(false)`, posicionado via `resolve_detached_rect`, salvando bounds ao mover/redimensionar).
- Registrar comandos em `commands/window.rs` e integrar em `lib.rs`.

- [ ] **Step 4: Run Rust tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml window_manager`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/
git commit -m "feat(rust): add tray-first window manager with overlay drawer, detached mode, and conflict-safe hotkeys"
```

---

### Task 5: TypeScript Domain Contracts & `SystemPromptComposer`

**Files:**
- Create: `src/domain/llm.ts`
- Create: `src/domain/chat.ts`
- Create: `src/domain/settings.ts`
- Create: `src/application/systemPromptComposer.ts`
- Test: `src/application/systemPromptComposer.test.ts`
- Delete: `src/domain/smoke.test.ts`

**Interfaces:**
- Consumes: esquema de DTOs das Tasks 2–4.
- Produces:
  - `ProviderId = 'ollama' | 'openai-compatible' | 'gemini' | 'openai' | 'anthropic' | 'openrouter'`
  - `ProviderCapabilities { supportsVision: boolean; supportsTools: boolean; supportsNativeWebSearch: boolean; contextWindow?: number }`
  - `LlmErrorCode = 'VISION_NOT_SUPPORTED' | 'MISSING_API_KEY' | 'PROVIDER_UNREACHABLE' | 'RATE_LIMITED' | 'ABORTED' | 'UNKNOWN'`
  - `LlmError extends Error { readonly code: LlmErrorCode; readonly providerId: ProviderId }`
  - `LlmProvider` interface: `id: ProviderId`, `getCapabilities(model: string): ProviderCapabilities`, `streamChat(req: LlmRequest, onDelta: (text: string) => void, signal?: AbortSignal): Promise<LlmResponse>`, `listModels?(config: ProviderRuntimeConfig): Promise<string[]>`
  - `SystemPromptComposer.compose(options: { language: ConversationLanguage; hasAttachedImage: boolean }): string`

- [ ] **Step 1: Write failing tests for `SystemPromptComposer`**

Em `src/application/systemPromptComposer.test.ts`:
- `enforces Path of Exile 2 exclusivity and forbids PoE 1 assumptions`: verifica que o prompt contém diretriz explícita de não aplicar mecânicas de Path of Exile 1 ao Path of Exile 2 e não inventar preços de mercado ou cálculos exatos de PoB2.
- `instructs Portuguese conversation while preserving English PoE 2 game terms`: com `language: 'pt-BR'`, prompt instrui responder em Português (BR) mantendo nomes de itens, bases, skills, gemas, keystones e modificadores em inglês.
- `instructs English conversation when language is en`: com `language: 'en'`, prompt instrui responder em inglês.
- `adds visual inspection instruction when an image is attached`: com `hasAttachedImage: true`, inclui orientação para analisar o print anexado com atenção aos textos em inglês da UI do PoE 2.

- [ ] **Step 2: Run Vitest to verify it fails**

Run: `npm test -- --run src/application/systemPromptComposer.test.ts`
Expected: FAIL (`Cannot find module './systemPromptComposer'`).

- [ ] **Step 3: Implement domain interfaces and `SystemPromptComposer`**

Criar `src/domain/llm.ts`, `src/domain/chat.ts`, `src/domain/settings.ts` (zero imports de React ou Tauri) e `src/application/systemPromptComposer.ts`. Remover `src/domain/smoke.test.ts`.

- [ ] **Step 4: Run Vitest and typecheck to verify pass**

Run: `npm run typecheck; npm test -- --run`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/
git commit -m "feat(domain): define SOLID domain contracts and PoE2 hybrid-language SystemPromptComposer"
```

---

### Task 6: TypeScript `LlmProvider` Adapters & Typed Tauri IPC Clients

**Files:**
- Create: `src/infrastructure/llm/sseParser.ts`
- Create: `src/infrastructure/llm/providerRegistry.ts`
- Create: `src/infrastructure/llm/ollamaProvider.ts`
- Create: `src/infrastructure/llm/openaiProvider.ts`
- Create: `src/infrastructure/llm/geminiProvider.ts`
- Create: `src/infrastructure/llm/anthropicProvider.ts`
- Create: `src/infrastructure/ipc/secretsClient.ts`
- Create: `src/infrastructure/ipc/storageClient.ts`
- Create: `src/infrastructure/ipc/captureClient.ts`
- Create: `src/infrastructure/ipc/windowClient.ts`
- Test: `src/infrastructure/llm/providers.test.ts`

**Interfaces:**
- Consumes: `LlmProvider`, `LlmRequest`, `LlmError`, `ProviderCapabilities` da Task 5; comandos IPC das Tasks 2–4.
- Produces:
  - `LlmProviderRegistry` (`register(provider)`, `get(id)`, `list()`) — pré-registrado via `createDefaultProviderRegistry(fetchFn)` com Ollama, OpenAI-compatible local, Gemini, OpenAI, Anthropic e OpenRouter.
  - Clientes IPC tipados (`SecretsPort`, `StoragePort`, `CapturePort`, `WindowPort`) com implementações Tauri em `src/infrastructure/ipc/`.

- [ ] **Step 1: Write failing tests for all LLM adapters, streaming, vision payloads, and failure modes**

Em `src/infrastructure/llm/providers.test.ts` (usando `fetch` mockado com `ReadableStream`):
- `OllamaProvider streams NDJSON chunks and passes base64 images on vision models`: verifica chamada a `${baseUrl}/api/chat`, montagem correta de `images: [base64]` e concatenação dos chunks.
- `OllamaProvider reports PROVIDER_UNREACHABLE when local daemon is offline` *(Review Focus #5)*: mock de `fetch` rejeitando com erro de rede retorna `LlmError` com `code === 'PROVIDER_UNREACHABLE'`.
- `OllamaProvider reports supportsVision: false for text-only models like llama3.2:3b and true for vision models like qwen2.5vl:7b` *(Review Focus #5)*.
- `OpenAiProvider streams SSE deltas, formats data URL images, and supports OpenRouter baseUrl override`.
- `GeminiProvider streams SSE deltas and formats inline_data image parts`.
- `AnthropicProvider streams SSE content_block_delta events and formats base64 image blocks`.
- `Cloud providers throw MISSING_API_KEY when apiKey is empty`.

- [ ] **Step 2: Run Vitest to verify it fails**

Run: `npm test -- --run src/infrastructure/llm/providers.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `sseParser`, provider adapters, `LlmProviderRegistry`, and typed IPC clients**

- `sseParser.ts`: utilitários puros `parseSseStream(stream, onEvent)` e `parseNdjsonStream(stream, onLine)`.
- Um arquivo por protocolo (`ollamaProvider.ts`, `openaiProvider.ts` — reutilizado por `openai`, `openrouter` e `openai-compatible` via configuração de `baseUrl`/headers, `geminiProvider.ts`, `anthropicProvider.ts`), cada um injetando `fetchFn` para testabilidade pura.
- Clientes IPC em `src/infrastructure/ipc/` implementando interfaces de porta consumidas pela camada `application/` e `ui/`.

- [ ] **Step 4: Run Vitest and typecheck to verify pass**

Run: `npm run typecheck; npm test -- --run`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/infrastructure/
git commit -m "feat(infra): add streaming multimodal LLM provider adapters and typed Tauri IPC clients"
```

---

### Task 7: TypeScript `ChatOrchestrator` (Streaming, Vision Guard, Cancellation & Persistence)

**Files:**
- Create: `src/application/chatOrchestrator.ts`
- Test: `src/application/chatOrchestrator.test.ts`

**Interfaces:**
- Consumes: `LlmProviderRegistry`, `SystemPromptComposer`, `StoragePort`, `SecretsPort`.
- Produces:
  - `ChatOrchestrator`:
    - `sendMessage(params: { conversationId: string; text: string; attachments?: ImageAttachment[]; onDelta: (accumulated: string) => void; signal?: AbortSignal }): Promise<{ userMessage: StoredMessage; assistantMessage: StoredMessage }>`

- [ ] **Step 1: Write failing tests for `ChatOrchestrator`**

Em `src/application/chatOrchestrator.test.ts` (com fakes em memória de `StoragePort`, `SecretsPort` e `LlmProvider`):
- `persists user message, streams assistant response, and persists final reply`: confirma chamada ao `SystemPromptComposer`, deltas progressivos em `onDelta`, e 2 mensagens persistidas na ordem correta.
- `blocks screenshot before calling provider when active model lacks vision` *(Review Focus #5)*: provedor fake com `supportsVision: false` + `attachments` preenchido → rejeita com `LlmError { code: 'VISION_NOT_SUPPORTED' }`, `streamChat` não é chamado e nenhuma mensagem corrompida é salva como resposta.
- `handles mid-stream abort cleanly without throwing unhandled errors`: abortar `AbortController` no meio do stream propaga `LlmError { code: 'ABORTED' }` de forma controlada.
- `supports switching provider mid-conversation preserving history` (valida LSP entre provedores).

- [ ] **Step 2: Run Vitest to verify it fails**

Run: `npm test -- --run src/application/chatOrchestrator.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `ChatOrchestrator`**

Implementar `ChatOrchestrator` recebendo dependências por construtor (DIP): carrega `AppSettings`, resolve `LlmProvider` no `LlmProviderRegistry`, executa pre-flight de `supportsVision` quando há anexos, busca API key via `SecretsPort` (quando provedor cloud), carrega histórico recente da conversa, compõe system prompt, salva mensagem do usuário, faz streaming e persiste resposta final.

- [ ] **Step 4: Run Vitest and typecheck to verify pass**

Run: `npm run typecheck; npm test -- --run`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/application/
git commit -m "feat(app): implement ChatOrchestrator with streaming, vision capability guard, and persistence"
```

---

### Task 8: React UI — Overlay Drawer, Detached Window, Snipping Overlay & Settings

**Files:**
- Create: `src/ui/store/useAppStore.ts`
- Create: `src/ui/components/HeaderBar.tsx`
- Create: `src/ui/components/MessageBubble.tsx`
- Create: `src/ui/components/ChatPanel.tsx`
- Create: `src/ui/components/SnippingOverlay.tsx`
- Create: `src/ui/components/SettingsModal.tsx`
- Modify: `src/App.tsx`
- Modify: `src/index.css`
- Test: `src/ui/App.test.tsx`

**Interfaces:**
- Consumes: `ChatOrchestrator`, `LlmProviderRegistry`, `WindowPort`, `CapturePort`, `SecretsPort`, `StoragePort`.
- Produces: interface completa da Fase 1 responsiva para ambos os modos (aba lateral estreita ~440px e janela solta larga em 2º monitor).

- [ ] **Step 1: Write failing UI tests covering core workflows and Review Focus items**

Em `src/ui/App.test.tsx` (Vitest + React Testing Library com store injetado via mocks de portas):
- `toggles between overlay drawer and detached window mode from HeaderBar`: clicar no botão de desacoplar chama `windowPort.setWindowMode('detached')`.
- `pressing Escape in overlay drawer mode calls hideToTray, but does not hide in detached mode`.
- `saving API key in SettingsModal calls secretsPort.saveApiKey and never includes key in storagePort.updateSettings` *(Review Focus #1)*.
- `selecting Ollama in SettingsModal displays friendly GPU/VRAM notice alongside PoE 2`.
- `attaching a screenshot with a non-vision model shows actionable warning banner in ChatPanel` *(Review Focus #5)*.
- `displaying hotkey conflict banner when Rust emits poe2://hotkey-conflict` *(Review Focus #4)*.

- [ ] **Step 2: Run Vitest to verify tests fail**

Run: `npm test -- --run src/ui/App.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement Zustand store and React UI components**

- Tema escuro limpo inspirado no PoE 2 (`index.css` com Tailwind v4), layout flexível funcionando bem tanto em 420px (aba lateral) quanto em 900px+ (janela solta).
- `HeaderBar.tsx`: título, seletor rápido de conversa / nova conversa, pill de provedor/modelo ativo, botão *Soltar Janela / Voltar ao Overlay*, botão Configurações, botão Recolher para bandeja.
- `ChatPanel.tsx`: lista de mensagens com preview de prints anexados, streaming ao vivo com botão *Parar*, composer com suporte a colar print (`Ctrl+V`), botão `[📷 Print]` (abre seleção de região ou captura tela inteira) e banner de erro acionável (ex.: modelo sem visão ou Ollama offline).
- `SnippingOverlay.tsx`: overlay de recorte rápido ativado por `Alt+S` ou botão de print (arrastar região + botão *Tela Inteira* + `Esc` para cancelar).
- `SettingsModal.tsx`: seleção de provedor e modelo (com botão *Listar modelos do Ollama* + aviso amigável de VRAM compartilhada com PoE 2), campo write-only de API key com indicador `"Salva no Windows Credential Manager"` + botão remover, lado da aba (`Esquerda`/`Direita`), opacidade, atalhos globais (`Alt+Space`, `Alt+S`) com exibição de eventuais conflitos, e idioma de conversa (`Português (BR)` / `English`).
- Listener em `App.tsx` para eventos Tauri (`poe2://window-mode-changed`, `poe2://hotkey-screenshot-triggered`, `poe2://hotkey-conflict`) e tecla `Esc` no modo overlay.

- [ ] **Step 4: Run Vitest, typecheck, and production frontend build**

Run: `npm run typecheck; npm test -- --run; npm run build`
Expected: PASS com 0 erros.

- [ ] **Step 5: Commit**

```bash
git add src/
git commit -m "feat(ui): build overlay drawer, detached window toggle, screenshot snipping, chat, and settings UI"
```

---

### Task 9: End-to-End Verification, Lint & Phase 1 Documentation

**Files:**
- Modify: `README.md`

**Interfaces:**
- Consumes: toda a entrega das Tasks 1–8.
- Produces: documentação open-source inicial e verificação completa verde (TS + Rust + build Tauri).

- [ ] **Step 1: Run full verification suite (TS + Rust + Clippy + Vite build)**

Run: `npm run typecheck; npm test -- --run; npm run build; cargo test --manifest-path src-tauri/Cargo.toml; cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings`
Expected: PASS com 0 warnings e 0 falhas.

- [ ] **Step 2: Smoke-test Tauri desktop app on Windows**

Run: `npm run tauri build -- --debug --no-bundle` (ou `npm run tauri dev`) e validar checklist manual:
1. App inicia minimizado na bandeja sem abrir janela intrusiva.
2. `Alt+Space` abre aba lateral por cima de outra janela; `Esc` recolhe para a bandeja.
3. Botão de desacoplar transforma em janela normal arrastável para 2º monitor e botão de voltar restaura aba lateral.
4. `Alt+S` captura print e anexa no chat.
5. Enviar pergunta em PT-BR sobre PoE 2 com provedor configurado (Ollama ou API cloud) retorna resposta em streaming mantendo termos do jogo em inglês e salva no histórico após reiniciar.

- [ ] **Step 3: Write `README.md` for open-source contributors and players**

Documentar: proposta do Exile Companion, conformidade estrita com ToS da GGG (100% passivo), requisitos de build (Node, Rust/MSVC), como rodar em dev/testes, visão da arquitetura SOLID (Rust + TS) e roadmap das Fases 1–4.

- [ ] **Step 4: Commit**

```bash
git add README.md
git commit -m "docs: add open-source README with architecture overview, GGG ToS policy, and Phase 1 guide"
```

---

## Self-Review Notes (Completed)

- **Spec coverage (Fase 1):** Bandeja sempre minimizada (Task 1, 4, 8), Aba Lateral + Janela Solta (Task 4, 8), captura de prints `Alt+S` (Task 3, 8), cofre seguro Windows Credential Manager (Task 2, 8), `LlmProvider` Ollama/local + Gemini/OpenAI/Anthropic/OpenRouter (Task 5, 6), histórico SQLite (Task 2, 7), regras de idioma híbrido PoE 2 EN / conversa adaptada (Task 5), SOLID em Rust e TS (Tasks 2–8), open-source MIT (Task 1, 9). Fases 2, 3 e 4 serão planejadas separadamente após a entrega verificada da Fase 1.
- **Review Focus coverage:** todos os 5 cenários críticos mapeados e pinados em testes explícitos (Tasks 2, 3, 4, 6, 7, 8).
- **Type consistency:** `ProviderSecretId`, `AppSettings`, `WindowMode`, `DockSide`, `CaptureRect`, `CapturedImage`, `LlmProvider`, `ProviderCapabilities`, `LlmErrorCode` consistentes em todas as tasks.
