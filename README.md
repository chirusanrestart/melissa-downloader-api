# Melissa Downloader API 🐢

API HTTP em Node.js nativo, sem Express. Para vídeos do TikTok, tenta primeiro o TikWM e, se ele falhar, usa `yt-dlp` como fallback no servidor. Para YouTube, usa o SaveAPI quando `SAVEAPI_API_KEY` estiver configurada e mantém `yt-dlp`, VideoScale e o agente reverso como fallbacks. Instagram continua usando `yt-dlp`; a pesquisa de pins do Pinterest usa `pinterest-dl`. O conteúdo de vídeo é transmitido diretamente ao cliente, sem salvar o vídeo inteiro em disco ou na memória.

## Endpoints

- `GET /` e `/health`: verificação de saúde.
- `POST /download`: extrai e transmite mídia do TikTok, YouTube ou Instagram; no YouTube aceita `mode: audio` ou `mode: video`.
- `POST /youtube/search`: pesquisa um nome no YouTube e devolve metadados do primeiro resultado em JSON.
- `POST /youtube/playlist`: lê os itens de uma playlist do YouTube e devolve até 100 URLs e títulos em JSON.
- `POST /pinterest/search`: pesquisa pins no Pinterest usando `pinterest-dl` em modo API, sem instalar navegador.

Todos os endpoints POST exigem o secret `API_KEY` e o cabeçalho `X-API-Key`.

## YouTube via SaveAPI

Quando `SAVEAPI_API_KEY` estiver configurada, a rota existente `POST /download` usa o SaveAPI como primeira opção para links do YouTube. O servidor solicita vídeo em 720p ou áudio M4A e retransmite o fluxo ao cliente. A chave do SaveAPI fica somente nos Secrets do servidor; ela nunca é enviada ao bot.

A integração chama diretamente `/v1/youtube/create` e não consulta `/v1/youtube/info` antes, evitando a cobrança adicional dessa consulta. Cada criação bem-sucedida custa 10 créditos no SaveAPI. Se o serviço estiver sem chave ou falhar antes de começar a resposta, a API continua pela cadeia de fallbacks que já existia.

Configure `SAVEAPI_API_KEY` nos Secrets do Hostless. Sem essa variável, o comportamento anterior permanece.

### Exemplo de requisição

```http
POST /download
Content-Type: application/json
X-API-Key: SUA_CHAVE
```

TikTok:
```json
{"url":"https://www.tiktok.com/@usuario/video/1234567890"}
```

YouTube:
```json
{"url":"https://www.youtube.com/watch?v=ID_DO_VIDEO"}
```

Instagram Reel público:
```json
{"url":"https://www.instagram.com/reel/C3EW2ipRfpg/"}
```

As rotas `/youtube/search` e `/youtube/playlist` retornam JSON; a playlist é limitada a 100 itens por chamada. A resposta bem-sucedida de `/download` é a mídia binária. O servidor transmite pelo fluxo HTTP nativo, sem dividir manualmente a resposta em blocos de 64 KB. O limite do vídeo é 500 MiB para TikTok; o YouTube é transmitido em fluxo, sem arquivo temporário, e depende da disponibilidade de um formato MP4 que já contenha áudio e vídeo juntos. A rota `POST /media/figsom` aceita vídeos de até 256 MiB por padrão (`FIGSOM_MAX_INPUT_BYTES`, configurável até 500 MiB); o arquivo de entrada é gravado temporariamente em disco para o FFmpeg, sem carregar o vídeo inteiro na RAM. A resposta binária completa (cabeçalho de transporte + WebP + áudio) fica limitada a 1.000.000 bytes. O áudio é Ogg/Opus mono, com até 5 segundos e limite rígido de 256.000 bytes; a API extrai e mede o áudio antes de codificar a animação, reservando o espaço restante para o WebP e seus metadados.

### Conversão de mídia na nuvem

Os comandos do Chiru San Bot podem usar estas rotas autenticadas para enviar a mídia em base64 e receber o arquivo convertido como resposta binária:

- `POST /media/sticker`: imagem para figurinha WebP 512×512; com `animated: true`, usa FFmpeg para criar figurinha animada de até 30 segundos.

### Compressão adaptativa de figurinhas animadas

Na rota `POST /media/sticker`, quando `animated: true`, a API usa perfis adaptativos para tentar manter a fluidez sem ultrapassar **1.000.000 bytes na saída final** (incluindo metadados), com duração máxima de 30 segundos. A primeira tentativa considera duração e FPS de origem; depois cada WebP é medido de verdade. Se ultrapassar o orçamento, a API recalcula qualidade, resolução e FPS, priorizando preservar FPS e reduzindo o quadro quando necessário. Quando sobra orçamento, também tenta refinar o perfil para recuperar fluidez ou qualidade.

A conversão mantém o limite de **30 segundos** e o enquadramento quadrado sem deformar a proporção da imagem. O processamento tem orçamento total de até 180 segundos, com tentativas individuais limitadas a 45 segundos. A rota `POST /media/figsom` continua separada, usando seu encoder adaptativo próprio e limite de 1.000.000 bytes para o WebP.

**Compatibilidade:** 1.000.000 bytes é o teto configurado nesta rota para o fluxo de envio direto usado pelo bot. A documentação oficial de figurinhas animadas do WhatsApp ainda indica 500 KiB por figurinha e 10 segundos para pacotes oficiais; portanto, arquivos acima de 500 KiB não devem ser considerados compatíveis com a importação desses pacotes.
- `POST /media/toimg`: WebP de entrada para PNG.
- `POST /media/hd`: realça uma imagem JPEG com o perfil solicitado: `balanced`, `anime`, `sharp`, `vivid`, `natural` ou `beauty`.

Exemplo de corpo JSON para `/media/hd`:

```json
{"data":"BASE64_DA_IMAGEM","profile":"vivid"}
```

Para `/media/sticker`, use `{"data":"BASE64_DA_MIDIA","animated":false}`. Para `/media/toimg`, basta enviar `{"data":"BASE64_DA_FIGURINHA_WEBP"}`. O limite de entrada é 12 MiB por mídia. Todas as rotas POST exigem `X-API-Key`. O bot pode recorrer ao processamento local se a API estiver indisponível.

## Pinterest: pesquisar pins

```http
POST /pinterest/search
Content-Type: application/json
X-API-Key: SUA_CHAVE
```

```json
{"query":"anime wallpaper","max":20}
```

A resposta é JSON com `count` e `results`, incluindo os metadados e URLs disponibilizados por `pinterest-dl`. O limite é de 1 a 60 resultados por pedido. Essa rota pesquisa pins e devolve metadados/links, não transmite um arquivo de imagem como a rota `/download`. A pesquisa tem timeout de 45 segundos e limite de 2 MiB para a resposta interna.

## IA do Chiru: Groq e Tavily

O bot envia as solicitações para esta API; as chaves dos provedores ficam somente nos Secrets do servidor.

- `POST /ai/chat`: envia mensagens à Groq. Cada solicitação começa pela próxima chave configurada, em rotação circular entre `groq_api_1`, `groq_api_2` e `groq_api_3`. Se a chave escolhida falhar por autenticação, limite ou indisponibilidade, o servidor tenta as outras chaves uma vez. O modelo padrão é `openai/gpt-oss-120b`, alterável por `GROQ_MODEL` ou pelo modelo informado pelo bot.
- `POST /ai/models`: consulta o catálogo de modelos ativos da Groq usando as chaves protegidas no servidor.
- `POST /ai/search`: pesquisa na web usando Tavily, com a chave `PESQUISA_API`.

As três rotas exigem `X-API-Key` e usam JSON. Chat e pesquisa têm limite de corpo de 256 KiB; o catálogo não exige parâmetros. A rota de chat recebe `messages` com `role` e `content`; opcionalmente aceita `model`, `temperature` e `max_tokens`. A pesquisa recebe `query` e, opcionalmente, `search_depth` (`basic` ou `advanced`) e `max_results` (1 a 10).

Exemplo de chat:

```http
POST /ai/chat
Content-Type: application/json
X-API-Key: SUA_CHAVE
```

```json
{"messages":[{"role":"user","content":"Olá!"}]}
```

Exemplo de pesquisa:

```http
POST /ai/search
Content-Type: application/json
X-API-Key: SUA_CHAVE
```

```json
{"query":"notícias recentes sobre tecnologia","max_results":5}
```

Configure `API_KEY`, `groq_api_1`, `groq_api_2`, `groq_api_3`, `GROQ_MODEL` e `PESQUISA_API` nos Secrets do Hostless. Não coloque chaves reais no Git. O endpoint de saúde informa apenas quantas chaves Groq estão configuradas e se Tavily está configurada, sem revelar valores.

## Executar localmente

Requisitos: Node.js 20 ou superior e Python 3. O Dockerfile instala `yt-dlp`, `curl_cffi` e `pinterest-dl` no mesmo ambiente Python. O Pinterest usa o modo API da biblioteca, sem Playwright/Chromium.

```bash
git clone https://github.com/chirusanrestart/melissa-downloader-api.git
cd melissa-downloader-api
API_KEY="sua-chave-de-teste" PORT=8000 npm start
```

Para o YouTube, o servidor chama `yt-dlp` com `--js-runtimes node` e `--remote-components ejs:github`. O runtime Node.js não substitui o executável `yt-dlp`; ambos precisam estar disponíveis.

## Docker e Hostless

O Dockerfile instala as dependências Python no ambiente virtual `/opt/venv` e usa Node.js 22. A aplicação escuta em `0.0.0.0:8000`; o Hostless deve encaminhar tráfego para a porta 8000 e verificar `/health`.

Configure `API_KEY` nos Secrets do Hostless. Não coloque chaves reais no Git.

## Limitações

- TikTok tenta primeiro a API externa TikWM e usa `yt-dlp` no servidor se o TikWM falhar. O fallback requer que o executável `yt-dlp` e os componentes de runtime necessários estejam instalados no ambiente Hostless.
- A extração do Instagram pode falhar se a publicação não for pública, exigir login ou o Instagram bloquear a requisição mesmo com impersonação.
- A pesquisa do Pinterest depende da disponibilidade da API usada pela biblioteca `pinterest-dl` e pode ser limitada pelo próprio Pinterest.
- A extração do YouTube pode falhar se o YouTube alterar seus mecanismos, se o runtime Node.js não estiver disponível, ou se o formato combinado MP4 não existir para o vídeo.
- A saída direta do `yt-dlp` é intencional: se ocorrer erro depois do início do vídeo, a conexão será encerrada para não apresentar um arquivo parcial como completo.
- Use apenas conteúdo que você tem autorização para baixar.


## Fallback reverso pelo Termux

Se as tentativas locais do YouTube e o VideoScale falharem, a API pode delegar a última tentativa ao agente Termux do A10s. A fila, o polling e o recebimento do arquivo ficam hospedados na própria Melissa Downloader API. O agente usa a conexão residencial e devolve a mídia diretamente à API, sem passar pelo servidor IPTV.

O endereço de retorno é definido diretamente no código como `https://melissa-api-server.hostless.app/reverse-download`; não configure endereço do IPTV nesse fluxo. O agente Termux usa a mesma `API_KEY` privada já configurada nos Secrets desta API. Não é necessário criar outro token.

O agente abre uma conexão WebSocket persistente em `wss://melissa-api-server.hostless.app/download-agent/connect`, autenticada com a mesma `X-API-Key`. O A10s envia heartbeats periódicos para indicar que continua online; a API envia as tarefas pelo canal assim que precisa do celular. O arquivo continua retornando por `POST /download-agent/respond/:id`. O tempo limite pode ser ajustado por `REVERSE_AGENT_TIMEOUT_MS`.

A integração reversa aceita apenas URLs oficiais HTTPS do YouTube e os modos `video` e `audio`.


## GIFs e figurinhas via GIPHY

Configure `GIPHY_API_KEY` nos Secrets do servidor. A chave fica apenas na API, nunca no bot. As rotas abaixo exigem o cabeçalho `X-API-Key` já usado pelo restante do serviço:

- `GET /media/gifs/random` ou `GET /media/gifs/random?q=anime`
- `GET /media/stickers/random` ou `GET /media/stickers/random?q=anime`
- `GET /media/gifs/search?q=anime&limit=10&offset=0`
- `GET /media/stickers/search?q=anime&limit=10&offset=0`

As respostas trazem URLs HTTPS diretas do provedor, metadados e a atribuição `Powered By GIPHY`. A API não armazena nem faz proxy dos arquivos de mídia. As buscas aceitam `limit` de 1 a 25. O uso depende da chave e dos limites/termos da GIPHY; configure a chave de beta ou produção conforme a aprovação do provedor.
