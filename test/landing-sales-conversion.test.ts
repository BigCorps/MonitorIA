import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { calculateVideoVolume } from "../src/landing/video-volume.js";

async function read(path: string) {
  return readFile(new URL(`../${path}`, import.meta.url), "utf8");
}

test("calculadora usa apenas a matemática declarada pelo visitante", () => {
  const standard = calculateVideoVolume(8, 24);
  assert.equal(standard.dailyHours, 192);
  assert.equal(standard.monthlyHours, 5760);
  assert.equal(standard.workdaysForOneDay, 24);

  const vip = calculateVideoVolume(50, 24);
  assert.equal(vip.dailyHours, 1200);
  assert.equal(vip.monthlyHours, 36000);
  assert.equal(vip.workdaysForOneDay, 150);
});

test("landing padrão vende a dor antes de apresentar setores", async () => {
  const [page, hero] = await Promise.all([
    read("app/page.tsx"),
    read("src/components/landing/hero.tsx"),
  ]);

  assert.match(page, /<Problem \/>/);
  assert.match(page, /<SalesProof experience="standard" \/>/);
  assert.match(page, /<Sectors \/>/);
  assert.ok(page.indexOf("<Problem />") < page.indexOf("<Sectors />"));
  assert.ok(page.indexOf("<SalesProof experience=\"standard\" />") < page.indexOf("<Sectors />"));
  assert.match(hero, /appConfig\.sloganParts\.first/);
  assert.match(hero, /appConfig\.sloganParts\.second/);
  assert.doesNotMatch(hero, /Você já tem câmeras\.|Encontre o que elas viram\./);
  assert.match(hero, /Testar grátis/);
  assert.match(page, /<SearchDemonstration experience="standard" \/>/);
});

test("VIP preserva hero premium e antecipa dor + prova antes dos setores", async () => {
  const [page, content] = await Promise.all([
    read("app/vip/landing/page.tsx"),
    read("src/lib/vip-landing-content.ts"),
  ]);

  assert.match(page, /<VipProblem \/>/);
  assert.match(page, /<SalesProof experience="vip" \/>/);
  assert.match(page, /<VipSectors \/>/);
  assert.ok(page.indexOf("<VipProblem />") < page.indexOf("<VipSectors />"));
  assert.ok(page.indexOf("<SalesProof experience=\"vip\" />") < page.indexOf("<VipSectors />"));
  assert.match(content, /Dezenas de câmeras/);
  assert.match(content, /titleSecond: "Uma operação pesquisável\."/);
  assert.match(page, /<SearchDemonstration experience="vip" \/>/);
});

test("prova comercial não inventa ROI nem economia", async () => {
  const proof = await read("src/components/landing/sales-proof.tsx");

  assert.match(proof, /Nenhuma estimativa de economia ou produtividade é aplicada/);
  assert.match(proof, /Conta transparente/);
  assert.doesNotMatch(proof, /economia garantida|reduz .*%|aumenta .*%/i);
  assert.match(proof, /correspondência provável/);
});

test("Gate Comercial não altera os contratos de trial ou backend", async () => {
  const [standard, vip] = await Promise.all([
    read("app/page.tsx"),
    read("app/vip/landing/page.tsx"),
  ]);

  assert.match(standard, /<Trial \/>/);
  assert.doesNotMatch(vip, /getVipPlanCatalog/);
  assert.match(vip, /<VipTrial \/>/);
  assert.match(vip, /<VipClosing query=\{query\} \/>/);
});

test("somente landings: atalho VIP dourado ao lado de Entrar no Standard", async () => {
  const [hero, css, vipConfig] = await Promise.all([
    read("src/components/landing/hero.tsx"),
    read("src/components/landing/play-store.module.css"),
    read("src/vip/config.ts"),
  ]);
  assert.match(hero, /href="\/dashboard"[\s\S]*?Entrar[\s\S]*?href=\{vipConfig\.url\}/);
  assert.match(hero, /className=\{playStoreStyles\.vipShortcut\}/);
  assert.match(hero, /Conhecer a MonitorIA VIP/);
  assert.match(vipConfig, /url: "https:\/\/vip\.monitoria\.cam"/);
  assert.match(css, /\.vipShortcut\s*\{[\s\S]*?width: 52px;[\s\S]*?height: 52px;/);
  assert.match(css, /\.vipShortcut\s*\{[\s\S]*?linear-gradient/);
  assert.match(css, /\.vipShortcut \{ flex-basis: 44px; width: 44px; height: 44px; \}/);
});

test("landing VIP mostra Sou VIP só no celular e mantém acesso existente", async () => {
  const [hero, css] = await Promise.all([
    read("src/components/vip-landing/hero.tsx"),
    read("app/vip/landing/vip-landing.module.css"),
  ]);
  assert.match(hero, /href="\/vip\/access"/);
  assert.match(hero, /data-vip-event="client_login"/);
  assert.match(hero, /vip\.vipClientDesktop\}>Já sou cliente VIP/);
  assert.match(hero, /vip\.vipClientMobile\}>Sou VIP/);
  assert.match(css, /\.vipClientMobile \{ display: none; \}/);
  assert.match(css, /@media \(max-width: 719px\)[\s\S]*?\.vipClientDesktop \{ display: none; \}/);
});

test("hero Standard usa o slogan canônico e dá 20% mais largura à animação sem mudar o VIP", async () => {
  const [hero, css, vipHero, config] = await Promise.all([
    read("src/components/landing/hero.tsx"),
    read("src/components/landing/landing.module.css"),
    read("src/components/vip-landing/hero.tsx"),
    read("src/lib/app-config.ts"),
  ]);
  assert.match(config, /first: "Sua câmera vê,"/);
  assert.match(config, /second: "a MonitorIA lembra!"/);
  assert.match(hero, /<span className=\{styles\.heroSlogan\}>\{appConfig\.sloganParts\.first\}<\/span>/);
  assert.match(hero, /\{appConfig\.sloganParts\.second\}/);
  assert.match(hero, /Suas câmeras já gravam/);
  assert.match(hero, /Encontre acontecimentos com IA/);
  assert.doesNotMatch(hero, /em cerca de 10 minutos/);
  assert.match(hero, /styles\.standardHero/);
  assert.match(css, /\.standardHero \.heroGrid\s*\{\s*grid-template-columns: minmax\(0, 0\.728fr\) minmax\(0, 1\.272fr\);/);
  assert.equal((1.272 / 2) / (1.06 / 2), 1.2);
  assert.match(css, /grid-template-columns: minmax\(0, 0\.94fr\) minmax\(0, 1\.06fr\);/);
  assert.doesNotMatch(vipHero, /styles\.standardHero/);
});

test("hero Standard e VIP preservam dois CTAs largos e benefícios legíveis no desktop", async () => {
  const [standard, vip, layout] = await Promise.all([
    read("src/components/landing/hero.tsx"),
    read("src/components/vip-landing/hero.tsx"),
    read("src/components/landing/landing.module.css"),
  ]);
  for (const hero of [standard, vip]) {
    assert.match(hero, /styles\.heroAlignedGrid/);
    assert.match(hero, /styles\.heroActions/);
    assert.match(hero, /styles\.heroMedia/);
    assert.match(hero, /styles\.heroProof/);
    assert.ok(hero.indexOf("styles.heroCopy") < hero.indexOf("styles.heroActions"));
    assert.ok(hero.indexOf("styles.heroActions") < hero.indexOf("styles.heroMedia"));
    assert.ok(hero.indexOf("styles.heroMedia") < hero.indexOf("styles.heroProof"));
  }
  assert.equal((standard.match(/className=\{styles\.proofItem\}/g) || []).length, 3);
  assert.match(vip, /vipProof\.map/);
  assert.match(layout, /@media \(min-width: 1060px\)\s*\{\s*\.heroAlignedGrid/);
  assert.match(layout, /\.heroAlignedGrid > \.heroActions[\s\S]*?grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/);
  assert.match(layout, /\.heroAlignedGrid > \.heroProof[\s\S]*?grid-template-columns: repeat\(4, minmax\(0, 1fr\)\);/);
  assert.match(layout, /\.heroAlignedGrid > \.heroMedia[\s\S]*?align-self: start;/);
  assert.match(standard, /cta=\{heroPrimaryCta\}/);
  assert.match(standard, /cta=\{heroSecondaryCta\}/);
  assert.match(vip, /href=\{vipQuoteUrl\}/);
  assert.match(vip, /href="#planos"/);
});

test("Standard e VIP: CTAs 100% mobile e painel alinhado ao início e borda direita", async () => {
  const [css, std, vip] = await Promise.all([
    read("src/components/landing/landing.module.css"),
    read("src/components/landing/hero.tsx"),
    read("src/components/vip-landing/hero.tsx"),
  ]);
  for (const hero of [std, vip]) {
    assert.match(hero, /styles\.heroAlignedGrid/);
    assert.match(hero, /styles\.heroActions/);
    assert.match(hero, /styles\.heroMedia/);
  }
  assert.match(css, /\.heroAlignedGrid > \.heroMedia\s*\{[\s\S]*?margin-top: 32px;/);
  assert.match(css, /\.heroAlignedGrid > \.heroMedia\s*\{\s*margin-left: 0;\s*margin-right: 0;\s*margin-bottom: 0;\s*width: 100%;/);
  assert.match(css, /@media \(max-width: 1059px\)\s*\{\s*\.heroAlignedGrid > \.heroActions\s*\{\s*display: grid;\s*grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(css, /\.heroAlignedGrid > \.heroActions > a\s*\{\s*display: flex;\s*width: 100%;/);
  assert.match(css, /\.heroAlignedGrid > \.heroActions\s*\{[\s\S]*?grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/);
  assert.match(std, /cta=\{heroPrimaryCta\}/);
  assert.match(std, /cta=\{heroSecondaryCta\}/);
  assert.match(vip, /data-vip-event="hero_contact"/);
  assert.match(vip, /data-vip-event="hero_plans"/);
});

test("no mobile ambas as landings apresentam título, animação, CTAs e só depois os textos", async () => {
  const [standard, vip, css] = await Promise.all([
    read("src/components/landing/hero.tsx"),
    read("src/components/vip-landing/hero.tsx"),
    read("src/components/landing/landing.module.css"),
  ]);
  for (const hero of [standard, vip]) {
    assert.match(hero, /styles\.heroIntro/);
    assert.match(hero, /styles\.heroDetails/);
    assert.match(hero, /styles\.heroMedia/);
    assert.match(hero, /styles\.heroActions/);
    assert.match(hero, /styles\.heroProof/);
    assert.equal((hero.match(/styles\.heroIntro/g) || []).length, 1);
    assert.equal((hero.match(/styles\.heroDetails/g) || []).length, 1);
  }
  assert.match(standard, /Suas câmeras já gravam/);
  assert.match(standard, /compatibility\.short/);
  assert.match(standard, /Valores sob consulta/);
  assert.match(css, /@media \(max-width: 1059px\)[\s\S]*?\.heroAlignedGrid > \.heroCopy\s*\{\s*display: contents;/);
  const rows: Array<[string, number]> = [
    [".heroIntro", 1], [".heroMedia", 2], [".heroActions", 3],
    [".heroDetails", 4], [".heroProof", 5],
  ];
  for (const [selector, row] of rows) {
    const segment = css.slice(css.lastIndexOf("/* Ordem visual do hero apenas em mobile/tablet:"));
    assert.ok(segment.includes(selector), selector);
    assert.match(segment.slice(segment.indexOf(selector)), new RegExp("grid-row: " + row + ";"));
  }
  // A grade de duas colunas no desktop e os dois CTAs largos no mobile continuam.
  assert.match(css, /\.heroAlignedGrid > \.heroActions[\s\S]*?grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/);
  assert.match(css, /\.heroAlignedGrid > \.heroActions[\s\S]*?grid-template-columns: minmax\(0, 1fr\);/);
});

test("Standard separa limites da Pesquisa IA das integrações MCP", async () => {
  const [commerce, content, css, vipCommerce] = await Promise.all([
    read("src/components/landing/commerce.tsx"),
    read("src/lib/landing-content.ts"),
    read("src/components/landing/landing.module.css"),
    read("src/components/vip-landing/commerce.tsx"),
  ]);
  const assistantSection = commerce.split("export function Assistant() {")[1]?.split("export function Trial()")[0] ?? "";
  assert.match(assistantSection, /Aconteceu\? Pergunte à MonitorIA\./);
  assert.match(assistantSection, /Em vez de assistir horas de gravação/);
  assert.match(assistantSection, /A MonitorIA pesquisa os acontecimentos disponíveis/);
  assert.match(assistantSection, /Encontre o momento certo\./);
  assert.doesNotMatch(assistantSection, /90 perguntas incluídas por mês, por empresa/);
  assert.doesNotMatch(assistantSection, /Sem cobrança automática por perguntas extras/);
  assert.match(content, /90 perguntas ao Assistente por mês/);
  assert.match(content, /O que acontece se eu passar das 90 perguntas do Assistente/);
  assert.match(assistantSection, /integration\.items\.map/);
  assert.match(assistantSection, /assistantExamples\.map/);
  assert.doesNotMatch(assistantSection, /className=\{\x60?\$?\{?styles\.quotaNumber/);
  assert.doesNotMatch(assistantSection, /assistantFree\.map/);
  assert.match(content, /O que aconteceu no salão durante a tarde\?/);
  assert.match(content, /Use também no ChatGPT e no Claude/);
  assert.match(content, /Abrir acontecimentos, pesquisar por texto, aplicar filtros, ver gráficos, exportar/);
  assert.match(css, /\.assistantValueHeadline\s*\{/);
  assert.doesNotMatch(css, /\.assistantQuotaNote\s*\{/);
  assert.match(vipCommerce, /MOTOR MÁXIMO 2\.0/);
  assert.match(vipCommerce, /O Projeto inteiro/);
});


test("CTAs comerciais centralizados com respiro e sem consulta duplicada", async () => {
  const [standard, vip, css, home, protect] = await Promise.all([
    read("src/components/landing/commerce.tsx"),
    read("src/components/vip-landing/commerce.tsx"),
    read("src/components/landing/landing.module.css"),
    read("app/page.tsx"),
    read("app/protect/protect-landing.module.css"),
  ]);
  const plans = standard.split("export function Plans()")[1].split("export function Assistant()")[0];
  assert.equal((plans.match(/cta=\{commercialQuoteCta\}/g) || []).length, 1);
  assert.match(plans, /styles\.consultPlanCard/);
  assert.match(standard, /styles\.centeredActions[\s\S]*?cta=\{trialCta\}/);
  assert.match(vip, /styles\.centeredActions[\s\S]*?href=\{vipQuoteUrl\}/);
  assert.match(vip, /styles\.centeredActions[\s\S]*?data-vip-event="trial_contact"/);
  assert.match(home, /styles\.centeredActions[\s\S]*?href="\/protect"/);
  assert.match(standard, /styles\.centeredActionNote/);
  assert.match(vip, /styles\.centeredActionNote/);
  assert.match(css, /\.centeredActions\s*\{[^}]*justify-content: center;/);
  assert.match(css, /\.spacedActions\s*\{\s*margin-block: 28px;/);
  assert.match(css, /\.centeredActionNote\s*\{\s*margin: 16px auto 0;/);
  assert.match(css, /@media \(max-width: 680px\)\s*\{\s*\.centeredActions > a\s*\{\s*width: 100%/);
  assert.match(protect, /\.promoActions\s*\{\s*margin-bottom: 0;/);
});
