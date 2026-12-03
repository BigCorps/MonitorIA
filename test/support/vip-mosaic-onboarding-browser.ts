import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import path from "node:path";
import { build } from "esbuild";

export async function mosaicOnboardingBrowserAssets() {
  const root = await mkdtemp(path.join(tmpdir(), "monitoria-rc7-web-"));
  try {
    const { outputFiles } = await build({ stdin: {
      contents: `import { createRoot } from "react-dom/client";
        import { MosaicOnboarding } from "./app/vip/onboarding/mosaic-onboarding";
        createRoot(document.querySelector("#root")).render(<MosaicOnboarding
          organization="Mosaico · Laboratório" initial={null}
          issueCodeAction={async () => (await fetch("/lab/pairing-code",{ method:"POST" })).json()} />);`,
      resolveDir: process.cwd(), loader: "tsx",
    }, jsx: "automatic", bundle: true, write: false, outdir: root,
    entryNames: "onboarding", platform: "browser", define: { "process.env.NODE_ENV": '"production"' } });
    const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>MonitorIA VIP Mosaico</title><link rel="icon" href="/vip-favicon.svg"><link rel="stylesheet" href="/lab/onboarding.css"><style>*{box-sizing:border-box}body{margin:0;background:#080909}button,input,select{font:inherit}</style><script src="/lab/onboarding.js" defer></script></head><body><div id="root"></div></body></html>`;
    const endpoints = new Map<string, [string, BodyInit]>([["/vip/onboarding", ["text/html; charset=utf-8", html]],
      ["/vip-favicon.svg", ["image/svg+xml", await readFile("public/vip-favicon.svg", "utf8")]]]);
    for (const file of outputFiles!) {
      const ext = path.extname(file.path);
      endpoints.set("/lab/onboarding" + ext,
        [ext === ".js" ? "application/javascript" : "text/css", file.text]);
    }
    return endpoints;
  } finally { await rm(root, { recursive: true, force: true }); }
}

export async function verifyMosaicOnboardingInBrowser(options: {
  origin: string; owner: string; outsider: string;
  pair(code: string): Promise<void>; startCapture(): Promise<void>;
  goOffline(): Promise<void>; resume(): Promise<void>; acknowledgePreservedMap(): Promise<void>;
}) {
  const require = createRequire(import.meta.url);
  const { chromium } = require(process.env.MONITORIA_VIP_GATE3_PLAYWRIGHT!);
  const browser = await chromium.launch({ executablePath: process.env.MONITORIA_VIP_CHROMIUM ?? "/usr/bin/chromium",
    args: ["--no-sandbox", "--disable-dev-shm-usage"], headless: true });
  const { origin } = options;
  const evidence = process.env.MONITORIA_VIP_GATE3_EVIDENCE!;
  await mkdir(evidence, { mode: 0o700, recursive: true });
  const open = async (login: string, viewport = { width: 1440, height: 1000 }) => {
    const context = await browser.newContext({ viewport, reducedMotion: "reduce", permissions: ["clipboard-read", "clipboard-write"] });
    await context.addCookies([{ name: "session", value: login, url: origin, httpOnly: true }]);
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    await page.goto(origin + "/vip/onboarding");
    return { context, page };
  };
  try {
    const { context, page } = await open(options.owner);
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(String(error)));
    const heading = async (name: string) => page.getByRole("heading", { name, exact: true }).waitFor();
    const screenshot = async (name: string, secret = false) => page.screenshot({ path: path.join(evidence, name + ".png"),
      fullPage: true, ...(secret ? { mask: [page.locator("code")], maskColor: "#51402b" } : {}) });
    const status = async () => (await page.request.get(origin + "/api/vip/mosaic/onboarding")).json();
    const write = (data: object, headers = { origin }) => page.request.post(origin + "/api/vip/mosaic/onboarding", { data, headers });

    await heading("Instale a MonitorIA VIP Mosaico");
    assert.equal((await status()).installation, null);
    assert.equal(await page.locator("main section button:visible").count(), 1);
    assert.equal(await page.locator('a[href$=".exe"]').count(), 0);
    await screenshot("01-instalar");
    await page.getByRole("button", { name: "Já instalei o aplicativo" }).click();
    await heading("Conecte o aplicativo");
    await page.getByRole("button", { name: "Copiar código" }).click();
    await page.getByRole("button", { name: "Copiado", exact: true }).waitFor();
    const code = (await page.locator("code").textContent())?.trim();
    assert.match(code ?? "", /^[A-Za-z0-9_-]{43}$/);
    await screenshot("02-parear", true);
    await page.reload();
    await heading("Conecte o aplicativo");
    await page.getByRole("button", { name: "Gerar código de pareamento" }).waitFor();
    await options.pair(code!);
    await heading("Aguardando imagem das câmeras");
    await page.getByText("Aplicativo conectado", { exact: true }).waitFor();
    assert.equal((await status()).connected, true);
    assert.equal((await status()).previewId, null);
    await screenshot("03-aguardando-imagem");

    await options.startCapture();
    await heading("Escolha as câmeras que deseja acompanhar");
    await page.getByText("Imagem recebida", { exact: true }).waitFor();
    const firstImage = (await status()).previewId;
    assert.ok(firstImage);
    await page.getByRole("button", { name: "Atualizar imagem", exact: true }).click();
    const deadline = Date.now() + 10_000;
    let refreshed: string | null = null;
    while (Date.now() < deadline) {
      const current = await status();
      if (current.previewId && current.previewId !== firstImage && !current.requestPending) {
        refreshed = current.previewId;
        break;
      }
      await wait(150);
    }
    assert.ok(refreshed, "the refresh issued by the web page must return a different backend image");
    await page.locator(`img[src$="preview=${refreshed}"]`).waitFor();
    await page.getByText("Imagem recebida", { exact: true }).waitFor();
    await page.getByLabel("Divisão da tela").selectOption("2x3");
    await page.getByRole("button", { name: "Quadro 1", exact: true }).click();
    await page.getByRole("button", { name: "Quadro 3", exact: true }).click();
    await page.getByRole("button", { name: "Quadro 6", exact: true }).click();
    const state = await status();
    assert.equal(state.cameraLimit, 8);
    assert.equal(await page.getByRole("button", { pressed: true, name: /Quadro/ }).count(), 3);
    assert.equal((await page.locator('img[alt="Imagem da janela das câmeras"]').boundingBox()).width > 850, true);
    const preview = await page.request.get(origin + `/api/vip/mosaic/setup?installation=${state.installation}&image=1&preview=${state.previewId}`);
    if (preview.status() !== 200) {
      const current = await page.request.get(origin + `/api/vip/mosaic/setup?installation=${state.installation}&image=1`);
      assert.fail(`Preview ${state.previewId} returned ${preview.status()}. Current is ${current.headers()["x-monitoria-preview"]} (${current.status()}).`);
    }
    const invalidPreview = await page.request.get(origin + `/api/vip/mosaic/setup?installation=${state.installation}&image=1&preview=073684f9-1c80-43dd-b642-4de5ac17f527`);
    assert.equal(invalidPreview.status(), 404);
    await screenshot("04-selecionar");
    assert.equal((await write({ action: "selection" }, { origin: "https://example.invalid" })).status(), 403);
    const overlap = { left: 0, top: 0, right: .4, bottom: .4 };
    assert.equal((await write({ action: "selection", previousRevision: null, imageId: state.previewId, tiles: [
      { id: "10192a26-dfd1-40e1-9f61-cdb3008dc1d5", rect: overlap },
      { id: "a40e4fc3-86d6-421a-b07a-ffcf32416806", rect: overlap },
    ] })).status(), 400);
    const selectionSaved = page.waitForResponse((response: { url(): string; request(): { method(): string } }) =>
      response.url().endsWith("/api/vip/mosaic/onboarding") && response.request().method() === "POST");
    await page.getByRole("button", { name: "Continuar com 3 câmeras" }).click();
    const selectionResponse = await selectionSaved;
    if (!selectionResponse.ok()) {
      const message = await selectionResponse.text().catch(() => "");
      const after = await status();
      assert.fail(`Selection save failed (${selectionResponse.status()}), ${message}, capture=${after.capture}, latestImageMatches=${after.previewId === state.previewId}`);
    }

    await heading("Dê um nome às câmeras");
    const saved = await status();
    assert.equal(saved.draft.tiles.length, 3);
    await page.reload();
    await heading("Dê um nome às câmeras");
    await page.getByRole("button", { name: "Preencher nomes em sequência" }).click();
    await page.getByLabel("Nome da câmera 01").fill("Entrada principal");
    await page.getByText("Adicionar contexto", { exact: true }).click();
    await page.getByLabel("O que acontece neste local?").fill("Entrada de clientes");
    await page.getByRole("button", { name: "Câmera 02", exact: true }).click();
    await page.getByLabel("Nome da câmera 02").fill("Corredor");
    assert.equal(await page.locator('img[alt="Imagem de Corredor"]').count(), 1);
    await screenshot("05-identificar");
    await page.getByRole("button", { name: "Confirmar nomes e continuar" }).click();
    await heading("Confira suas câmeras");
    await page.getByText("Salva, aguardando aplicação", { exact: true }).waitFor();
    assert.equal((await status()).draft.stage, "review");
    assert.deepEqual((await status()).draft.tiles.map((tile: { name: string }) => tile.name), ["Entrada principal", "Corredor", "Câmera 03"]);
    assert.equal((await status()).draft.tiles[0].context, "Entrada de clientes");
    assert.equal((await write({ action: "names", previousRevision: saved.draft.revision,
      tiles: saved.draft.tiles.map((tile: { id: string }) => ({ id: tile.id, name: "Antigo", context: "" })),
    })).status(), 409);
    assert.equal(await page.getByText("Ativo", { exact: true }).count(), 0);
    assert.equal(await page.getByRole("button", { name: /iniciar teste/i }).count(), 0);
    await screenshot("06-conferir");

    const mobile = await open(options.owner, { width: 390, height: 844 });
    await mobile.page.getByRole("heading", { name: "Confira suas câmeras", exact: true }).waitFor();
    assert.equal(await mobile.page.evaluate(() => document.documentElement.scrollWidth === innerWidth), true);
    await mobile.page.screenshot({ path: path.join(evidence, "07-conferir-celular.png"), fullPage: true });
    await mobile.context.clearCookies();
    await mobile.page.reload();
    await mobile.page.getByRole("heading", { name: "O acesso à configuração está indisponível" }).waitFor();
    await mobile.context.addCookies([{ name: "session", value: options.owner, url: origin, httpOnly: true }]);
    await mobile.page.reload();
    await mobile.page.getByRole("heading", { name: "Confira suas câmeras", exact: true }).waitFor();
    await mobile.context.close();
    const laptop = await open(options.owner, { width: 1280, height: 720 });
    await laptop.page.getByRole("heading", { name: "Confira suas câmeras", exact: true }).waitFor();
    assert.equal(await laptop.page.evaluate(() => document.documentElement.scrollWidth === innerWidth), true);
    await laptop.context.close();

    await context.setOffline(true);
    await page.getByText("A conexão com o painel caiu. A configuração salva será mantida.").waitFor();
    await heading("Confira suas câmeras");
    await context.setOffline(false);
    await page.getByText("A conexão com o painel caiu. A configuração salva será mantida.").waitFor({ state: "detached" });
    await options.goOffline();
    await page.getByText("Aguardando conexão", { exact: true }).waitFor();
    await screenshot("08-aplicativo-desconectado");
    await options.resume();
    await page.getByText("Conectado", { exact: true }).waitFor();
    await heading("Confira suas câmeras");
    assert.equal((await status()).draft.tiles.length, 3);

    const outsider = await open(options.outsider);
    const other = await outsider.page.request.get(origin + "/api/vip/mosaic/onboarding");
    assert.equal(other.status(), 200);
    const preserved = await other.json();
    assert.equal(preserved.draft, null);
    assert.equal(preserved.mapApplied, false);
    await outsider.page.getByRole("heading", { name: "Confira suas câmeras", exact: true }).waitFor();
    await outsider.page.getByText("Câmera preservada", { exact: true }).waitFor();
    await options.acknowledgePreservedMap();
    await outsider.page.getByText("Aplicada no aplicativo", { exact: true }).waitFor();
    assert.equal(await outsider.page.getByText("Ativo", { exact: true }).count(), 0);
    assert.equal(await outsider.page.getByText("Entrada principal", { exact: true }).count(), 0);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
}
