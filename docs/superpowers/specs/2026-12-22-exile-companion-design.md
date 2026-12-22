# Exile Companion — Documento de Design

**Data:** 2026-12-22  
**Status:** Pronto para aprovação  
**Tipo de entrega:** Projeto completo (open-source, 4 fases)

---

## 1. Intenção e Propósito (Por quê)

Jogar **Path of Exile 2** exige consultar constantemente múltiplas fontes externas: preço de itens no mercado, possibilidades de craft, otimização de defesas e DPS, escolhas na árvore de passivas, gemas, itemização, rotas de campanha/endgame, estratégias de farm e como pilotar a build. Hoje isso obriga o jogador a dar Alt+Tab, abrir várias abas (Trade, wiki, PoE2DB, PoB2, guias) e ainda lidar com informações desatualizadas ou misturadas com o Path of Exile 1.

O objetivo deste projeto é criar um **assistente desktop open-source em Tauri** (**Exile Companion**) voltado tanto para uso pessoal quanto para **distribuição pública a outros jogadores no GitHub**. O app roda de forma discreta junto ao jogo, combinando **LLM local ou em nuvem (BYOK)** com **dados reais do jogo** (RAG local atualizado por patch, busca web, APIs de economia/Trade, contexto do personagem via conta GGG/PoB2 e captura de prints da tela).

---

## 2. Objetivos, Não-Objetivos e Anti-Objetivos

### Objetivos
- **Presença discreta no jogo:** rodar sempre minimizado na bandeja do sistema (System Tray), abrindo uma **aba lateral** por cima do jogo via atalho global, com opção de **soltar em janela separada** para manter aberta em um segundo monitor.
- **100% passivo e compatível com os Termos de Serviço da GGG:** zero leitura de memória, zero injeção no executável do jogo, zero automação de cliques ou macros multi-ação.
- **Local-first / BYOK e Open-Source:** funcionar sem backend próprio obrigatório. Cada jogador escolhe rodar modelos locais (Ollama ou servidor local compatível com OpenAI) ou informar sua própria chave de API em nuvem (Gemini, OpenAI, Anthropic, OpenRouter), com abstração preparada para adicionar um modo Cloud gerenciado no futuro sem reescrever o app.
- **Respostas fundamentadas em dados reais de PoE 2:**
  - **RAG local** com pacotes pré-construídos por patch (fontes abertas/oficiais + dados estruturados de jogo).
  - **Busca web confiável** acessível tanto para modelos na nuvem quanto para modelos locais.
  - **Mercado ao vivo** para checagem de preço real com seleção de mods prioritários e **porcentagem de confiança** na estimativa.
  - **Contexto do personagem** via vinculação de conta **GGG OAuth 2.1** e importação de código **Path of Building 2 (PoB2)**.
  - **Perguntas por print (visão):** captura rápida de tela/região enviada a modelos multimodais.
- **Idioma híbrido pensado no jogador:** cliente do jogo, captura `Ctrl+C`, parsing de itens e consultas de mercado exclusivamente em **inglês**; interface e conversa adaptadas ao idioma escolhido pelo usuário (ex.: Português-BR ou Inglês), preservando nomes oficiais de itens, skills, gemas e modificadores em inglês para evitar confusão.
- **Qualidade de engenharia:** código limpo, modular, testável e rigorosamente alinhado aos princípios **SOLID** tanto em Rust quanto em TypeScript.

### Não-Objetivos (fora do escopo inicial)
- **Não é um simulador matemático completo de DPS:** não substitui o motor de cálculo do Path of Building 2. O app consome dados do PoB2/API da GGG para diagnosticar gargalos e recomendar prioridades.
- **Não é um replicador completo de filtros avançados estilo Exile Exchange 2 na v1:** o foco do Price Check é agilidade assistida (mods mais relevantes + opção do usuário marcar mods prioritários + score de confiança + link para o site de Trade).
- **Sem suporte a clientes de jogo em outros idiomas na v1:** parsing de itens `Ctrl+C` e tabelas de mods são apenas em inglês.
- **Sem servidor SaaS próprio na v1:** sem contas próprias, billing, proxy de chaves ou hospedagem de LLM.
- **Sem automação de gameplay:** nenhum macro de craft, auto-flask, auto-trade ou envio de múltiplos comandos ao jogo.

### Anti-Objetivos (o que faria o projeto falhar mesmo funcionando tecnicamente)
- **Impactar FPS ou memória durante o jogo:** quando minimizado, o app deve ter pegada mínima de RAM e praticamente 0% de CPU/GPU.
- **Alucinar mecânicas de PoE 1 ou inventar preços:** responder preço de mercado "no chute" sem consultar a API de Trade/economia, ou citar mecânicas inexistentes no PoE 2.
- **Barreira técnica de instalação para outros jogadores:** exigir que o jogador instale Python, Docker, bancos externos ou rode indexação pesada na própria máquina.
- **Empacotamento suspeito ou sujo no Windows:** evitar sidecars Python/PyInstaller/UPX que disparam alertas heurísticos em massa no Windows Defender.
- **Acoplamento rígido:** adicionar um novo provedor de LLM, uma nova fonte de preço ou um futuro modo Cloud não pode exigir alterar lógica de interface ou casos de uso centrais.

---

## 3. Restrições e Premissas Técnicas

1. **Conformidade com a GGG (ToS Seção 7):**
   - Toda interação com o jogo é estritamente passiva: leitura do clipboard após o jogador copiar um item (`Ctrl+C`), captura de tela (screenshot) e chamadas HTTP às APIs oficiais/públicas.
   - O jogo precisa estar em modo **Windowed Fullscreen** para o overlay aparecer sobre ele (no modo janela solta em 2º monitor funciona com qualquer modo de tela).
2. **Aprovação manual do OAuth 2.1 da GGG:**
   - O cadastro de um Public Client (PKCE) na GGG exige solicitação manual via e-mail (`oauth@grindinggear.com`) para obter `client_id` e acesso ao escopo `account:characters` (`GET /character/poe2`).
   - Por isso, a importação via **código do Path of Building 2 (PoB2)** existe como fonte de primeira classe desde o início da Fase 4 (útil inclusive para testar builds de terceiros ou jogar antes da aprovação do OAuth).
3. **Rate Limits e Resiliência da Trade API:**
   - A API oficial de Trade da GGG impõe limites estritos via headers (`X-Rate-Limit-Ip`, `X-Rate-Limit-Ip-State`, `Retry-After`). O cliente HTTP em Rust deve respeitar esses headers com backoff e cache local para nunca causar bloqueio temporário de IP no usuário.
   - *(Minha decisão técnica)* Caso a Trade API bloqueie consultas sem sessão via Cloudflare em determinados cenários, o app faz **fallback limpo abrindo a busca já filtrada no navegador padrão** do usuário (e mantendo preços de referência via `poe2scout` / `poe.ninja`), podendo adicionar login embutido opt-in no futuro se necessário.
4. **Segurança de Credenciais:**
   - Chaves de API (LLM, busca web) e tokens OAuth da GGG devem ser salvos exclusivamente no cofre nativo do sistema operacional (**Windows Credential Manager** via `keyring`), nunca em `localStorage` ou arquivos JSON em texto puro.
5. **Licença e Assinatura de Binários (Windows):**
   - Projeto **open-source no GitHub** (transparência para a comunidade PoE 2).
   - *(Minha decisão técnica)* Para a v1, distribuição via GitHub Releases com binário nativo Tauri limpo (sem certificado pago), aceitando o aviso inicial do Windows SmartScreen e deixando o projeto estruturado para solicitar assinatura gratuita de projetos open-source (ex.: **SignPath.io**) após o lançamento inicial.
6. **Plataforma Alvo e Hardware:**
   - **Windows 10/11** como alvo primário, mantendo compatibilidade cross-platform onde o Tauri suportar naturalmente.
   - Alerta amigável ao configurar Ollama local sobre uso compartilhado de VRAM com o PoE 2.

---

## 4. Abordagens Arquiteturais Consideradas

Foram avaliadas três arquiteturas reais para um app Tauri local-first distribuível:

| Abordagem | Como funciona | Trade-offs |
|---|---|---|
| **1. Tauri Puro (React UI + tudo em Rust)** | Frontend apenas exibe a UI; todo o sistema nativo, SQLite/RAG, busca web e clientes de todos os provedores de LLM ficam em Rust. | Instalador minúsculo (~15–25 MB) e baixo consumo de RAM, mas evolução lenta na camada de IA (SDKs de LLMs, streaming, tool calling e visão saem primeiro em JS/TS e exigem manutenção manual em Rust para cada provedor). |
| **2. Tauri + Sidecar Python** | Tauri gerencia janelas/atalhos/prints e um executável Python empacotado (`FastAPI`) roda local cuidando do RAG, busca web e LLMs. | Ecossistema maduro de IA em Python, mas instalador gigante (200–400 MB+), alto consumo de RAM em paralelo ao jogo, startup lento e alto risco de falsos positivos no Windows Defender. |
| **3. Tauri Híbrido: Rust no sistema/dados + TypeScript na camada de IA *(Escolhida)*** | **Rust** cuida do que precisa ser nativo e leve (tray, janelas, hotkeys, prints, clipboard, cofre de chaves, OAuth PKCE, HTTP sem CORS, Trade/Economia, SQLite RAG). **TypeScript** cuida da UI e da orquestração de IA (provedores unificados, streaming, visão, tool calling). Um **pipeline externo** (GitHub Actions) gera o pacote SQLite de RAG a cada patch e o app apenas baixa o arquivo pronto. | Combina binário leve, baixo consumo de RAM e empacotamento nativo limpo com a agilidade e maturidade do ecossistema TS para LLMs/visão/tools. Exige fronteira IPC tipada e disciplinada entre Rust e TS — o que reforça SOLID. |

**Decisão:** **Opção 3 (Tauri Híbrido)** escolhida pelo usuário, com foco explícito em **código limpo e princípios SOLID**.

---

## 5. Design da Experiência e Arquitetura (Decisões Fechadas)

### 5.1 Modos de Janela e Fluxo de Uso

```text
Estado padrão: [System Tray] (sempre minimizado, 0% distração, mínimo de RAM)

Modo A — Aba Lateral (Overlay via Alt+Space):        Modo B — Janela Solta (2º Monitor):
+------------------------------------+------------+  +--------------------------------+
|                                    | Exile[↗][x]|  | Exile Companion      [↙][_][x] |
|                                    | Build: ▼   |  |--------------------------------|
|          PATH OF EXILE 2           |------------|  | Build: Invoker Lv88     [Sync] |
|       (Windowed Fullscreen)        | Card Item: |  |--------------------------------|
|                                    | ~45-60 ex  |  | Chat contínuo + Cards de item  |
|                                    | Conf: 78%  |  | (mods prioritários + confiança)|
|                                    | [★ Mods]   |  | + Prints + Diagnóstico build   |
|                                    |------------|  |--------------------------------|
|                                    |[📷][Web] > |  | [📷 Print][🌐 Web]      Enviar |
+------------------------------------+------------+  +--------------------------------+
  [↗] Desacoplar para janela solta                     [↙] Voltar ao modo overlay
```

- **Sempre minimizado por padrão:** ao iniciar (e ao fechar `X` ou apertar `Esc` no modo overlay), o app recolhe para a bandeja do sistema; sair de fato ocorre pelo menu da bandeja.
- **Modo Aba Lateral (Overlay):** atalho global configurável (padrão `Alt+Space`), janela sem borda, `always-on-top`, ancorada na direita (ou esquerda nas configurações), opacidade ajustável.
- **Modo Janela Solta (2º Monitor):** botão no cabeçalho alterna para janela padrão do Windows redimensionável, preservando histórico, contexto, posição e monitor escolhido.
- **Atalhos Globais Principais (configuráveis):**
  - `Alt+Space`: abrir/recolher aba lateral (ou focar janela solta).
  - `Alt+D`: ler item em inglês do clipboard (`Ctrl+C`), estimar preço pelos mods mais relevantes com **% de confiança**, permitir ao usuário **marcar/alterar quais mods são prioritários** e re-consultar, além de botões rápidos (*Analisar Craft*, *Upgrade pra Build?*, *Abrir no Trade*).
  - `Alt+S`: captura rápida de região da tela (ou tela do jogo) anexando o print direto no input do chat.

### 5.2 Arquitetura em Camadas e Aplicação de SOLID

A aplicação divide-se em **três domínios claros**:

#### A. Plano Nativo (Rust — `src-tauri/`)
Cada subsistema vive em módulo dedicado (**SRP**), atrás de *traits* (**ISP / DIP**) injetadas no `AppState`, com comandos Tauri finos que apenas validam entrada, delegam ao serviço e retornam DTOs serializáveis:

1. **`window_manager`:** ciclo de vida da bandeja, alternância Overlay Lateral ↔ Janela Solta, persistência de posição/monitor e atalhos globais.
2. **`capture`:**
   - Trait `ClipboardReader`: leitura passiva do clipboard.
   - Trait `ScreenCapturer`: captura de tela inteira ou região recortada em imagem comprimida para envio à LLM.
3. **`secrets`:**
   - Trait `SecretStore` → `KeyringSecretStore` (Windows Credential Manager).
4. **`market`:**
   - `ItemParser` (inglês puro): transforma texto `Ctrl+C` do PoE 2 em estrutura tipada (`ItemClass`, `Rarity`, `BaseType`, `ItemLevel`, `Quality`, `Sockets`, `Implicits`, `Explicits`, `Corrupted`, `Requirements`).
   - `ModRelevanceSelector`: seleciona automaticamente os 2–4 mods mais relevantes por classe/slot do item (com margem nos rolls), aceitando lista explícita de **`priority_mods`** escolhida pelo usuário para sobrescrever/re-consultar.
   - Trait `PriceProvider`:
     - `Poe2EconomyProvider` (`poe2scout` / `poe.ninja`) para currencies, uniques, fragmentos e taxas de conversão (com cache local).
     - `GggTradeProvider` (API oficial de Trade + sincronização de `/api/trade2/data/stats` em cache local) com rate-limiter adaptativo.
   - `PriceEstimator`: agrega resultados de `PriceProvider` (**OCP**) e calcula **faixa de preço + porcentagem de confiança (0–100%)** de forma determinística (ponderando volume de listagens comparáveis, dispersão/outliers de preço, frescor das ofertas e cobertura dos mods prioritários), gerando também a URL direta da busca no Trade.
5. **`character`:**
   - Trait `CharacterSource`:
     - `GggOAuthSource`: fluxo OAuth 2.1 PKCE via navegador do sistema + listener temporário em `127.0.0.1`, consultando `GET /character/poe2` (`account:characters`).
     - `Pob2ImportSource`: decodifica código base64/zlib/XML do Path of Building 2 (incluindo `<PlayerStat>` calculados).
   - `CharacterProfileNormalizer`: resolve IDs da árvore de passivas via tabelas estruturadas do `knowledge.sqlite` e normaliza ambas as fontes em um `CharacterSnapshot` unificado.
   - *(Minha decisão técnica)* `BasicDefenseAggregator`: para personagens vindos da API da GGG (que não trazem totais calculados como o PoB2), calcula deterministicamente em Rust totais básicos de resistências, atributos e defesas dos itens equipados — evitando que a LLM erre contas simples de soma, enquanto deixa cálculos exatos de DPS para o PoB2.
6. **`rag`:**
   - Trait `KnowledgeStore` → `SqliteKnowledgeStore`:
     - *(Minha decisão técnica)* **Busca híbrida com modelo de embedding fixo e leve pré-computado no CI:** combina **FTS5 (BM25)** + busca vetorial (`sqlite-vec`) via Reciprocal Rank Fusion (RRF) usando um único modelo multilíngue leve em ONNX no Rust (baixado sob demanda com o pacote RAG, ex.: família `multilingual-e5-small`), de modo que perguntas em PT-BR encontrem conteúdo EN do PoE 2 sem custo de API e sem re-indexar na máquina do usuário. Degrada graciosamente para **FTS5 puro** caso o usuário opte pelo modo ultraleve sem vetores.
     - Também expõe consultas estruturadas diretas (`lookup_passive_nodes`, `lookup_item_base_mods`, `lookup_skill_gem`) nas tabelas relacionais do `knowledge.sqlite`.
   - `KnowledgePackUpdater`: consulta `manifest.json` no GitHub Releases, valida versão de patch e SHA-256 e atualiza o `knowledge.sqlite` em background sem tocar nos dados do usuário.
7. **`web_search`:**
   - Trait `WebSearchProvider` (rodando em Rust sem restrições de CORS):
     - **Padrão zero-chave (confiável):** `OfficialPoe2WebProvider` consultando APIs abertas e estáveis (MediaWiki API de `poe2wiki.net` + anúncios/patch notes oficiais de `pathofexile.com`).
     - **Busca aberta na web inteira (BYOK gratuito ou nativo):** `TavilySearchProvider` e `BraveSearchProvider` configuráveis com chave gratuita do usuário (funcionando também para Ollama local), além de busca nativa do provedor cloud quando suportada.
8. **`storage`:**
   - Banco separado `user-data.sqlite` para histórico de conversas, preferências, snapshots de builds e cache de mercado/stats (totalmente desacoplado de `knowledge.sqlite`).

#### B. Plano de Orquestração e Interface (TypeScript / React — `src/`)
Separado estritamente em `domain/`, `application/`, `infrastructure/` e `ui/` (**SRP + DIP**):

- **`domain/`:** interfaces e entidades puras sem dependência de React ou Tauri (`LlmProvider`, `ToolDefinition`, `ChatMessage`, `CharacterSnapshot`, `ParsedItem`, `PriceEstimate`, `ModPrioritySelection`).
- **`infrastructure/`:**
  - Adaptadores `LlmProvider` (**OCP / LSP**): `OllamaProvider` (e `OpenAiCompatibleLocalProvider`), `GeminiProvider`, `OpenAiProvider`, `AnthropicProvider`, `OpenRouterProvider` — cada um declarando capacidades (`supportsVision`, `supportsTools`, `supportsNativeWebSearch`, `contextWindow`).
  - Adaptadores IPC tipados encapsulando todas as chamadas `invoke(...)` ao Rust.
- **`application/`:**
  - `ChatOrchestrator`: coordena streaming, anexos de prints e execução em **dois modos** *(minha decisão técnica)*:
    1. **Modo Agentic (Tool Calling):** para modelos que suportam tools de forma confiável, a LLM decide dinamicamente quando chamar `search_poe2_knowledge`, `search_web`, `price_check_item`, `get_active_character`, `lookup_craft_mods`.
    2. **Modo Determinístico (Local Leve / `supportsTools: false`):** garante que modelos locais leves (3B–8B) continuem extremamente úteis rodando em paralelo ao PoE 2 — o orquestrador executa pré-recuperação automática no RAG, injeta um resumo compacto da build ativa e aciona `web_search` quando o toggle `[Web]` está ligado na UI, respeitando um orçamento rígido de tokens (`ContextBudgetManager`).
  - `SystemPromptComposer`: aplica regras fixas:
    - Estrito a **Path of Exile 2** (nunca misturar mecânicas de PoE 1).
    - Conversar no idioma escolhido pelo usuário (ex.: PT-BR), **mantendo termos de jogo, itens, bases, skills, keystones e mods em inglês**.
    - Nunca inventar preço; sempre reportar faixa estimada, % de confiança e mods considerados.
    - Deixar claro quando um diagnóstico de DPS depende de simulação no PoB2.
- **`ui/`:**
  - Painel enxuto responsivo (funciona bem tanto estreito na aba lateral quanto largo na janela solta): Chat com streaming e prints, Card interativo de Price Check (faixa de preço, badge de % de confiança, seleção rápida de mods prioritários + re-checar, ações de craft/upgrade), Painel de Build (GGG OAuth / PoB2) e Configurações.

#### C. Pipeline de Conhecimento RAG (Offline / CI — `knowledge-pipeline/`)
- Script independente no repositório (executável localmente ou via GitHub Actions a cada patch do PoE 2).
- *(Minha decisão técnica — conformidade legal + precisão)* Coleta **apenas fontes abertas/oficiais e resumos autorais do próprio projeto** (wiki CC do PoE 2, patch notes oficiais da GGG, dados estruturados do jogo para árvore de passivas / bases / mods / gemas). Guias de terceiros com direitos autorais (Maxroll, Mobalytics, etc.) **não** são redistribuídos no pacote público — são consultados apenas sob demanda via busca web ao vivo citando o link original.
- Gera e publica no **GitHub Releases**:
  - `poe2-knowledge-<patch>.sqlite` (contendo tabelas relacionais estruturadas + índice FTS5 + vetores pré-computados do modelo ONNX fixo).
  - `manifest.json` (versão, patch do PoE 2, URL de download, tamanho, SHA-256).

### 5.3 Roteiro de Entregas por Fases

- **Fase 1 — Fundação, Overlay e Chat Multimodal (MVP jogável):**
  - App Tauri com bandeja, modo Aba Lateral (`Alt+Space`), modo Janela Solta (2º monitor), captura de prints (`Alt+S`), cofre seguro (`keyring`), `LlmProvider` (Ollama + Gemini/OpenAI/Anthropic/OpenRouter), histórico em SQLite e regras de idioma híbrido (jogo EN / conversa adaptada).
- **Fase 2 — RAG Local Híbrido + Busca Web Confiável:**
  - Motor `SqliteKnowledgeStore` (FTS5 + embeddings ONNX fixos + tabelas estruturadas), `knowledge-pipeline/` gerando o primeiro pacote PoE 2 + `KnowledgePackUpdater`, provedores de busca web (zero-chave oficial + Tavily/Brave BYOK) e os dois modos do `ChatOrchestrator` (Agentic + Determinístico para modelos locais leves).
- **Fase 3 — Itens (`Ctrl+C`), Price Check com Confiança e Craft:**
  - `ItemParser` (EN), `ModRelevanceSelector` com override de mods prioritários pelo usuário, `GggTradeProvider` (com rate-limiter + fallback pro navegador) + `Poe2EconomyProvider`, `PriceEstimator` com cálculo determinístico de **% de confiança**, atalho `Alt+D`, card interativo e prompts/consultas estruturadas de craft.
- **Fase 4 — Conta GGG (OAuth 2.1), PoB2 e Diagnóstico de Build:**
  - `Pob2ImportSource`, `GggOAuthSource` (PKCE + `GET /character/poe2`), resolução de passivas via tabelas estruturadas do RAG, `BasicDefenseAggregator`, painel de build e contexto automático para análise de defesa, DPS, árvore de skills e itemização.

---

## 6. O que Fica a Cargo do Builder

Decisões livres para a fase de planejamento e implementação, desde que respeitem SOLID e as restrições acima:
- Versões exatas e stack de UI (ex.: Tauri v2, React 19, Vite, Tailwind CSS, biblioteca de componentes, gerenciamento de estado como Zustand).
- Escolha do SDK de IA na camada TypeScript (ex.: Vercel AI SDK vs clientes dedicados atrás de `LlmProvider`).
- Crates específicas em Rust (ex.: `rusqlite`, `sqlite-vec`, `fastembed`/`ort`, `keyring`, `xcap`, `reqwest`, `tauri-plugin-global-shortcut`, `tauri-plugin-clipboard-manager`).
- Fórmula exata dos pesos do score de confiança (desde que documentada, determinística e testada unitariamente).
- Detalhes visuais (tema escuro inspirado no PoE 2, tipografia, ícones, layout responsivo).
- Esquema detalhado de tabelas em `user-data.sqlite` e `knowledge.sqlite`, suíte de testes unitários/integração (com fixtures reais de itens PoE 2 em inglês e mocks de traits/interfaces) e empacotamento NSIS/MSI + auto-updater via GitHub Releases.
