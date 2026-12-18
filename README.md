# health-render

Serviço leve em Node.js (zero dependências externas) e Docker para enviar requisições `GET` periódicas a cada **10 minutos** (configurável) para URLs cadastradas — ideal para manter serviços no Render ativos e acompanhar a disponibilidade.

Já inicia pré-cadastrado com:
- `https://senai-telemetry.onrender.com/health`

## Funcionalidades

- Painel web simples para **cadastrar, pausar/ativar, testar agora e remover** links.
- Ajuste do intervalo **individual por link** (em minutos, de `1` a `1440`, com sugestões rápidas e contagem regressiva por link).
- Persistência em arquivo JSON (`./data/targets.json`) com histórico das últimas 20 verificações por link.
- Logs claros no stdout (`docker logs -f health-render`).
- Endpoint `/healthz` e `HEALTHCHECK` configurados no Docker.
- Zero dependências externas de npm (imagem Alpine enxuta e build rápido).

## Como rodar com Docker Compose (recomendado)

```bash
git clone https://github.com/professor-rafael-selvagio/health-render.git
cd health-render
cp .env.example .env
# Edite o .env e defina AUTH_USER, AUTH_PASSWORD (e PORT, se desejar)
nano .env
docker compose up -d --build
```

Acesse o painel em: `http://localhost:3000` (ou `http://IP_DO_SERVIDOR:3000`).

Para acompanhar os logs das requisições:

```bash
docker compose logs -f
```

Para parar o serviço:

```bash
docker compose down
```

> **Dica de permissão no Linux:** o container roda com o usuário não-root `node` (UID `1000`). Se a pasta `./data` for criada pelo `root` no servidor, rode:
> ```bash
> mkdir -p data && sudo chown -R 1000:1000 data
> ```

## Como rodar com Docker diretamente

```bash
docker build -t health-render .
docker run -d \
  --name health-render \
  --restart unless-stopped \
  -p 3000:3000 \
  -e TZ=America/Sao_Paulo \
  -v "$(pwd)/data:/app/data" \
  health-render
```

## Como rodar localmente (sem Docker)

Requer Node.js 20 ou superior. Crie o `.env` (`cp .env.example .env`) e rode:

```bash
npm run dev
```

Rodar os testes:

```bash
npm test
```

## Variáveis de ambiente

Veja [.env.example](.env.example):

| Variável | Padrão | Descrição |
| --- | --- | --- |
| `PORT` | `3000` | Porta HTTP do servidor |
| `AUTH_USER` | *(vazio)* | Usuário (e-mail) para login no painel web (obrigatório) |
| `AUTH_PASSWORD` | *(vazio)* | Senha para login no painel web (obrigatória) |
| `SESSION_SECRET` | *(aleatório)* | Segredo HMAC para assinar a sessão (opcional; manter fixo preserva o login após restart) |
| `COOKIE_SECURE` | `false` | Use `true` se o painel for acessado apenas via HTTPS |
| `INTERVAL_MINUTES` | `10` | Intervalo inicial em minutos entre os GETs (1 a 1440) |
| `REQUEST_TIMEOUT_MS` | `45000` | Tempo máximo de espera por requisição GET (ms) |
| `CHECK_ON_START` | `true` | Executa um GET imediato ao iniciar o container |
| `DATA_FILE` | `/app/data/targets.json` | Caminho do arquivo de persistência |

## API HTTP

- `GET /healthz` — status do container
- `GET /api/state` — intervalo, próxima execução e lista de links
- `POST /api/targets` — cadastra link (`{ "name": "Meu App", "url": "https://..." }`)
- `PATCH /api/targets/:id` — atualiza `name`, `url` ou `enabled`
- `DELETE /api/targets/:id` — remove link
- `POST /api/targets/:id/ping` — executa GET imediato em um link
- `POST /api/ping-all` — executa GET imediato em todos os links ativos
- `PATCH /api/settings` — altera o intervalo (`{ "intervalMinutes": 10 }`)
