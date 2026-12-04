type LocalState = {
  capture: "available" | "waiting" | "unavailable";
  connection: "checking" | "unpaired" | "connected" | "unavailable";
  paired: boolean;
  monitoring: boolean;
  firstImageReceived?: boolean;
  operation?: string;
};

const heading = document.querySelector<HTMLHeadingElement>("#heading")!;
const detail = document.querySelector<HTMLParagraphElement>("#detail")!;
const selectWindow = document.querySelector<HTMLButtonElement>("#select-window")!;
const form = document.querySelector<HTMLFormElement>("#pairing")!;
const code = document.querySelector<HTMLInputElement>("#pairing-code")!;
const pairButton = form.querySelector("button")!;
const dashboard = document.querySelector<HTMLAnchorElement>("#dashboard")!;
const steps = [...document.querySelectorAll("#steps li")];

const fragment = new URLSearchParams(location.hash.slice(1));
const candidate = fragment.get("sessao");
const key = location.protocol === "http:" && location.hostname === "127.0.0.1" &&
  candidate && /^[A-Za-z0-9_-]{43}$/.test(candidate) ? candidate : null;

if (key) {
  history.replaceState(null, "", location.pathname);
  const headers = { "X-MonitorIA-Editor-Key": key };
  let state: LocalState = { capture: "unavailable", connection: "checking", paired: false, monitoring: false };
  let selecting = false;
  let pairing = false;
  let pairError = "";
  let unavailable = false;
  let polling = false;

  function render() {
    const ready = state.capture === "available";
    const stage = !ready ? 0 : state.paired ? 2 : 1;
    const title = ["Selecione a janela das câmeras", "Informe o código de pareamento",
      state.operation === "partial" ? "Monitoramento parcialmente disponível" : state.monitoring ? "Monitoramento ativo" : "Aguardando configuração das câmeras pelo site"][stage]!;
    heading.textContent = title;
    const pairingWasHidden = form.hidden;
    form.hidden = !ready || state.paired || state.connection !== "unpaired";
    selectWindow.hidden = ready || state.capture === "waiting";
    selectWindow.disabled = selecting;
    pairButton.disabled = pairing;
    dashboard.hidden = !ready || !state.paired;
    if (pairingWasHidden && !form.hidden) code.focus();
    const message = !ready
      ? state.capture === "waiting" ? "Escolha a janela no seletor do Windows e autorize a captura."
        : state.paired ? "Imagem das câmeras indisponível. Abra a janela do DVR e recupere a captura."
        : "Abra o seletor e autorize somente a janela que exibe as câmeras."
      : unavailable || state.connection === "unavailable" ? "Recuperando comunicação com a MonitorIA."
      : pairing || state.connection === "checking" ? "Conectando à MonitorIA."
      : !state.paired ? pairError || "Cole o código gerado no painel VIP."
      : state.operation === "review" ? "Confira os quadros no painel VIP e confirme se a janela mostra as mesmas câmeras."
      : state.operation === "pending" ? "Há acontecimentos aguardando envio. A MonitorIA tentará novamente."
      : state.operation === "authorization" ? "Aguardando autorização para monitorar."
      : state.operation === "processing" ? "A MonitorIA está tentando recuperar o processamento."
      : state.monitoring ? "A MonitorIA está recebendo imagens verificadas."
      : state.firstImageReceived ? "A MonitorIA recebeu a primeira imagem. Continue a configuração no painel VIP."
      : "Conectado à MonitorIA. Aguardando confirmação da primeira imagem.";
    if (detail.textContent !== message) detail.textContent = message;
    steps.forEach((item, index) => {
      if (index === stage) item.setAttribute("aria-current", "step");
      else item.removeAttribute("aria-current");
      item.toggleAttribute("data-complete", index < stage);
    });
  }

  async function refresh() {
    if (polling || pairing) return;
    polling = true;
    try {
      const response = await fetch("/desktop-state", { method: "POST", headers, signal: AbortSignal.timeout(4_000) });
      if (!response.ok) throw new Error();
      state = await response.json() as LocalState;
      unavailable = false;
    } catch {
      unavailable = true;
    } finally {
      polling = false;
      render();
    }
  }

  selectWindow.addEventListener("click", async () => {
    selecting = true;
    render();
    try {
      const response = await fetch("/start-capture", { method: "POST", headers, signal: AbortSignal.timeout(5_000) });
      if (!response.ok) throw new Error();
      state.capture = "waiting";
    } catch {
      unavailable = true;
    } finally {
      selecting = false;
      render();
    }
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (pairing || form.hidden) return;
    const value = code.value.trim();
    code.value = "";
    if (!/^[A-Za-z0-9_-]{43}$/.test(value)) {
      pairError = "Confira o código no painel VIP.";
      render();
      return;
    }
    pairing = true;
    pairError = "";
    render();
    try {
      const response = await fetch("/pair-installation", {
        method: "POST", headers: { ...headers, "Content-Type": "text/plain" }, body: value,
        signal: AbortSignal.timeout(40_000),
      });
      if (response.status !== 204) {
        pairError = response.status === 403 ? "O código foi recusado. Confira o código no painel VIP."
          : "Não foi possível concluir o pareamento. Tente novamente.";
      } else {
        state.paired = true;
        state.connection = "connected";
      }
    } catch {
      pairError = "Não foi possível concluir o pareamento. Tente novamente.";
    } finally {
      pairing = false;
      render();
      void refresh();
    }
  });

  render();
  void refresh();
  window.setInterval(() => { void refresh(); }, 2_000);
}
