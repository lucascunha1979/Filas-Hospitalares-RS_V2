# Painel Regulação RS — deploy no GitHub Pages (v3)

Site estático (não precisa de build, servidor, nem Node/Python instalado para
rodar). Só precisa dos arquivos desta pasta publicados em algum lugar que
sirva arquivos estáticos — o GitHub Pages faz isso de graça.

## Novidades desta versão (v5, 29/08/2026)

Dois ajustes, um de correção e um de análise nova:

- **Corrigido bug visual grave dos gráficos de barra** (rankings de Especialidade Mãe, Sub Especialidade e Taxa de crescimento populacional): os rótulos apareciam sobrepostos/ilegíveis. Causa raiz: a altura calculada em JavaScript era aplicada na mesma `<div>` que tem `max-height` no CSS — quando isso acontece, o menor vence e o conteúdo real ficava sempre travado em 420px, não importa o valor mandado pelo JS. Corrigido movendo a altura calculada para uma `<div>` filha nova, mantendo a `<div>` externa só com a rolagem. Verificado visualmente num navegador real (não só por teste automatizado) antes de entregar.
- **Nova seção "Taxa da fila por 1.000 hab" na aba População** (fila de espera ÷ população, não confundir com a taxa de crescimento populacional que já existia): série histórica estadual 2023–2025 por especialidade (fotografia de dezembro de cada ano ÷ população do mesmo ano) e um parâmetro atual (fila 2026 ÷ população 2025) por Município/Região/Macrorregião/Estado, com mapa e gráfico de barras, ambos por especialidade.

## Novidades da versão anterior (v3, 26/08/2026)

Painel já confirmado como correto pela Marta (números batendo com a página
oficial da SES-RS) — esta leva foi só ajustes de comparação/usabilidade:

- **Seletor "Nível de comparação" (abrangência)**: Estado / Macrorregião /
  Região de Saúde / Município. Antes, filtrar por macrorregião ou região só
  restringia QUAIS municípios apareciam — cada um continuava colorido e
  ranqueado pelo próprio valor, o que não permitia comparar regiões entre
  si de verdade. Agora, ao escolher Região/Macrorregião/Estado, o mapa e as
  duas tabelas de ranking (Maiores Filas, Maior variação populacional)
  mostram o valor **agregado** do grupo inteiro — soma da fila/população de
  todos os municípios daquele grupo, não a média. Clicar num município no
  mapa faz drill-down: de Macrorregião → Região → Município.
- **Rótulos das barras não são mais cortados.** Os gráficos de ranking
  (Especialidade Mãe, Sub Especialidade, População por região, Taxa de
  crescimento) agora forçam `autoSkip:false` no eixo de categorias — antes
  o Chart.js "pulava" nomes quando a barra não cabia o texto no tamanho
  padrão, dando a impressão de menos especialidades do que realmente
  existiam. Altura por barra aumentada de 22 para 26px.
- **Tempo mediano por sub especialidade agora é um `<select>`**, não mais
  um campo de texto livre — o usuário escolhe entre as sub especialidades
  que realmente existem nos dados, sem risco de digitar um nome errado.
- **Nova métrica: Taxa da fila por 1.000 habitantes** (Total Geral da Lista
  de Espera ÷ população × 1000), disponível no seletor do mapa de Fila de
  Espera e como coluna "Taxa/1.000 hab" na tabela de Maiores Filas —
  calculável em qualquer abrangência (município, região, macrorregião,
  estado). A taxa agregada é sempre soma da fila do grupo dividida pela
  soma da população do grupo — nunca a média das taxas municipais.

## Passo a passo (GitHub Pages)

1. Crie um repositório novo no GitHub (pode ser público), por exemplo
   `regulacao-rs-dashboard`.
2. Copie **todo o conteúdo desta pasta** (`index.html`, `style.css`, `app.js`
   e a pasta `dados/` inteira) para dentro do repositório — na raiz, sem
   subpasta.
3. Suba (commit + push) esses arquivos para a branch `main`.
4. No GitHub: **Settings → Pages → Build and deployment → Source** = "Deploy
   from a branch", **Branch** = `main` / pasta `/ (root)`. Salve.
5. Em 1–2 minutos o site fica no ar em
   `https://SEU-USUARIO.github.io/regulacao-rs-dashboard/`.

Não precisa de nenhuma chave de API nem configuração adicional — os gráficos
(Chart.js) e o mapa (Leaflet, com tiles OpenStreetMap) são carregados de um
CDN público, e os dados são os arquivos JSON/GeoJSON da pasta `dados/`.

## Como testar localmente antes de publicar

Navegadores bloqueiam `fetch()` de arquivo local por segurança
(`file:///…`), então abrir o `index.html` com duplo clique pode não carregar
os dados. O jeito certo de testar localmente:

**Com Python (já vem no Windows/Mac/Linux geralmente):**
```
cd dashboard_rs
python -m http.server 8000
```
Depois abra `http://localhost:8000` no navegador.

**Com VS Code:** extensão "Live Server", botão direito no `index.html` →
"Open with Live Server".

Se algo não carregar, aperte F12 no navegador (aba Console) e me mande a
mensagem de erro.

## Como atualizar os dados todo mês

Não precisa mexer no `index.html`/`style.css`/`app.js` — só trocar o
conteúdo da pasta `dados/`:

1. Rode o robô de extração (`robo_extrair_completo_v8.py`/`_colab_v8.ipynb`,
   o mais recente) → gera um novo `extracao_regulacao_rs_AAAA-MM-DD.xlsx`.
2. Rode `preparar_dashboard_colab_v2.ipynb` (ou `prep_dados_dashboard_v2.py`)
   apontando para esse novo xlsx (e o mesmo `mapa_saude_rs.gpkg`, que não
   muda) → gera uma nova pasta `dados_site/`.
3. Substitua o conteúdo de `dados/` no repositório pelos novos arquivos e
   suba (commit + push). O `meta.json` novo já vem com a data de extração
   atualizada, que aparece automaticamente no cabeçalho do site.

## Estrutura de dados esperada pelo site (`dados/`)

| Arquivo | Precisa ter |
|---|---|
| `municipios.geojson` | 1 feature por município, com geometria + campos de fila, população e as taxas por 1.000 hab (`fila_geral_por_1000_hab`, `fila_60_por_1000_hab`) |
| `ranking_especialidade_por_mun.json` | objeto `{ "nome do município": [ {EspecialidadeMae, Total_Fila, ...} ] }` |
| `ranking_subespecialidade_por_mun.json` | igual, com `SubEspecialidade` |
| `tempo_mediano_subespecialidade.json` | lista de objetos por sub especialidade (estadual) |
| `historico_especialidade_mae.json` | lista de objetos, 1 por (mês, especialidade) |
| `historico_central_regulacao.json` | lista de objetos, 1 por mês (precisa do campo `Total Fila de Espera`, usado na linha "Total") |
| `populacao_por_macrorregiao.json` / `populacao_por_regiao_saude.json` | agregados por grupo: população (`pop_2023/2024/2025`) **e, desde a v2 do prep, também fila** (`fila_geral`, `fila_60`, `fila_geral_por_1000_hab`, `fila_60_por_1000_hab`) |
| `meta.json` | `{ data_extracao_fila, municipios, gerado_em }` |

O nível "Estado (RS)" da abrangência não precisa de arquivo próprio: o
`app.js` soma os 497 municípios do próprio `municipios.geojson` na hora, no
navegador, via a função `agregarPorAbrangencia()`.

Se os nomes dos campos dentro desses arquivos mudarem, é preciso ajustar
`app.js` (as constantes `CAMPO_MUN`, `CAMPO_REGIAO`, `CAMPO_MACRO` no topo do
arquivo, e os nomes de coluna usados em cada função `render...`/`agregarPorAbrangencia`).

## Como isso foi verificado antes de entregar

- HTML validado (tags balanceadas) e todos os `id` usados no `app.js`
  conferidos contra o `index.html`.
- `app.js` validado sintaticamente (`node --check`).
- **Teste automatizado com `jsdom`** simulando um navegador real: carrega o
  `index.html`, injeta os dados reais de `dados/`, roda o `app.js` de ponta
  a ponta e confere, entre outras coisas:
  - o seletor de abrangência tem as 4 opções e, ao trocar para
    Macrorregião/Estado, as tabelas de ranking passam a mostrar um valor
    agregado por grupo (não mais 1 linha por município);
  - a taxa da fila por macrorregião bate com "soma da fila do grupo ÷ soma
    da população do grupo × 1000" (não a média das taxas municipais);
  - clicar num município no mapa, com abrangência em Macrorregião, faz
    drill-down para Região (e depois para Município);
  - todos os gráficos de barra horizontal (ranking de especialidade, sub
    especialidade, população por região, taxa de crescimento) têm
    `autoSkip:false` no eixo de categorias;
  - o campo de busca de tempo mediano virou um `<select>` populado com
    todas as sub especialidades, e filtrar por uma delas funciona;
  - nenhum erro JS não tratado foi lançado durante todo o teste.
- **Ainda não testado num navegador real** (o ambiente onde isso foi gerado
  não tem acesso à internet para carregar tiles/CDN de verdade) — recomendo
  testar localmente (ver seção acima) antes de publicar, e me avisar se
  algo parecer errado visualmente (o teste automatizado confere a lógica,
  não a aparência).

## Pendências conhecidas (não bloqueiam o deploy)

- Nenhuma pendência de dado conhecida no momento — a extração de
  Especialidade Mãe está em 74/74 desde o robô v6, e o robô v8 corrige o
  timeout de `networkidle` no carregamento inicial da página (ver
  `investigacao_powerbi_regulacao_rs_v11.md` para o histórico do robô).
