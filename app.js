/* ==========================================================================
   Painel Regulação RS — app.js  (v3)
   Site estático (sem build). Consome os JSON/GeoJSON em ./dados/.
   Gerados por prep_dados_dashboard_v2.py a partir da extração do robô Power
   BI + mapa_saude_rs.gpkg (ver README.md para regenerar mensalmente).

   Mudanças da v2 (pedidos da Marta em 21/08/2026):
   - Mapas ganharam camada de tiles OpenStreetMap.
   - Série histórica de Central de Regulação ganhou a linha "Total".
   - Rankings por Especialidade/Sub Especialidade mostram TODAS as
     categorias, com scroll no lugar do corte em top 12.
   - Taxa de crescimento populacional por 1.000 habitantes (‰).
   - Todo gráfico ganhou botão de expandir (modal) e baixar como PNG.
   - Botão "Exportar PDF" com banner de filtro ativo sempre visível.

   Mudanças da v3 (pedidos da Marta em 26/08/2026 — painel já validado
   como correto, só ajustes de comparação/usabilidade):
   1. NOVO conceito de "abrangência" (estado.abrangencia): um seletor
      "Nível de comparação" (Estado/Macrorregião/Região/Município) que
      controla o MAPA e as tabelas de ranking (fila e população). Antes,
      filtrar por macrorregião/região só restringia QUAIS municípios
      apareciam, mas cada um continuava colorido/ranqueado pelo seu
      próprio valor — impossível comparar regiões entre si de verdade.
      Agora, quando a abrangência é Região/Macrorregião/Estado, os
      municípios daquele grupo são somados e todos aparecem com a MESMA
      cor/valor do grupo (calculado por `agregarPorAbrangencia()`,
      inteiramente no navegador a partir do próprio `municipios.geojson`
      — não precisa de nenhum arquivo novo além dos agregados de
      população que já existiam). O filtro de macrorregião/região/
      município continua funcionando do jeito de sempre, só que agora é
      ortogonal à abrangência: filtro = "o que entra na conta", 
      abrangência = "como agrupar o que entrou".
   2. Gráficos de ranking (Especialidade Mãe / Sub Especialidade / Taxa de
      crescimento) agora forçam `autoSkip:false` no eixo de categorias —
      antes o Chart.js "pulava" rótulos quando a altura por barra não
      cabia o texto default, dando a impressão de mais barras do que
      especialidades nomeadas. Altura por barra aumentada de 22 para 26px.
   3. Tempo mediano por sub especialidade: campo de busca por texto virou
      um <select> com todas as sub especialidades listadas — o usuário
      escolhe em vez de digitar (texto livre saiu de linha).
   4. NOVA métrica "Taxa da fila por 1.000 habitantes" (Total Geral da
      Lista de Espera dividido pela população x 1000), disponível no
      seletor do mapa de fila e como coluna na tabela de Maiores Filas —
      também respeita a abrangência (a taxa agregada é a soma da fila do
      grupo dividida pela soma da população do grupo, não a média das
      taxas municipais).
   ========================================================================== */

const CAMPO_MUN = "nome_municipio";
const CAMPO_REGIAO = "Região de Saúde";
const CAMPO_MACRO = "Macrorregião de Saúde";

const MESES_ORDEM = { jan:1, fev:2, mar:3, abr:4, mai:5, jun:6, jul:7, ago:8, set:9, out:10, nov:11, dez:12 };

const PALETA = ["#134e79","#e07b28","#2e9e5b","#c1443c","#5fa8d3","#8b5cf6","#0e7490","#a16207","#be185d","#4d7c0f"];

const RAMP_FILA   = ["#fff2cc","#ffd966","#f6b26b","#e07b28","#c1443c","#8b1e1e"];
const RAMP_POP     = ["#e8f3fa","#bcdff0","#8cc7e3","#5fa8d3","#2f7fb0","#134e79"];
const RAMP_DIVERGENTE = ["#c1443c","#e59389","#f4d9d5","#dfeee2","#8fc79e","#2e9e5b"];

const ALTURA_POR_BARRA = 26; // px por barra nos rankings roláveis (v3: era 22, aumentado p/ rótulo não cortar)
const ALTURA_MIN_GRAFICO = 260;

const estado = {
  filtros: { macrorregiao: "", regiao: "", municipio: "" },
  abrangencia: "municipio", // v3: "municipio" | "regiao" | "macrorregiao" | "estado"
  dados: {},
  mapas: {},      // instâncias leaflet
  camadas: {},    // geojson layers
  graficos: {},   // instâncias chart.js
  graficoModal: null,
  ordenacao: {},  // estado de ordenação das tabelas
};

// -------------------------------------------------------------------------
// utilidades
// -------------------------------------------------------------------------
function fmtN(n, casas = 0) {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  return Number(n).toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas });
}
function fmtPct(n, casas = 2) {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  const sinal = n > 0 ? "+" : "";
  return `${sinal}${Number(n).toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas })}%`;
}
function fmtPermil(n, casas = 2) {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  const sinal = n > 0 ? "+" : "";
  return `${sinal}${Number(n).toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas })}‰`;
}
function fmtTaxaPermil(n, casas = 2) {
  // v5: como fmtPermil, mas sem o sinal "+" -- taxa da fila e' um NIVEL
  // (fila/pop), nao uma variacao/crescimento, entao nao faz sentido mostrar
  // "+29,00‰" como se fosse um aumento.
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  return `${Number(n).toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas })}‰`;
}
function numOuNulo(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (s === "" || s === '""' || s.toLowerCase() === "nan") return null;
  const n = Number(s);
  return Number.isNaN(n) ? null : n;
}
async function carregarJSON(caminho) {
  const resp = await fetch(caminho);
  if (!resp.ok) throw new Error(`Falha ao carregar ${caminho}: ${resp.status}`);
  return resp.json();
}
function ordenarMesAno(a, b) {
  // "ago/2023" -> compara ano, depois mês
  const [ma, ya] = a.split("/");
  const [mb, yb] = b.split("/");
  if (ya !== yb) return Number(ya) - Number(yb);
  return (MESES_ORDEM[ma] || 0) - (MESES_ORDEM[mb] || 0);
}
function mediaMovel(valores, janela = 3) {
  return valores.map((_, i) => {
    const ini = Math.max(0, i - janela + 1);
    const fatia = valores.slice(ini, i + 1).filter((v) => v !== null && v !== undefined);
    if (!fatia.length) return null;
    return fatia.reduce((a, b) => a + b, 0) / fatia.length;
  });
}
function quantis(valores, n) {
  const v = valores.filter((x) => x !== null && x !== undefined && !Number.isNaN(x)).sort((a, b) => a - b);
  if (!v.length) return [];
  const cortes = [];
  for (let i = 1; i < n; i++) {
    const idx = Math.floor((i / n) * (v.length - 1));
    cortes.push(v[idx]);
  }
  return cortes;
}
function corSequencial(valor, cortes, paleta) {
  if (valor === null || valor === undefined || Number.isNaN(valor)) return "#d9dfe6";
  let i = 0;
  while (i < cortes.length && valor > cortes[i]) i++;
  return paleta[Math.min(i, paleta.length - 1)];
}
function corDivergente(valor, maxAbs, paleta) {
  if (valor === null || valor === undefined || Number.isNaN(valor)) return "#d9dfe6";
  const meio = (paleta.length - 1) / 2;
  const pos = meio + (valor / (maxAbs || 1)) * meio;
  const i = Math.max(0, Math.min(paleta.length - 1, Math.round(pos)));
  return paleta[i];
}

// -------------------------------------------------------------------------
// carregamento inicial
// -------------------------------------------------------------------------
async function iniciar() {
  const base = "dados/";
  const [
    meta, municipiosGeo, rankEsp, rankSub, tempoMediano,
    histEsp, histCentral, popMacro, popRegiao,
  ] = await Promise.all([
    carregarJSON(base + "meta.json"),
    carregarJSON(base + "municipios.geojson"),
    carregarJSON(base + "ranking_especialidade_por_mun.json"),
    carregarJSON(base + "ranking_subespecialidade_por_mun.json"),
    carregarJSON(base + "tempo_mediano_subespecialidade.json"),
    carregarJSON(base + "historico_especialidade_mae.json"),
    carregarJSON(base + "historico_central_regulacao.json"),
    carregarJSON(base + "populacao_por_macrorregiao.json"),
    carregarJSON(base + "populacao_por_regiao_saude.json"),
  ]);

  estado.dados = { meta, municipiosGeo, rankEsp, rankSub, tempoMediano, histEsp, histCentral, popMacro, popRegiao };

  preencherMeta();
  montarFiltros();
  montarAbas();
  montarMapaFila();
  montarMapaPopulacao();
  montarMapaTaxaFila();
  montarSeletorHistorico();
  montarSeletorTempoMediano();
  montarSeletoresTaxaFila();
  montarFerramentasGrafico();
  montarExportarPdf();
  document.getElementById("sel-tempo-mediano").addEventListener("change", () => renderTabelaTempoMediano());
  document.getElementById("mapa-fila-metrica").addEventListener("change", () => atualizarCamadaFila());
  document.getElementById("mapa-pop-metrica").addEventListener("change", () => atualizarCamadaPopulacao());
  document.getElementById("pop-agrupamento").addEventListener("change", () => renderGraficoPopRegiao());
  document.getElementById("taxa-agrupamento").addEventListener("change", () => renderGraficoTaxaCrescimento());
  document.getElementById("hist-especialidade").addEventListener("change", () => renderGraficoHistoricoEspecialidade());
  document.getElementById("sel-taxa-fila-historico").addEventListener("change", () => renderGraficoTaxaFilaHistorico());
  // v5: os dois seletores de especialidade (mapa e ranking) ficam
  // sincronizados -- mudar um atualiza o outro e os dois visuais juntos,
  // pra nao dar a impressao de estar vendo especialidades diferentes lado
  // a lado sem perceber.
  document.getElementById("sel-taxa-fila-mapa").addEventListener("change", (e) => {
    document.getElementById("sel-taxa-fila-abrangencia").value = e.target.value;
    atualizarCamadaTaxaFila();
    renderGraficoTaxaFilaAbrangencia();
  });
  document.getElementById("sel-taxa-fila-abrangencia").addEventListener("change", (e) => {
    document.getElementById("sel-taxa-fila-mapa").value = e.target.value;
    atualizarCamadaTaxaFila();
    renderGraficoTaxaFilaAbrangencia();
  });
  document.getElementById("f-abrangencia").addEventListener("change", (e) => {
    estado.abrangencia = e.target.value;
    atualizarTudo();
  });
  document.getElementById("btn-limpar-filtros").addEventListener("click", limparFiltros);

  renderGraficoTaxaFilaHistorico();
  atualizarTudo();
  document.getElementById("carregando").classList.add("oculto");
}

function preencherMeta() {
  const m = estado.dados.meta;
  document.getElementById("meta-data-fila").textContent = m.data_extracao_fila || "—";
  document.getElementById("meta-data-geracao").textContent = m.gerado_em || "—";
  document.getElementById("meta-n-municipios").textContent = m.municipios ?? "—";
  document.getElementById("sobre-data-fila").textContent = m.data_extracao_fila || "—";
  document.getElementById("sobre-data-geracao").textContent = m.gerado_em || "—";
}

// -------------------------------------------------------------------------
// filtros (macrorregião → região → município), com cascata nos dois sentidos
// -------------------------------------------------------------------------
function montarFiltros() {
  const feats = estado.dados.municipiosGeo.features.map((f) => f.properties);

  const macros = [...new Set(feats.map((p) => p[CAMPO_MACRO]).filter(Boolean))].sort();
  const selMacro = document.getElementById("f-macrorregiao");
  macros.forEach((m) => selMacro.append(new Option(m, m)));

  const datalist = document.getElementById("lista-municipios");
  feats
    .map((p) => p[CAMPO_MUN])
    .sort((a, b) => a.localeCompare(b, "pt-BR"))
    .forEach((n) => datalist.append(new Option(n, n)));

  preencherRegioes();

  selMacro.addEventListener("change", () => {
    estado.filtros.macrorregiao = selMacro.value;
    // se a região atual não pertence à nova macro, limpa
    const regiaoValida = feats.some(
      (p) => p[CAMPO_REGIAO] === estado.filtros.regiao && (!selMacro.value || p[CAMPO_MACRO] === selMacro.value)
    );
    if (!regiaoValida) estado.filtros.regiao = "";
    preencherRegioes();
    document.getElementById("f-regiao").value = estado.filtros.regiao;
    estado.filtros.municipio = validarMunicipioContraFiltro();
    document.getElementById("f-municipio").value = estado.filtros.municipio;
    atualizarTudo();
  });

  document.getElementById("f-regiao").addEventListener("change", (e) => {
    estado.filtros.regiao = e.target.value;
    estado.filtros.municipio = validarMunicipioContraFiltro();
    document.getElementById("f-municipio").value = estado.filtros.municipio;
    atualizarTudo();
  });

  document.getElementById("f-municipio").addEventListener("change", (e) => {
    const nome = e.target.value.trim();
    const feat = feats.find((p) => p[CAMPO_MUN].toLowerCase() === nome.toLowerCase());
    if (!feat) {
      if (nome === "") { estado.filtros.municipio = ""; atualizarTudo(); }
      return;
    }
    estado.filtros.municipio = feat[CAMPO_MUN];
    estado.filtros.regiao = feat[CAMPO_REGIAO];
    estado.filtros.macrorregiao = feat[CAMPO_MACRO];
    document.getElementById("f-macrorregiao").value = estado.filtros.macrorregiao;
    preencherRegioes();
    document.getElementById("f-regiao").value = estado.filtros.regiao;
    atualizarTudo();
  });
}

function preencherRegioes() {
  const feats = estado.dados.municipiosGeo.features.map((f) => f.properties);
  const macro = estado.filtros.macrorregiao;
  const regioes = [...new Set(
    feats.filter((p) => !macro || p[CAMPO_MACRO] === macro).map((p) => p[CAMPO_REGIAO]).filter(Boolean)
  )].sort();
  const sel = document.getElementById("f-regiao");
  sel.innerHTML = '<option value="">Todas</option>';
  regioes.forEach((r) => sel.append(new Option(r.trim(), r)));
}

function validarMunicipioContraFiltro() {
  if (!estado.filtros.municipio) return "";
  const feats = estado.dados.municipiosGeo.features.map((f) => f.properties);
  const feat = feats.find((p) => p[CAMPO_MUN] === estado.filtros.municipio);
  if (!feat) return "";
  const okMacro = !estado.filtros.macrorregiao || feat[CAMPO_MACRO] === estado.filtros.macrorregiao;
  const okRegiao = !estado.filtros.regiao || feat[CAMPO_REGIAO] === estado.filtros.regiao;
  return okMacro && okRegiao ? estado.filtros.municipio : "";
}

function limparFiltros() {
  estado.filtros = { macrorregiao: "", regiao: "", municipio: "" };
  document.getElementById("f-macrorregiao").value = "";
  preencherRegioes();
  document.getElementById("f-regiao").value = "";
  document.getElementById("f-municipio").value = "";
  atualizarTudo();
}

function municipiosNoFiltro() {
  const feats = estado.dados.municipiosGeo.features;
  return feats.filter((f) => {
    const p = f.properties;
    if (estado.filtros.municipio) return p[CAMPO_MUN] === estado.filtros.municipio;
    if (estado.filtros.regiao) return p[CAMPO_REGIAO] === estado.filtros.regiao;
    if (estado.filtros.macrorregiao) return p[CAMPO_MACRO] === estado.filtros.macrorregiao;
    return true;
  });
}

// -------------------------------------------------------------------------
// v3 — agregação por abrangência (Município / Região / Macrorregião / Estado)
// -------------------------------------------------------------------------
// "Filtro" (acima) decide O QUE entra na conta. "Abrangência" decide COMO
// agrupar o que entrou: por município (como sempre foi), ou somado por
// região/macrorregião/estado — para comparar regiões entre si, não os
// municípios dentro delas. Nunca calcula taxa como média de taxas
// municipais: sempre soma primeiro (numerador e denominador), divide depois.
const ROTULOS_ABRANGENCIA = {
  municipio: "Município",
  regiao: "Região de Saúde",
  macrorregiao: "Macrorregião de Saúde",
  estado: "Estado (RS)",
};
function chaveAbrangencia(props, abrangencia) {
  if (abrangencia === "estado") return "Rio Grande do Sul";
  if (abrangencia === "macrorregiao") return (props[CAMPO_MACRO] || "").trim();
  if (abrangencia === "regiao") return (props[CAMPO_REGIAO] || "").trim();
  return props[CAMPO_MUN];
}
function agregarPorAbrangencia(feats, abrangencia) {
  const grupos = {};
  feats.forEach((f) => {
    const p = f.properties;
    const chave = chaveAbrangencia(p, abrangencia);
    if (!chave) return;
    if (!grupos[chave]) {
      grupos[chave] = {
        nome: chave,
        nMunicipios: 0,
        filaGeral: 0, fila60: 0, filaEstadual: 0, filaMunicipal: 0, filaRegional: 0,
        pop2023: 0, pop2024: 0, pop2025: 0, areaKm2: 0,
      };
    }
    const g = grupos[chave];
    g.nMunicipios += 1;
    g.filaGeral += numOuNulo(p["Total Geral da Lista de Espera"]) || 0;
    g.fila60 += numOuNulo(p["Total Geral da Lista de Espera 60+"]) || 0;
    g.filaEstadual += numOuNulo(p["Total Centrais de Reg Estadual"]) || 0;
    g.filaMunicipal += numOuNulo(p["Total Centrais de Reg Municipal"]) || 0;
    g.filaRegional += numOuNulo(p["Total Centrais de Reg Regional"]) || 0;
    g.pop2023 += numOuNulo(p.pop_2023) || 0;
    g.pop2024 += numOuNulo(p.pop_2024) || 0;
    g.pop2025 += numOuNulo(p.pop_2025) || 0;
    g.areaKm2 += numOuNulo(p.AREA_KM2) || 0;
  });
  return Object.values(grupos).map((g) => ({
    ...g,
    filaGeralPor1000: g.pop2025 ? Math.round((g.filaGeral / g.pop2025) * 1000 * 100) / 100 : null,
    fila60Por1000: g.pop2025 ? Math.round((g.fila60 / g.pop2025) * 1000 * 100) / 100 : null,
    crescimentoPct: g.pop2023 ? Math.round(((g.pop2025 - g.pop2023) / g.pop2023) * 100 * 100) / 100 : null,
    densidade: g.areaKm2 ? Math.round((g.pop2025 / g.areaKm2) * 100) / 100 : null,
  }));
}
// mapeia uma chave de metrica (usada nos seletores do mapa / colunas das
// tabelas) para o campo correspondente de um grupo agregado.
function valorGrupoParaMetrica(grupo, metrica) {
  const mapa = {
    "Total Geral da Lista de Espera": grupo.filaGeral,
    "Total Geral da Lista de Espera 60+": grupo.fila60,
    fila_geral_por_1000_hab: grupo.filaGeralPor1000,
    fila_60_por_1000_hab: grupo.fila60Por1000,
    pop_2025: grupo.pop2025,
    pop_2023: grupo.pop2023,
    crescimento_23_25_pct: grupo.crescimentoPct,
    densidade_2025_hab_km2: grupo.densidade,
  };
  return metrica in mapa ? mapa[metrica] : null;
}

// -------------------------------------------------------------------------
// abas
// -------------------------------------------------------------------------
function montarAbas() {
  document.querySelectorAll("nav.abas button").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("nav.abas button").forEach((b) => b.classList.remove("ativa"));
      document.querySelectorAll("main .secao").forEach((s) => s.classList.remove("ativa"));
      btn.classList.add("ativa");
      document.getElementById(btn.dataset.secao).classList.add("ativa");
      const ehSobre = btn.dataset.secao === "secao-sobre";
      document.getElementById("barra-filtros").style.display = ehSobre ? "none" : "flex";
      document.getElementById("filtro-atual-banner").style.display = ehSobre ? "none" : "block";
      setTimeout(() => {
        if (estado.mapas.fila) estado.mapas.fila.invalidateSize();
        if (estado.mapas.pop) estado.mapas.pop.invalidateSize();
      }, 50);
    });
  });
}

// -------------------------------------------------------------------------
// atualização geral (chamada sempre que um filtro muda)
// -------------------------------------------------------------------------
function atualizarTudo() {
  renderChipsFiltro();
  renderKpisFila();
  atualizarCamadaFila();
  renderTabelaRankingMunicipios();
  renderGraficoRankEspecialidade();
  renderGraficoRankSubespecialidade();

  renderKpisPopulacao();
  atualizarCamadaPopulacao();
  renderTabelaRankingCrescimento();
  renderGraficoPopRegiao();
  renderGraficoPopEvolucao();
  renderGraficoTaxaCrescimento();
  atualizarCamadaTaxaFila();
  renderGraficoTaxaFilaAbrangencia();
}

function rotuloFiltroAtual() {
  return estado.filtros.municipio
    ? `Município: ${estado.filtros.municipio}`
    : estado.filtros.regiao
    ? `Região: ${estado.filtros.regiao.trim()}`
    : estado.filtros.macrorregiao
    ? `Macrorregião: ${estado.filtros.macrorregiao}`
    : "Estado inteiro (RS)";
}

function renderChipsFiltro() {
  // atualiza os sub-títulos que dizem "estado inteiro" vs município
  const rotulo = rotuloFiltroAtual();
  document.getElementById("rank-esp-sub").textContent = `${rotulo} · Especialidade Mãe · todas as categorias, role para ver mais`;
  document.getElementById("rank-sub-sub").textContent = `${rotulo} · Sub Especialidade · todas as categorias, role para ver mais`;
  document.getElementById("ranking-mun-sub").textContent = rotulo;
  document.getElementById("kpi-fila-total-nota").textContent = rotulo;
  document.getElementById("filtro-atual-banner").textContent = `Filtro atual: ${rotulo}`;
}

// -------------------------------------------------------------------------
// FILA DE ESPERA — KPIs
// -------------------------------------------------------------------------
function renderKpisFila() {
  const feats = municipiosNoFiltro();
  const total = feats.reduce((s, f) => s + (numOuNulo(f.properties["Total Geral da Lista de Espera"]) || 0), 0);
  const total60 = feats.reduce((s, f) => s + (numOuNulo(f.properties["Total Geral da Lista de Espera 60+"]) || 0), 0);
  const estadual = feats.reduce((s, f) => s + (numOuNulo(f.properties["Total Centrais de Reg Estadual"]) || 0), 0);
  const municipal = feats.reduce((s, f) => s + (numOuNulo(f.properties["Total Centrais de Reg Municipal"]) || 0), 0);
  const regional = feats.reduce((s, f) => s + (numOuNulo(f.properties["Total Centrais de Reg Regional"]) || 0), 0);

  document.getElementById("kpi-fila-total").textContent = fmtN(total);
  document.getElementById("kpi-fila-60").textContent = fmtN(total60);
  document.getElementById("kpi-fila-60-nota").textContent = total ? `${fmtPct((total60 / total) * 100).replace("+", "")} do total` : "—";
  document.getElementById("kpi-fila-nmun").textContent = feats.length;

  const central = [["Estadual", estadual], ["Municipal", municipal], ["Regional", regional]].sort((a, b) => b[1] - a[1])[0];
  document.getElementById("kpi-fila-central").textContent = `${central[0]} (${fmtN(central[1])})`;
}

// -------------------------------------------------------------------------
// MAPA — fila de espera
// -------------------------------------------------------------------------
function adicionarCamadaBase(mapa) {
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> colaboradores',
    maxZoom: 18,
  }).addTo(mapa);
}
function montarMapaFila() {
  const mapa = L.map("mapa", { scrollWheelZoom: false }).setView([-29.3, -53.2], 6.4);
  estado.mapas.fila = mapa;
  adicionarCamadaBase(mapa);
  const camada = L.geoJSON(estado.dados.municipiosGeo, {
    style: () => estiloPadrao(),
    onEachFeature: (feature, layer) => {
      layer.on("click", () => {
        // v3: clique respeita a abrangência atual — se estou comparando
        // macrorregiões, clicar numa entra nela e passa a comparar as
        // regiões de saúde daquela macrorregião (drill-down); se estou
        // comparando regiões, clicar numa entra nela e passa a comparar
        // os municípios daquela região; se já estou em município (ou
        // estado), clicar seleciona o município normalmente.
        const p = feature.properties;
        if (estado.abrangencia === "macrorregiao") {
          estado.filtros.municipio = "";
          estado.filtros.regiao = "";
          estado.filtros.macrorregiao = p[CAMPO_MACRO];
          estado.abrangencia = "regiao";
        } else if (estado.abrangencia === "regiao") {
          estado.filtros.municipio = "";
          estado.filtros.macrorregiao = p[CAMPO_MACRO];
          estado.filtros.regiao = p[CAMPO_REGIAO];
          estado.abrangencia = "municipio";
        } else {
          estado.filtros.municipio = p[CAMPO_MUN];
          estado.filtros.regiao = p[CAMPO_REGIAO];
          estado.filtros.macrorregiao = p[CAMPO_MACRO];
          estado.abrangencia = "municipio";
        }
        document.getElementById("f-abrangencia").value = estado.abrangencia;
        document.getElementById("f-municipio").value = estado.filtros.municipio;
        document.getElementById("f-macrorregiao").value = estado.filtros.macrorregiao;
        preencherRegioes();
        document.getElementById("f-regiao").value = estado.filtros.regiao;
        atualizarTudo();
      });
      layer.on("mouseover", () => layer.setStyle({ weight: 2, color: "#0b2e4f" }));
      layer.on("mouseout", () => camada.resetStyle(layer));
    },
  }).addTo(mapa);
  estado.camadas.fila = camada;
  atualizarCamadaFila();
}
function estiloPadrao() {
  return { fillColor: "#d9dfe6", weight: 0.6, color: "#ffffff", fillOpacity: 0.75 };
}
function atualizarCamadaFila() {
  if (!estado.camadas.fila) return;
  const metrica = document.getElementById("mapa-fila-metrica").value;
  const abrangencia = estado.abrangencia;
  const escopo = new Set(municipiosNoFiltro().map((f) => f.properties[CAMPO_MUN]));
  const emFiltro = escopo.size < estado.dados.municipiosGeo.features.length;

  // v3: se a abrangência não é município, cada município do mapa mostra o
  // valor AGREGADO do seu grupo (região/macrorregião/estado) — calculado
  // sobre TODOS os municípios (não só o filtro atual), para a escala de
  // cores comparar os grupos de forma justa. O filtro continua controlando
  // só a opacidade (destaque) de quem está "dentro" ou "fora" da seleção.
  let valorPorMunicipio, tituloPorGrupo;
  if (abrangencia === "municipio") {
    valorPorMunicipio = (p) => numOuNulo(p[metrica]);
    tituloPorGrupo = (p) => p[CAMPO_MUN];
  } else {
    const todosGrupos = agregarPorAbrangencia(estado.dados.municipiosGeo.features, abrangencia);
    const porNome = {};
    todosGrupos.forEach((g) => { porNome[g.nome] = g; });
    valorPorMunicipio = (p) => {
      const g = porNome[chaveAbrangencia(p, abrangencia)];
      return g ? valorGrupoParaMetrica(g, metrica) : null;
    };
    tituloPorGrupo = (p) => chaveAbrangencia(p, abrangencia);
  }
  const todosValores =
    abrangencia === "municipio"
      ? estado.dados.municipiosGeo.features.map((f) => valorPorMunicipio(f.properties))
      : agregarPorAbrangencia(estado.dados.municipiosGeo.features, abrangencia).map((g) => valorGrupoParaMetrica(g, metrica));
  const cortes = quantis(todosValores, RAMP_FILA.length);

  estado.camadas.fila.eachLayer((layer) => {
    const p = layer.feature.properties;
    const noFiltro = !emFiltro || escopo.has(p[CAMPO_MUN]);
    const valor = valorPorMunicipio(p);
    const cor = noFiltro ? corSequencial(valor, cortes, RAMP_FILA) : "#eef1f4";
    layer.setStyle({ fillColor: cor, fillOpacity: noFiltro ? 0.78 : 0.25, weight: 0.6, color: "#fff" });
    const rotuloMetrica = document.getElementById("mapa-fila-metrica").selectedOptions[0].text;
    layer.bindTooltip(
      `<div class="tooltip-municipio"><b>${tituloPorGrupo(p)}</b><br>${rotuloMetrica}: ${fmtN(valor)}<br>${abrangencia === "municipio" && p[CAMPO_REGIAO] ? p[CAMPO_REGIAO].trim() : ""}</div>`,
      { sticky: true }
    );
  });
  renderLegenda("legenda-mapa-fila", cortes, RAMP_FILA);
}
function renderLegenda(idEl, cortes, paleta) {
  const el = document.getElementById(idEl);
  if (!cortes.length) { el.innerHTML = ""; return; }
  const faixas = [Math.min(...cortes), ...cortes];
  el.innerHTML =
    `<span>${fmtN(faixas[0])}</span>` +
    `<span class="legenda-escala">${paleta.map((c) => `<span style="background:${c}"></span>`).join("")}</span>` +
    `<span>${fmtN(cortes[cortes.length - 1])}+</span>`;
}

// -------------------------------------------------------------------------
// MAPA — população
// -------------------------------------------------------------------------
function montarMapaPopulacao() {
  const mapa = L.map("mapa-pop", { scrollWheelZoom: false }).setView([-29.3, -53.2], 6.4);
  estado.mapas.pop = mapa;
  adicionarCamadaBase(mapa);
  const camada = L.geoJSON(estado.dados.municipiosGeo, {
    style: () => estiloPadrao(),
    onEachFeature: (feature, layer) => {
      layer.on("mouseover", () => layer.setStyle({ weight: 2, color: "#0b2e4f" }));
      layer.on("mouseout", () => camada.resetStyle(layer));
    },
  }).addTo(mapa);
  estado.camadas.pop = camada;
  atualizarCamadaPopulacao();
}
function atualizarCamadaPopulacao() {
  if (!estado.camadas.pop) return;
  const metrica = document.getElementById("mapa-pop-metrica").value;
  const abrangencia = estado.abrangencia;
  const divergente = metrica === "crescimento_23_25_pct";
  const escopo = new Set(municipiosNoFiltro().map((f) => f.properties[CAMPO_MUN]));
  const emFiltro = escopo.size < estado.dados.municipiosGeo.features.length;
  const rotuloMetrica = document.getElementById("mapa-pop-metrica").selectedOptions[0].text;

  // v3: mesmo princípio do mapa de fila — abrangência diferente de
  // município mostra o valor agregado do grupo em cada polígono.
  let valorPorMunicipio, tituloPorGrupo, todosValores;
  if (abrangencia === "municipio") {
    valorPorMunicipio = (p) => numOuNulo(p[metrica]);
    tituloPorGrupo = (p) => p[CAMPO_MUN];
    todosValores = estado.dados.municipiosGeo.features.map((f) => valorPorMunicipio(f.properties));
  } else {
    const todosGrupos = agregarPorAbrangencia(estado.dados.municipiosGeo.features, abrangencia);
    const porNome = {};
    todosGrupos.forEach((g) => { porNome[g.nome] = g; });
    valorPorMunicipio = (p) => {
      const g = porNome[chaveAbrangencia(p, abrangencia)];
      return g ? valorGrupoParaMetrica(g, metrica) : null;
    };
    tituloPorGrupo = (p) => chaveAbrangencia(p, abrangencia);
    todosValores = todosGrupos.map((g) => valorGrupoParaMetrica(g, metrica));
  }
  const maxAbs = Math.max(...todosValores.map((v) => Math.abs(v || 0)));
  const cortes = divergente ? [] : quantis(todosValores, RAMP_POP.length);

  estado.camadas.pop.eachLayer((layer) => {
    const p = layer.feature.properties;
    const v = valorPorMunicipio(p);
    const noFiltro = !emFiltro || escopo.has(p[CAMPO_MUN]);
    const cor = !noFiltro ? "#eef1f4" : divergente ? corDivergente(v, maxAbs, RAMP_DIVERGENTE) : corSequencial(v, cortes, RAMP_POP);
    layer.setStyle({ fillColor: cor, fillOpacity: noFiltro ? 0.78 : 0.25, weight: 0.6, color: "#fff" });
    layer.bindTooltip(
      `<div class="tooltip-municipio"><b>${tituloPorGrupo(p)}</b><br>${rotuloMetrica}: ${metrica === "crescimento_23_25_pct" ? fmtPct(v) : fmtN(v)}<br>${abrangencia === "municipio" && p[CAMPO_REGIAO] ? p[CAMPO_REGIAO].trim() : ""}</div>`,
      { sticky: true }
    );
  });
  if (divergente) {
    document.getElementById("legenda-mapa-pop").innerHTML =
      `<span>${fmtPct(-maxAbs)}</span><span class="legenda-escala">${RAMP_DIVERGENTE.map((c) => `<span style="background:${c}"></span>`).join("")}</span><span>${fmtPct(maxAbs)}</span>`;
  } else {
    renderLegenda("legenda-mapa-pop", cortes, RAMP_POP);
  }
}

// -------------------------------------------------------------------------
// tabelas genéricas (ordenáveis)
// -------------------------------------------------------------------------
function renderTabelaGenerica(idTabela, linhas, colunas) {
  const tabela = document.getElementById(idTabela);
  const tbody = tabela.querySelector("tbody");
  const ordAtual = estado.ordenacao[idTabela] || { col: colunas[colunas.length - 1].chave, dir: -1 };
  estado.ordenacao[idTabela] = ordAtual;

  const linhasOrdenadas = [...linhas].sort((a, b) => {
    const va = a[ordAtual.col], vb = b[ordAtual.col];
    if (typeof va === "string") return va.localeCompare(vb, "pt-BR") * ordAtual.dir;
    return ((va ?? -Infinity) - (vb ?? -Infinity)) * ordAtual.dir;
  });

  if (!linhasOrdenadas.length) {
    tbody.innerHTML = `<tr><td colspan="${colunas.length}" class="aviso-vazio">Sem dados para este filtro</td></tr>`;
  } else {
    tbody.innerHTML = linhasOrdenadas
      .slice(0, 30)
      .map((r) => `<tr>${colunas.map((c) => `<td>${c.fmt ? c.fmt(r[c.chave]) : r[c.chave]}</td>`).join("")}</tr>`)
      .join("");
  }

  tabela.querySelectorAll("th[data-col]").forEach((th) => {
    th.onclick = () => {
      const col = th.dataset.col;
      const chaveReal = colunas.find((c) => c.rotuloCol === col)?.chave || col;
      if (ordAtual.col === chaveReal) ordAtual.dir *= -1;
      else { ordAtual.col = chaveReal; ordAtual.dir = -1; }
      renderTabelaGenerica(idTabela, linhas, colunas);
    };
  });
}

function renderTabelaRankingMunicipios() {
  const grupos = agregarPorAbrangencia(municipiosNoFiltro(), estado.abrangencia);
  const linhas = grupos.map((g) => ({
    nome: g.nome,
    total: g.filaGeral,
    p60: g.fila60,
    taxa: g.filaGeralPor1000,
  }));
  const titulo = document.getElementById("ranking-mun-titulo");
  if (titulo) titulo.textContent = `Maiores filas por ${ROTULOS_ABRANGENCIA[estado.abrangencia]}`;
  renderTabelaGenerica("tabela-ranking-municipios", linhas, [
    { chave: "nome", rotuloCol: "nome" },
    { chave: "total", rotuloCol: "total", fmt: fmtN },
    { chave: "p60", rotuloCol: "p60", fmt: fmtN },
    { chave: "taxa", rotuloCol: "taxa", fmt: (v) => (v == null ? "—" : fmtN(v, 2)) },
  ]);
}

function renderTabelaRankingCrescimento() {
  const grupos = agregarPorAbrangencia(municipiosNoFiltro(), estado.abrangencia);
  const linhas = grupos.map((g) => ({
    nome: g.nome,
    pop: g.pop2025,
    cresc: g.crescimentoPct,
  }));
  const titulo = document.getElementById("ranking-cresc-titulo");
  if (titulo) {
    titulo.textContent =
      estado.abrangencia === "municipio"
        ? "Municípios — maior variação populacional"
        : `${ROTULOS_ABRANGENCIA[estado.abrangencia]} — maior variação populacional`;
  }
  renderTabelaGenerica("tabela-ranking-crescimento", linhas, [
    { chave: "nome", rotuloCol: "nome" },
    { chave: "pop", rotuloCol: "pop", fmt: fmtN },
    { chave: "cresc", rotuloCol: "cresc", fmt: fmtPct },
  ]);
}

function montarSeletorTempoMediano() {
  // v3: usuário escolhe entre as sub especialidades que realmente existem
  // nos dados — sem digitar texto livre (evita nome errado/typo).
  const sel = document.getElementById("sel-tempo-mediano");
  const nomes = [...new Set(estado.dados.tempoMediano.map((r) => r.sub_especialidade))]
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b, "pt-BR"));
  nomes.forEach((nome) => sel.append(new Option(nome, nome)));
}
function renderTabelaTempoMediano() {
  const selecionada = document.getElementById("sel-tempo-mediano").value;
  const linhas = estado.dados.tempoMediano
    .filter((r) => !selecionada || r.sub_especialidade === selecionada)
    .map((r) => ({
      nome: r.sub_especialidade,
      geral: numOuNulo(r["Tempo Mediano na Lista de Espera Geral (dias)"]),
      p60: numOuNulo(r["Tempo Mediano na Lista de Espera 60+ (dias)"]),
    }));
  const tabela = document.getElementById("tabela-tempo-mediano");
  const ord = estado.ordenacao["tabela-tempo-mediano"] || { col: "geral", dir: -1 };
  estado.ordenacao["tabela-tempo-mediano"] = ord;
  const ordenado = [...linhas].sort((a, b) => {
    const va = a[ord.col], vb = b[ord.col];
    if (typeof va === "string") return va.localeCompare(vb, "pt-BR") * ord.dir;
    return ((va ?? -Infinity) - (vb ?? -Infinity)) * ord.dir;
  });
  const tbody = tabela.querySelector("tbody");
  tbody.innerHTML = ordenado.length
    ? ordenado.map((r) => `<tr><td>${r.nome}</td><td>${fmtN(r.geral)}</td><td>${fmtN(r.p60)}</td></tr>`).join("")
    : `<tr><td colspan="3" class="aviso-vazio">Nenhuma sub especialidade encontrada</td></tr>`;
  tabela.querySelectorAll("th[data-col]").forEach((th) => {
    th.onclick = () => {
      const mapaCol = { nome: "nome", geral: "geral", p60: "p60" };
      const col = mapaCol[th.dataset.col];
      if (ord.col === col) ord.dir *= -1; else { ord.col = col; ord.dir = -1; }
      renderTabelaTempoMediano();
    };
  });
}

// -------------------------------------------------------------------------
// gráficos — rankings por especialidade / sub especialidade
// -------------------------------------------------------------------------
function agregarRanking(dicionario, campoCategoria) {
  // v2: não corta mais em top N — devolve TODAS as categorias com total > 0,
  // ordenadas do maior para o menor. O painel usa scroll pra mostrar tudo.
  const escopo = municipiosNoFiltro().map((f) => f.properties[CAMPO_MUN]);
  const soma = {};
  escopo.forEach((mun) => {
    (dicionario[mun] || []).forEach((item) => {
      const cat = item[campoCategoria];
      soma[cat] = (soma[cat] || 0) + (numOuNulo(item.Total_Fila) || 0);
    });
  });
  return Object.entries(soma)
    .filter(([, total]) => total > 0)
    .sort((a, b) => b[1] - a[1]);
}
function graficoBarraHorizontal(idCanvas, pares, cor) {
  const canvas = document.getElementById(idCanvas);
  // altura dinâmica: uma barra legível por categoria, com um mínimo pra não
  // ficar minúsculo quando há poucas categorias no filtro atual.
  const altura = Math.max(ALTURA_MIN_GRAFICO, pares.length * ALTURA_POR_BARRA);
  canvas.parentElement.style.height = `${altura}px`;
  if (estado.graficos[idCanvas]) estado.graficos[idCanvas].destroy();
  estado.graficos[idCanvas] = new Chart(canvas, {
    type: "bar",
    data: {
      labels: pares.map((p) => p[0]),
      datasets: [{ label: "Total na fila", data: pares.map((p) => p[1]), backgroundColor: cor, borderRadius: 4 }],
    },
    options: {
      indexAxis: "y",
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => ` ${fmtN(c.raw)}` } } },
      scales: {
        x: { ticks: { callback: (v) => fmtN(v) } },
        y: { ticks: { autoSkip: false, font: { size: 11 } } },
      },
    },
  });
}
function renderGraficoRankEspecialidade() {
  const pares = agregarRanking(estado.dados.rankEsp, "EspecialidadeMae");
  graficoBarraHorizontal("grafico-rank-especialidade", pares, "#134e79");
}
function renderGraficoRankSubespecialidade() {
  const pares = agregarRanking(estado.dados.rankSub, "SubEspecialidade");
  graficoBarraHorizontal("grafico-rank-subespecialidade", pares, "#e07b28");
}

// -------------------------------------------------------------------------
// gráficos — séries históricas (estaduais, não filtram por município)
// -------------------------------------------------------------------------
function montarSeletorHistorico() {
  const categorias = [...new Set(estado.dados.histEsp.map((r) => r.EspecialidadeMae))].sort();
  const sel = document.getElementById("hist-especialidade");
  categorias.forEach((c) => sel.append(new Option(c, c)));
  if (categorias.includes("OFTALMOLOGIA")) sel.value = "OFTALMOLOGIA";
  renderGraficoHistoricoEspecialidade();
  renderGraficoHistoricoCentral();
}
function renderGraficoHistoricoEspecialidade() {
  const categoria = document.getElementById("hist-especialidade").value;
  const linhas = estado.dados.histEsp
    .filter((r) => r.EspecialidadeMae === categoria)
    .sort((a, b) => ordenarMesAno(a["Mes Ano Abrev"], b["Mes Ano Abrev"]));
  const labels = linhas.map((r) => r["Mes Ano Abrev"]);
  const valores = linhas.map((r) => numOuNulo(r["Fila Top 6 Especialidades_FiltroPeriodo"]));
  const tendencia = mediaMovel(valores, 3);

  const ctx = document.getElementById("grafico-historico-especialidade");
  if (estado.graficos.histEsp) estado.graficos.histEsp.destroy();
  estado.graficos.histEsp = new Chart(ctx, {
    type: "line",
    data: {
      labels,
      datasets: [
        { label: categoria, data: valores, borderColor: "#134e79", backgroundColor: "#134e7922", fill: true, tension: 0.25, pointRadius: 2 },
        { label: "Tendência (média móvel 3m)", data: tendencia, borderColor: "#e07b28", borderDash: [6, 4], pointRadius: 0, tension: 0.25 },
      ],
    },
    options: {
      responsive: true,
      interaction: { mode: "index", intersect: false },
      plugins: { tooltip: { callbacks: { label: (c) => ` ${c.dataset.label}: ${fmtN(c.raw)}` } } },
      scales: { x: { ticks: { maxRotation: 60, minRotation: 60 } }, y: { ticks: { callback: (v) => fmtN(v) } } },
    },
  });
}
function renderGraficoHistoricoCentral() {
  const linhas = [...estado.dados.histCentral].sort((a, b) => ordenarMesAno(a["Mes Ano Abrev"], b["Mes Ano Abrev"]));
  const labels = linhas.map((r) => r["Mes Ano Abrev"]);
  const ctx = document.getElementById("grafico-historico-central");
  if (estado.graficos.histCentral) estado.graficos.histCentral.destroy();
  estado.graficos.histCentral = new Chart(ctx, {
    type: "line",
    data: {
      labels,
      datasets: [
        { label: "Total", data: linhas.map((r) => numOuNulo(r["Total Fila de Espera"])), borderColor: "#1c2530", borderWidth: 3, tension: 0.25, pointRadius: 2 },
        { label: "Estadual", data: linhas.map((r) => numOuNulo(r["Total Estadual"])), borderColor: PALETA[0], tension: 0.25, pointRadius: 2 },
        { label: "Municipal", data: linhas.map((r) => numOuNulo(r["Total Municipal"])), borderColor: PALETA[1], tension: 0.25, pointRadius: 2 },
        { label: "Regional", data: linhas.map((r) => numOuNulo(r["Total Regional"])), borderColor: PALETA[2], tension: 0.25, pointRadius: 2 },
      ],
    },
    options: {
      responsive: true,
      interaction: { mode: "index", intersect: false },
      plugins: { tooltip: { callbacks: { label: (c) => ` ${c.dataset.label}: ${fmtN(c.raw)}` } } },
      scales: { x: { ticks: { maxRotation: 60, minRotation: 60 } }, y: { ticks: { callback: (v) => fmtN(v) } } },
    },
  });
}

// -------------------------------------------------------------------------
// POPULAÇÃO — KPIs e gráficos
// -------------------------------------------------------------------------
function renderKpisPopulacao() {
  const feats = municipiosNoFiltro();
  const p23 = feats.reduce((s, f) => s + (numOuNulo(f.properties.pop_2023) || 0), 0);
  const p25 = feats.reduce((s, f) => s + (numOuNulo(f.properties.pop_2025) || 0), 0);
  const area = feats.reduce((s, f) => s + (numOuNulo(f.properties.AREA_KM2) || 0), 0);
  document.getElementById("kpi-pop-2025").textContent = fmtN(p25);
  document.getElementById("kpi-pop-2025-nota").textContent = rotuloFiltroAtual();
  document.getElementById("kpi-pop-cresc").textContent = p23 ? fmtPct(((p25 - p23) / p23) * 100) : "—";
  document.getElementById("kpi-pop-densidade").textContent = area ? fmtN(p25 / area, 1) : "—";
  document.getElementById("kpi-pop-area").textContent = fmtN(area);
}

function renderGraficoPopRegiao() {
  const agrup = document.getElementById("pop-agrupamento").value;
  const dados = agrup === "macrorregiao" ? estado.dados.popMacro : estado.dados.popRegiao;
  const campo = agrup === "macrorregiao" ? CAMPO_MACRO : CAMPO_REGIAO;
  const ordenado = [...dados].sort((a, b) => b.pop_2025 - a.pop_2025);
  const selecionado = agrup === "macrorregiao" ? estado.filtros.macrorregiao : estado.filtros.regiao;

  const ctx = document.getElementById("grafico-pop-regiao");
  if (estado.graficos.popRegiao) estado.graficos.popRegiao.destroy();
  estado.graficos.popRegiao = new Chart(ctx, {
    type: "bar",
    data: {
      labels: ordenado.map((r) => (r[campo] || "").trim()),
      datasets: [{
        label: "População 2025",
        data: ordenado.map((r) => r.pop_2025),
        backgroundColor: ordenado.map((r) => (selecionado && r[campo] === selecionado ? "#e07b28" : "#5fa8d3")),
        borderRadius: 4,
      }],
    },
    options: {
      indexAxis: "y",
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => ` ${fmtN(c.raw)} hab.` } } },
      scales: {
        x: { ticks: { callback: (v) => fmtN(v) } },
        y: { ticks: { autoSkip: false, font: { size: 11 } } },
      },
    },
  });
}

function renderGraficoPopEvolucao() {
  const dados = estado.dados.popMacro;
  const labels = ["2023", "2024", "2025"];
  const totalRS = [0, 0, 0];
  const datasets = dados.map((r, i) => {
    totalRS[0] += r.pop_2023; totalRS[1] += r.pop_2024; totalRS[2] += r.pop_2025;
    return {
      label: r[CAMPO_MACRO],
      data: [r.pop_2023, r.pop_2024, r.pop_2025],
      borderColor: PALETA[i % PALETA.length],
      backgroundColor: "transparent",
      tension: 0.2,
      pointRadius: 3,
    };
  });
  datasets.push({
    label: "Total RS (tendência)",
    data: totalRS,
    borderColor: "#1c2530",
    borderDash: [6, 4],
    pointRadius: 0,
    yAxisID: "yTotal",
  });

  const ctx = document.getElementById("grafico-pop-evolucao");
  if (estado.graficos.popEvolucao) estado.graficos.popEvolucao.destroy();
  estado.graficos.popEvolucao = new Chart(ctx, {
    type: "line",
    data: { labels, datasets },
    options: {
      responsive: true,
      interaction: { mode: "index", intersect: false },
      plugins: { tooltip: { callbacks: { label: (c) => ` ${c.dataset.label}: ${fmtN(c.raw)}` } } },
      scales: {
        y: { ticks: { callback: (v) => fmtN(v) } },
        yTotal: { position: "right", ticks: { callback: (v) => fmtN(v) }, grid: { drawOnChartArea: false } },
      },
    },
  });
}

// Taxa de crescimento populacional por 1.000 habitantes (‰), por período,
// agregável por região ou macrorregião de saúde. Calculada a partir da
// própria população de cada nível (já soma os municípios do grupo).
function calcularTaxasPermil(lista, campo) {
  return lista
    .map((r) => {
      const t2324 = r.pop_2023 ? ((r.pop_2024 - r.pop_2023) / r.pop_2023) * 1000 : null;
      const t2425 = r.pop_2024 ? ((r.pop_2025 - r.pop_2024) / r.pop_2024) * 1000 : null;
      return { nome: (r[campo] || "").trim(), t2324, t2425 };
    })
    .sort((a, b) => (b.t2425 ?? -Infinity) - (a.t2425 ?? -Infinity));
}
function renderGraficoTaxaCrescimento() {
  const agrup = document.getElementById("taxa-agrupamento").value;
  const dados = agrup === "macrorregiao" ? estado.dados.popMacro : estado.dados.popRegiao;
  const campo = agrup === "macrorregiao" ? CAMPO_MACRO : CAMPO_REGIAO;
  const linhas = calcularTaxasPermil(dados, campo);

  const canvas = document.getElementById("grafico-taxa-crescimento");
  const altura = Math.max(ALTURA_MIN_GRAFICO, linhas.length * ALTURA_POR_BARRA);
  canvas.parentElement.style.height = `${altura}px`;

  if (estado.graficos.taxaCrescimento) estado.graficos.taxaCrescimento.destroy();
  estado.graficos.taxaCrescimento = new Chart(canvas, {
    type: "bar",
    data: {
      labels: linhas.map((r) => r.nome),
      datasets: [
        { label: "2023→2024", data: linhas.map((r) => r.t2324), backgroundColor: "#5fa8d3", borderRadius: 4 },
        { label: "2024→2025", data: linhas.map((r) => r.t2425), backgroundColor: "#134e79", borderRadius: 4 },
      ],
    },
    options: {
      indexAxis: "y",
      responsive: true,
      maintainAspectRatio: false,
      plugins: { tooltip: { callbacks: { label: (c) => ` ${c.dataset.label}: ${fmtPermil(c.raw)}` } } },
      scales: {
        x: { ticks: { callback: (v) => fmtPermil(v, 0) } },
        y: { ticks: { autoSkip: false, font: { size: 11 } } },
      },
    },
  });
}

// -------------------------------------------------------------------------
// v5 — TAXA DA FILA (fila / população), pedido separado da taxa de
// crescimento populacional acima: aqui o numerador é sempre a fila de
// espera, nunca a população. Vive na aba População por pedido da Marta,
// mas mede outra coisa. Duas visões:
//   1) série histórica ESTADUAL 2023/2024/2025, por especialidade —
//      snapshot de dezembro de cada ano ÷ população daquele ano.
//   2) parâmetro ATUAL (fila 2026 ÷ pop 2025), por abrangência
//      (município/região/macrorregião/estado), também por especialidade —
//      reaproveita o filtro e o seletor de abrangência já existentes.
// -------------------------------------------------------------------------
function montarSeletoresTaxaFila() {
  const especialidades = [...new Set(estado.dados.histEsp.map((r) => r.EspecialidadeMae))]
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b, "pt-BR"));
  ["sel-taxa-fila-historico", "sel-taxa-fila-mapa", "sel-taxa-fila-abrangencia"].forEach((id) => {
    const sel = document.getElementById(id);
    sel.append(new Option("Todas as especialidades", ""));
    especialidades.forEach((nome) => sel.append(new Option(nome, nome)));
  });
}

// snapshot de dezembro de cada ano (2023/2024/2025) para o RS inteiro.
// "Todas as especialidades" usa o Total já validado de historico_central_
// regulacao.json (evita somar 74 categorias e arriscar dupla contagem);
// uma especialidade específica usa o próprio histórico por especialidade.
function calcularTaxaFilaHistoricoEstado(especialidade) {
  const anos = [2023, 2024, 2025];
  const popPorAno = { 2023: 0, 2024: 0, 2025: 0 };
  estado.dados.municipiosGeo.features.forEach((f) => {
    popPorAno[2023] += numOuNulo(f.properties.pop_2023) || 0;
    popPorAno[2024] += numOuNulo(f.properties.pop_2024) || 0;
    popPorAno[2025] += numOuNulo(f.properties.pop_2025) || 0;
  });
  const filaPorAno = anos.map((ano) => {
    const mesAno = `dez/${ano}`;
    if (!especialidade) {
      const registro = estado.dados.histCentral.find((r) => r["Mes Ano Abrev"] === mesAno);
      return registro ? numOuNulo(registro["Total Fila de Espera"]) : null;
    }
    const registro = estado.dados.histEsp.find(
      (r) => r.EspecialidadeMae === especialidade && r["Mes Ano Abrev"] === mesAno
    );
    return registro ? numOuNulo(registro["Fila Top 6 Especialidades_FiltroPeriodo"]) : null;
  });
  const taxas = anos.map((ano, i) => {
    const fila = filaPorAno[i];
    const pop = popPorAno[ano];
    return fila != null && pop ? Math.round((fila / pop) * 1000 * 100) / 100 : null;
  });
  return { anos, filaPorAno, popPorAno, taxas };
}

function renderGraficoTaxaFilaHistorico() {
  const especialidade = document.getElementById("sel-taxa-fila-historico").value;
  const { anos, taxas } = calcularTaxaFilaHistoricoEstado(especialidade);
  const ctx = document.getElementById("grafico-taxa-fila-historico");
  if (estado.graficos.taxaFilaHistorico) estado.graficos.taxaFilaHistorico.destroy();
  estado.graficos.taxaFilaHistorico = new Chart(ctx, {
    type: "line",
    data: {
      labels: anos.map(String),
      datasets: [{
        label: especialidade || "Todas as especialidades",
        data: taxas,
        borderColor: "#134e79",
        backgroundColor: "#134e7922",
        fill: true,
        tension: 0.15,
        pointRadius: 4,
        spanGaps: true,
      }],
    },
    options: {
      responsive: true,
      plugins: { tooltip: { callbacks: { label: (c) => ` ${fmtTaxaPermil(c.raw)}` } } },
      scales: { y: { ticks: { callback: (v) => fmtTaxaPermil(v, 1) } } },
    },
  });
}

// agrega fila-de-uma-especialidade (ou o total geral, se especialidade for
// "") por abrangência, e divide pela população 2025 do mesmo grupo -- soma
// primeiro, divide depois, nunca a média das taxas municipais.
function agregarTaxaFilaPorEspecialidade(feats, abrangencia, especialidade) {
  if (!especialidade) {
    return agregarPorAbrangencia(feats, abrangencia).map((g) => ({
      nome: g.nome,
      fila: g.filaGeral,
      pop2025: g.pop2025,
      taxa: g.filaGeralPor1000,
    }));
  }
  const grupos = {};
  feats.forEach((f) => {
    const p = f.properties;
    const chave = chaveAbrangencia(p, abrangencia);
    if (!chave) return;
    if (!grupos[chave]) grupos[chave] = { nome: chave, fila: 0, pop2025: 0 };
    const registros = estado.dados.rankEsp[p[CAMPO_MUN]] || [];
    const item = registros.find((r) => r.EspecialidadeMae === especialidade);
    grupos[chave].fila += item ? numOuNulo(item.Total_Fila) || 0 : 0;
    grupos[chave].pop2025 += numOuNulo(p.pop_2025) || 0;
  });
  return Object.values(grupos).map((g) => ({
    ...g,
    taxa: g.pop2025 ? Math.round((g.fila / g.pop2025) * 1000 * 100) / 100 : null,
  }));
}

function montarMapaTaxaFila() {
  const mapa = L.map("mapa-taxa-fila", { scrollWheelZoom: false }).setView([-29.3, -53.2], 6.4);
  estado.mapas.taxaFila = mapa;
  adicionarCamadaBase(mapa);
  const camada = L.geoJSON(estado.dados.municipiosGeo, {
    style: () => estiloPadrao(),
    onEachFeature: (feature, layer) => {
      layer.on("mouseover", () => layer.setStyle({ weight: 2, color: "#0b2e4f" }));
      layer.on("mouseout", () => camada.resetStyle(layer));
    },
  }).addTo(mapa);
  estado.camadas.taxaFila = camada;
  atualizarCamadaTaxaFila();
}
function atualizarCamadaTaxaFila() {
  if (!estado.camadas.taxaFila) return;
  const especialidade = document.getElementById("sel-taxa-fila-mapa").value;
  const abrangencia = estado.abrangencia;
  const escopo = new Set(municipiosNoFiltro().map((f) => f.properties[CAMPO_MUN]));
  const emFiltro = escopo.size < estado.dados.municipiosGeo.features.length;

  const todosGrupos = agregarTaxaFilaPorEspecialidade(estado.dados.municipiosGeo.features, abrangencia, especialidade);
  const porNome = {};
  todosGrupos.forEach((g) => { porNome[g.nome] = g; });
  const cortes = quantis(todosGrupos.map((g) => g.taxa), RAMP_FILA.length);
  const rotuloEspecialidade = especialidade || "todas as especialidades";

  estado.camadas.taxaFila.eachLayer((layer) => {
    const p = layer.feature.properties;
    const chave = chaveAbrangencia(p, abrangencia);
    const g = porNome[chave];
    const valor = g ? g.taxa : null;
    const noFiltro = !emFiltro || escopo.has(p[CAMPO_MUN]);
    const cor = noFiltro ? corSequencial(valor, cortes, RAMP_FILA) : "#eef1f4";
    layer.setStyle({ fillColor: cor, fillOpacity: noFiltro ? 0.78 : 0.25, weight: 0.6, color: "#fff" });
    layer.bindTooltip(
      `<div class="tooltip-municipio"><b>${chave}</b><br>Taxa da fila (${rotuloEspecialidade}): ${fmtTaxaPermil(valor)}</div>`,
      { sticky: true }
    );
  });
  renderLegenda("legenda-mapa-taxa-fila", cortes, RAMP_FILA);
}

function renderGraficoTaxaFilaAbrangencia() {
  const especialidade = document.getElementById("sel-taxa-fila-abrangencia").value;
  const grupos = agregarTaxaFilaPorEspecialidade(municipiosNoFiltro(), estado.abrangencia, especialidade);
  const pares = grupos
    .filter((g) => g.taxa != null)
    .sort((a, b) => b.taxa - a.taxa)
    .map((g) => [g.nome, g.taxa]);

  const titulo = document.getElementById("ranking-taxa-fila-titulo");
  if (titulo) titulo.textContent = `Taxa da fila por 1.000 hab — por ${ROTULOS_ABRANGENCIA[estado.abrangencia]}`;

  const canvas = document.getElementById("grafico-taxa-fila-abrangencia");
  const altura = Math.max(ALTURA_MIN_GRAFICO, pares.length * ALTURA_POR_BARRA);
  canvas.parentElement.style.height = `${altura}px`;
  if (estado.graficos["grafico-taxa-fila-abrangencia"]) estado.graficos["grafico-taxa-fila-abrangencia"].destroy();
  estado.graficos["grafico-taxa-fila-abrangencia"] = new Chart(canvas, {
    type: "bar",
    data: {
      labels: pares.map((p) => p[0]),
      datasets: [{ label: "Taxa por 1.000 hab", data: pares.map((p) => p[1]), backgroundColor: "#8b5cf6", borderRadius: 4 }],
    },
    options: {
      indexAxis: "y",
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => ` ${fmtTaxaPermil(c.raw)}` } } },
      scales: {
        x: { ticks: { callback: (v) => fmtTaxaPermil(v, 0) } },
        y: { ticks: { autoSkip: false, font: { size: 11 } } },
      },
    },
  });
}

// -------------------------------------------------------------------------
// gráficos — expandir (modal) e baixar como PNG
// -------------------------------------------------------------------------
function montarFerramentasGrafico() {
  document.querySelectorAll(".btn-expandir-grafico").forEach((btn) => {
    const wrap = btn.closest(".ferramentas-grafico");
    btn.addEventListener("click", () => expandirGrafico(wrap.dataset.grafico, wrap.dataset.titulo));
  });
  document.querySelectorAll(".btn-baixar-grafico").forEach((btn) => {
    const wrap = btn.closest(".ferramentas-grafico");
    btn.addEventListener("click", () => baixarGrafico(wrap.dataset.grafico, wrap.dataset.titulo));
  });
  document.getElementById("modal-grafico-fechar").addEventListener("click", fecharModalGrafico);
  document.getElementById("modal-grafico").addEventListener("click", (e) => {
    if (e.target.id === "modal-grafico") fecharModalGrafico();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") fecharModalGrafico();
  });
}
function expandirGrafico(idOrigem, titulo) {
  const original = estado.graficos[idOrigem];
  if (!original) return;
  document.getElementById("modal-grafico-titulo").textContent = titulo || "Gráfico";
  document.getElementById("modal-grafico").classList.remove("oculto");
  if (estado.graficoModal) estado.graficoModal.destroy();
  const config = {
    type: original.config.type,
    data: original.config.data,
    options: { ...original.config.options, maintainAspectRatio: false, responsive: true },
  };
  estado.graficoModal = new Chart(document.getElementById("modal-grafico-canvas"), config);
}
function fecharModalGrafico() {
  document.getElementById("modal-grafico").classList.add("oculto");
  if (estado.graficoModal) { estado.graficoModal.destroy(); estado.graficoModal = null; }
}
function baixarGrafico(idOrigem, nomeArquivo) {
  const g = estado.graficos[idOrigem];
  if (!g) return;
  const link = document.createElement("a");
  link.href = g.toBase64Image("image/png", 1);
  const nomeSeguro = (nomeArquivo || idOrigem).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^\w\s-]/g, "").trim().replace(/\s+/g, "_");
  link.download = `${nomeSeguro}.png`;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

// -------------------------------------------------------------------------
// exportar PDF (impressão do navegador) — mostra o filtro ativo no topo
// -------------------------------------------------------------------------
function montarExportarPdf() {
  document.getElementById("btn-exportar-pdf").addEventListener("click", () => window.print());
  window.addEventListener("beforeprint", () => {
    const el = document.getElementById("impressao-data");
    if (el) el.textContent = new Date().toLocaleString("pt-BR");
  });
}

// -------------------------------------------------------------------------
iniciar().catch((e) => {
  document.getElementById("carregando").innerHTML = `<div style="color:#c1443c;max-width:420px;text-align:center">Erro ao carregar os dados do painel:<br>${e.message}<br><br>Confira se a pasta <b>dados/</b> está junto do index.html.</div>`;
  console.error(e);
});
