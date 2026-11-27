# Deploy no Railway

1. Suba o projeto para o GitHub (`git add . && git commit -m "v4" && git push`). O Railway faz o redeploy sozinho.
2. Projeto novo: **New Project → Deploy from GitHub** e escolha o repositório. O `railway.json` já define o comando de início.
3. **Volume (obrigatório para não perder as mesas):** no serviço, *Add Volume* com qualquer caminho de montagem (ex.: `/data`). O app usa `RAILWAY_VOLUME_MOUNT_PATH` automaticamente. Sem volume, o banco é apagado a cada deploy.
4. O endereço público fica em **Settings → Networking → Public Networking** (ou `railway domain` na CLI).

## Coletor

- Defina `INGEST_TOKEN` (16+ caracteres, ex.: `openssl rand -hex 24`) no site e no coletor. Sem ele as rotas de ingestão respondem 503.
- `INGEST_AUTO_USER` (opcional, padrão `admin`): dono das mesas que a coleta liga sozinha. Na primeira mão de uma mesa real nova, o site usa a mesa desse usuário com o mesmo nome ou cria uma. Deixe vazio para exigir o vínculo manual em **Administração → Coleta automática**.
- Na mesma conta do Railway, o coletor pode usar a rede privada: `SITE_URL=http://<serviço>.railway.internal:<PORT>`.

Node 22.13 ou mais novo. Nenhuma variável de ambiente é obrigatória; `PORT` é definida pelo Railway.

## Atualizando da v3.5

O banco antigo continua funcionando. As tabelas de padrões das versões anteriores (`event_stats`, `ngram_stats`, `state_stats`, `human_*`) ficam no arquivo, sem uso — o bot v4 não lê nenhuma delas. O endereço antigo `/human.html` redireciona para a mesa.
