import type { VipMosaicConfiguration } from "../../agent/src/vip-mosaic/installation.js";
import type { VipMosaicLayoutDraft } from "../../agent/src/vip-mosaic/register-layout.js";

export function mountGroupEditor(key: string, editor: {
  map: () => { width: number; height: number; tiles: (Omit<VipMosaicLayoutDraft["tiles"][number], "cameraId"> & { id: string })[] } | null;
  reference: () => { generation: number; sequence: number } | null;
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
  const fixedPanel = document.querySelector<HTMLElement>("#editor-fixed-mode")!;
  const fixedConsent = document.querySelector<HTMLInputElement>("#editor-fixed-consent")!;
  const fixedStart = document.querySelector<HTMLButtonElement>("#editor-fixed-start")!;
  const fixedStop = document.querySelector<HTMLButtonElement>("#editor-fixed-stop")!;
  const newGroup = document.querySelector<HTMLButtonElement>("#editor-fixed-new-group")!;
  const fixedStatus = document.querySelector<HTMLElement>("#editor-fixed-status")!;
  let fixedTarget: { groupId: string; revision: string; generation: number } | undefined;
  let fixedPoll: number | undefined;
  const links = new Map<string, string>();
  const manualSelections = new Set<string>();
  let configuration: VipMosaicConfiguration | undefined;
  let pending: VipMosaicLayoutDraft | undefined;
  let pendingReference: ReturnType<typeof editor.reference>;
  let busy = false;

  const request = (route: string, draft?: object) => fetch(route, {
    method: "POST", body: draft ? JSON.stringify(draft) : undefined,
    headers: { "X-MonitorIA-Editor-Key": key, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(35000),
  });
  const option = (name: string, value: string) => new Option(name, value);

  const normalizeName = (name: string) => name.normalize("NFKC").trim().toLocaleLowerCase("pt-BR").replace(/\s+/g, " ");

  function suggestLinks() {
    const tiles = editor.map()?.tiles ?? [];
    for (const tile of tiles) {
      if (!tile.originalName || links.has(tile.id) || manualSelections.has(tile.id)) continue;
      const title = normalizeName(tile.originalName);
      if (tiles.filter((other) => other.originalName && normalizeName(other.originalName) === title).length !== 1) continue;
      const candidates = configuration?.cameras.filter(({ name }) => normalizeName(name) === title);
      if (candidates?.length === 1 && ![...links.values()].includes(candidates[0]!.id)) links.set(tile.id, candidates[0]!.id);
    }
  }

  function sync() {
    const rows = editor.map()?.tiles;
    const ids = rows?.map(({ id }) => links.get(id));
    const complete = !!ids?.length && ids.every(Boolean) && new Set(ids).size === ids.length;
    register.disabled = busy || !configuration || (!pending && (!complete || !editor.reference()));
    register.textContent = pending ? "Tentar novamente" : "Confirmar grupo";
    reload.disabled = busy || !!pending;
    groups.disabled = busy || !!pending || !configuration;
    restore.disabled = groups.disabled || !groups.value;
    editor.freeze(busy || !!pending);
    fixedPanel.hidden = configuration?.fixedPilotApproved !== true;
    const current = editor.reference();
    fixedStart.disabled = busy || !!fixedPoll || !fixedConsent.checked || !fixedTarget || !current ||
      current.generation !== fixedTarget.generation;
    fixedStop.hidden = !fixedPoll;
  }

  panel.hidden = false;
  fixedConsent.addEventListener("change", sync);
  newGroup.addEventListener("click", async () => {
    const tab = window.open("about:blank", "_blank");
    if (!tab) { fixedStatus.textContent = "Permita a abertura de outra aba para configurar o grupo."; return; }
    tab.opener = null;
    newGroup.disabled = true;
    try {
      const response = await request("/open-mosaic-group", { approved: true });
      if (!response.ok) throw new Error();
      const { url } = await response.json();
      if (typeof url !== "string" || !/^\/#sessao=[A-Za-z0-9_-]{43}&parear=1&captura=1$/.test(url)) throw new Error();
      tab.location.replace(url);
    } catch {
      tab.close();
      fixedStatus.textContent = "A MonitorIA abre até três grupos por sessão. Use as abas já abertas para trocar de grupo.";
    } finally {
      newGroup.disabled = false;
    }
  });
  fixedStart.addEventListener("click", async () => {
    if (fixedStart.disabled || !fixedTarget) return;
    busy = true;
    sync();
    try {
      const response = await request("/start-fixed-mosaic", { ...fixedTarget, approved: true });
      if (!response.ok) throw new Error();
      fixedStatus.textContent = "Aguardando imagens válidas do mosaico autorizado.";
      fixedPoll = window.setInterval(async () => {
        try {
          const status = (await (await request("/fixed-mosaic-status", { approved: true })).json()).status;
          fixedStatus.textContent = status?.authorizationIssue === "denied" || status?.authorizationIssue === "expired"
            ? "A autorização operacional terminou. Confira o teste no painel VIP."
            : status?.authorizationIssue === "group_changed" ? "O grupo mudou. Abra e confirme o mapa atual."
            : status?.suspensionReason === "geometry" ? "O tamanho da imagem mudou. Confira a prévia e confirme novamente."
            : status?.suspensionReason === "administrative_screen" ? "A captura identificou uma tela administrativa. Volte às câmeras e confirme novamente."
            : status?.suspensionReason === "all_tiles_uncertain" ? "Nenhum quadro pôde ser confirmado. Confira as câmeras na prévia e confirme novamente."
            : !status || status.revoked || status.reconfirm
            ? "A captura da janela foi interrompida. Autorize a janela e confirme novamente."
            : status.capturePaused && !status.observing ? "Aguardando a volta da imagem da mesma janela autorizada."
            : status.authorizationIssue === "backend_unavailable" ? "A autorização ainda não foi renovada. A MonitorIA tentará novamente."
            : status.suspended.length ? `${status.suspended.length} quadros precisam de nova confirmação.`
            : status.deliveryFailed ? "Envio pendente. A MonitorIA tentará novamente."
            : status.failed || status.processingFailed ? "Falha no processamento. Confira a janela e tente novamente."
            : status.observing ? "A MonitorIA acompanha os quadros confirmados."
            : "Aguardando imagens válidas do mosaico autorizado.";
        } catch {
          fixedStatus.textContent = "Estado do mosaico indisponível.";
        }
      }, 2500);
    } catch {
      fixedStatus.textContent = "Não foi possível iniciar. Confira a autorização e carregue a imagem atual da janela.";
    } finally { busy = false; sync(); }
  });
  fixedStop.addEventListener("click", async () => {
    try {
      if (!(await request("/stop-fixed-mosaic", { approved: true })).ok) throw new Error();
      window.clearInterval(fixedPoll);
      fixedPoll = undefined;
      fixedTarget = undefined;
      fixedConsent.checked = false;
      fixedStatus.textContent = "Monitoramento interrompido.";
    } catch {
      fixedStatus.textContent = "Abra a janela de captura e interrompa a prévia para parar o monitoramento.";
    }
    sync();
  });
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
      pendingReference = editor.reference();
      if (!map || !pendingReference) return;
      const active = configuration.groups.find(({ id }) => id === groups.value);
      pending = {
        groupId: active?.id ?? crypto.randomUUID(), revision: crypto.randomUUID(), previousRevision: active?.revision ?? null,
        width: map.width, height: map.height, tiles: map.tiles.map(({ id, ...info }) => ({ ...info, cameraId: links.get(id)! })),
      };
    }
    busy = true;
    sync();
    try {
      const response = await request("/register-layout", { draft: pending, reference: pendingReference });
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
      fixedTarget = pendingReference ? { generation: pendingReference.generation, groupId: pending.groupId, revision: pending.revision } : undefined;
      fixedConsent.checked = false;
      pending = undefined;
      if (document.body.hasAttribute("data-vip-desktop")) document.body.dataset.desktopStep = "4";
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
    invalidateCapture() {
      fixedTarget = undefined;
      fixedConsent.checked = false;
      sync();
    },
    clearLinks(id?: string) {
      fixedTarget = undefined;
      fixedConsent.checked = false;
      if (id) { links.delete(id); manualSelections.delete(id); }
      else { links.clear(); manualSelections.clear(); }
    },
    addCameraSelector(card: HTMLElement, id: string) {
      if (!configuration) return;
      suggestLinks();
      const field = document.createElement("label");
      field.textContent = "Vincular câmera";
      const select = document.createElement("select");
      select.append(option("Selecione", ""), ...configuration.cameras.map(({ id, name }) => option(name, id)));
      select.value = links.get(id) ?? "";
      select.addEventListener("change", () => {
        manualSelections.add(id);
        if (select.value) links.set(id, select.value);
        else links.delete(id);
        sync();
      });
      field.append(select);
      card.append(field);
    },
  };
}
