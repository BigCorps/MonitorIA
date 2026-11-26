import type { VipMosaicConfiguration } from "../../agent/src/vip-mosaic/installation.js";
import type { VipMosaicLayoutDraft } from "../../agent/src/vip-mosaic/register-layout.js";

export function mountGroupEditor(key: string, editor: {
  map: () => { width: number; height: number; tiles: (Omit<VipMosaicLayoutDraft["tiles"][number], "cameraId"> & { id: string })[] } | null;
  redraw: () => void;
  apply: (layout: VipMosaicLayoutDraft) => string[] | null;
  freeze: (frozen: boolean) => void;
}) {
  const panel = document.querySelector<HTMLElement>("#editor-registration")!;
  const reload = document.querySelector<HTMLButtonElement>("#editor-load-cameras")!;
  const groups = document.querySelector<HTMLSelectElement>("#editor-group")!;
  const restore = document.querySelector<HTMLButtonElement>("#editor-restore-group")!;
  const register = document.querySelector<HTMLButtonElement>("#editor-register")!;
  const message = document.querySelector<HTMLElement>("#editor-registration-status")!;
  const links = new Map<string, string>();
  let configuration: VipMosaicConfiguration | undefined;
  let pending: VipMosaicLayoutDraft | undefined;
  let busy = false;

  const request = (route: string, draft?: VipMosaicLayoutDraft | { groupId: string }) => fetch(route, {
    method: "POST", body: draft ? JSON.stringify(draft) : undefined,
    headers: { "X-MonitorIA-Editor-Key": key, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(35000),
  });
  const option = (name: string, value: string) => new Option(name, value);

  function sync() {
    const rows = editor.map()?.tiles;
    const ids = rows?.map(({ id }) => links.get(id));
    const complete = !!ids?.length && ids.every(Boolean) && new Set(ids).size === ids.length;
    register.disabled = busy || !configuration || (!pending && !complete);
    register.textContent = pending ? "Tentar novamente" : "Confirmar grupo";
    reload.disabled = busy || !!pending;
    groups.disabled = busy || !!pending || !configuration;
    restore.disabled = groups.disabled || !groups.value;
    editor.freeze(busy || !!pending);
  }

  panel.hidden = false;
  reload.addEventListener("click", async () => {
    busy = true;
    sync();
    try {
      const response = await request("/configuration");
      if (!response.ok) throw new Error();
      configuration = await response.json() as VipMosaicConfiguration;
      groups.replaceChildren(option("Novo grupo", ""), ...configuration.groups.map(({ id, cameraIds }, index) =>
        option(`Grupo ${index + 1} · ${cameraIds.length} câmeras`, id)));
      links.clear();
      message.textContent = configuration.cameras.length
        ? "Selecione a câmera da MonitorIA para cada quadro antes de confirmar."
        : "Ainda não há câmeras autorizadas para este local.";
      editor.redraw();
    } catch {
      configuration = undefined;
      links.clear();
      editor.redraw();
      message.textContent = "Câmeras indisponíveis. Confira o pareamento e tente novamente.";
    } finally {
      busy = false;
      sync();
    }
  });
  groups.addEventListener("change", () => {
    links.clear();
    editor.redraw();
  });

  restore.addEventListener("click", async () => {
    if (restore.disabled) return;
    busy = true;
    sync();
    try {
      const response = await request("/read-layout", { groupId: groups.value });
      if (!response.ok) throw new Error();
      const layout = await response.json() as VipMosaicLayoutDraft;
      const ids = editor.apply(layout);
      if (!ids) {
        message.textContent = "Abra a imagem da janela com a proporção do grupo salvo.";
        return;
      }
      links.clear();
      ids.forEach((id, index) => links.set(id, layout.tiles[index]!.cameraId));
      editor.redraw();
      message.textContent = "Mapa aberto. Confira cada recorte e câmera na imagem atual antes de confirmar.";
    } catch {
      message.textContent = "O mapa deste grupo está indisponível neste computador.";
    } finally {
      busy = false;
      sync();
    }
  });

  register.addEventListener("click", async () => {
    if (register.disabled || !configuration) return;
    if (!pending) {
      const map = editor.map();
      if (!map) return;
      const active = configuration.groups.find(({ id }) => id === groups.value);
      pending = {
        groupId: active?.id ?? crypto.randomUUID(), revision: crypto.randomUUID(), previousRevision: active?.revision ?? null,
        width: map.width, height: map.height, tiles: map.tiles.map(({ id, ...info }) => ({ ...info, cameraId: links.get(id)! })),
      };
    }
    busy = true;
    sync();
    try {
      const response = await request("/register-layout", pending);
      if (response.status === 403 || response.status === 409 || response.status === 400) {
        pending = undefined;
        message.textContent = "Não foi possível confirmar este grupo. Atualize as câmeras e confira os vínculos.";
        configuration = undefined;
        editor.redraw();
        return;
      }
      if (!response.ok) throw new Error();
      const saved = await response.json();
      if (saved.groupId !== pending.groupId || saved.revision !== pending.revision) throw new Error();
      const updated = { id: pending.groupId, revision: pending.revision, cameraIds: pending.tiles.map(({ cameraId }) => cameraId) };
      const index = configuration.groups.findIndex(({ id }) => id === updated.id);
      if (index >= 0) configuration.groups[index] = updated;
      else configuration.groups.push(updated);
      groups.replaceChildren(option("Novo grupo", ""), ...configuration.groups.map(({ id, cameraIds }, position) =>
        option(`Grupo ${position + 1} · ${cameraIds.length} câmeras`, id)));
      groups.value = updated.id;
      pending = undefined;
      message.textContent = "Grupo confirmado. A origem de cada quadro será verificada antes do monitoramento.";
    } catch {
      message.textContent = "A confirmação ficou pendente. Tente novamente para enviar o mesmo grupo.";
    } finally {
      busy = false;
      sync();
    }
  });

  return {
    sync,
    clearLinks(id?: string) {
      if (id) links.delete(id);
      else links.clear();
    },
    addCameraSelector(card: HTMLElement, id: string) {
      if (!configuration) return;
      const field = document.createElement("label");
      field.textContent = "Vincular câmera";
      const select = document.createElement("select");
      select.append(option("Selecione", ""), ...configuration.cameras.map(({ id, name }) => option(name, id)));
      select.value = links.get(id) ?? "";
      select.addEventListener("change", () => {
        if (select.value) links.set(id, select.value);
        else links.delete(id);
        sync();
      });
      field.append(select);
      card.append(field);
    },
  };
}
