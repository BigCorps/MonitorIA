import assert from "node:assert/strict";
import path from "node:path";

type Box = { x: number; y: number; width: number; height: number };
type EditorPage = {
  locator(selector: string): any;
  getByRole(role: string, options: object): any;
  getByLabel(label: string): any;
  mouse: { move(x: number, y: number, options?: { steps: number }): Promise<void>; down(): Promise<void>; up(): Promise<void> };
  evaluate(expression: (zoom: string) => void, input: string): Promise<void>;
  screenshot(options: { path: string; fullPage: boolean }): Promise<unknown>;
};

export async function verifyMosaicEditorPointers(page: EditorPage, target: string) {
  const stage = page.locator('[aria-label="Editor do mosaico"]');
  const photo = stage.locator("img");
  const tile = (index: number) => page.getByRole("button", { name: `Quadro ${index}`, exact: true });
  const allTiles = page.getByRole("button", { name: /^Quadro \d+$/ });
  const setLayout = async (mode: string, count: number) => {
    await page.getByLabel("Divisão da tela").selectOption(mode);
    const confirm = page.getByRole("button", { name: "Substituir quadros", exact: true });
    if (await confirm.isVisible()) await confirm.click();
    assert.equal(await allTiles.count(), count, `preset ${mode}`);
  };
  const shot = (file: string) => page.screenshot({ path: path.join(target, file + ".png"), fullPage: true });
  const motion = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 6 });
    await page.mouse.up();
  };
  const region = async ([x, y, x2, y2]: number[]) => {
    await stage.scrollIntoViewIfNeeded();
    const box: Box = await photo.boundingBox();
    await motion({ x: box.x + box.width * x!, y: box.y + box.height * y! },
      { x: box.x + box.width * x2!, y: box.y + box.height * y2! });
  };

  for (const mode of ["1x1", "2x2", "2x3", "3x3", "3x4", "4x4", "4x6", "4x8", "8x8"]) {
    const [rows, columns] = mode.split("x").map(Number);
    await setLayout(mode, rows! * columns!);
  }
  for (const zoom of ["0.8", "1", "1.25", "1.5"]) {
    await page.evaluate((scale) => { document.body.style.zoom = scale; }, zoom);
    await tile(21).click();
    assert.equal(await stage.locator('[data-focused="true"] [data-handle]').count(), 8);
    await tile(22).click();
    assert.equal(await stage.locator('[data-focused="true"] [data-handle]').count(), 8);
  }
  await page.evaluate((scale) => { document.body.style.zoom = scale; }, "1");
  await page.getByLabel("Ampliação").selectOption("1.25");
  await tile(23).click();
  await shot("01-grade-64-quadros");
  await page.getByLabel("Ampliação").selectOption("1");

  await setLayout("1x1", 1);
  await tile(1).click();
  await page.getByRole("button", { name: "Excluir quadro", exact: true }).click();
  assert.equal(await allTiles.count(), 0);
  await page.getByRole("button", { name: "Desfazer", exact: true }).click();
  assert.equal(await allTiles.count(), 1);
  await tile(1).click();
  await page.getByRole("button", { name: "Excluir quadro", exact: true }).click();
  await region([.12, .14, .46, .55]);
  assert.equal(await allTiles.count(), 1);
  await shot("02-desenho");
  await tile(1).scrollIntoViewIfNeeded();
  const before: Box = await tile(1).boundingBox();
  await motion({ x: before.x + before.width / 2, y: before.y + before.height / 2 },
    { x: before.x + before.width / 2 + 16, y: before.y + before.height / 2 + 13 });
  const moved: Box = await tile(1).boundingBox();
  assert.ok(moved.x > before.x && moved.y > before.y);
  assert.ok(Math.abs(moved.width - before.width) < 1 && Math.abs(moved.height - before.height) < 1);
  await shot("03-movimentacao");

  for (const handle of ["nw", "n", "ne", "e", "se", "s", "sw", "w"]) {
    const marker = stage.locator(`[data-handle="${handle}"]`);
    await marker.scrollIntoViewIfNeeded();
    const box: Box = await marker.boundingBox();
    const old: Box = await tile(1).boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await motion({ x, y }, {
      x: x + (handle.includes("w") ? -5 : handle.includes("e") ? 5 : 0),
      y: y + (handle.includes("n") ? -5 : handle.includes("s") ? 5 : 0),
    });
    const current: Box = await tile(1).boundingBox();
    assert.equal(current.width > old.width + 1, /[ew]/.test(handle), `largura em ${handle}`);
    assert.equal(current.height > old.height + 1, /[ns]/.test(handle), `altura em ${handle}`);
  }
  await shot("04-oito-alcas");
  await region([.66, .15, .90, .39]);
  await region([.66, .58, .94, .87]);
  assert.equal(await allTiles.count(), 3);
  assert.equal(await page.getByRole("button", { pressed: true, name: /Quadro/ }).count(), 3);
  await tile(2).click();
  await page.getByRole("button", { name: "Ignorar quadro", exact: true }).click();
  assert.equal(await allTiles.count(), 3);
  assert.equal(await page.getByRole("button", { pressed: true, name: /Quadro/ }).count(), 2);
  await tile(2).click();
  assert.equal(await page.getByRole("button", { pressed: true, name: /Quadro/ }).count(), 3);
  await shot("05-mosaico-irregular");
}

export async function adjustFirstMosaicTile(page: EditorPage) {
  const stage = page.locator('[aria-label="Editor do mosaico"]');
  const tile = page.getByRole("button", { name: "Quadro 1", exact: true });
  await tile.click();
  const edge = stage.locator('[data-handle="e"]');
  await edge.scrollIntoViewIfNeeded();
  const bounds: Box = await edge.boundingBox();
  const before: Box = await tile.boundingBox();
  const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 8, y, { steps: 4 });
  await page.mouse.up();
  const after: Box = await tile.boundingBox();
  assert.ok(after.width > before.width + 1);
  assert.ok(Math.abs(after.height - before.height) < 1);
}
