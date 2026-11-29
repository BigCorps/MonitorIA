import { mountMosaicEditor } from "./editor.js";

mountMosaicEditor();

const stages = [
  ["Pareamento", "Cole o código gerado na implantação VIP."],
  ["Janela do DVR", "Abra o seletor e autorize somente a janela que mostra suas câmeras."],
  ["Prévia", "Carregue uma imagem para conferir os canais visíveis."],
  ["Quadros", "Ajuste os recortes, associe as câmeras e confirme o grupo."],
  ["Monitoramento", "Inicie a captura quando houver autorização para monitorar."],
] as const;

const heading = document.querySelector("#desktop-step-heading")!;
const detail = document.querySelector("#desktop-step-detail")!;
const steps = [...document.querySelectorAll("#desktop-steps li")];

function update() {
  const index = Number(document.body.dataset.desktopStep ?? 0);
  const [title, instructions] = stages[index] ?? stages[0];
  heading.textContent = title;
  detail.textContent = instructions;
  steps.forEach((step, position) => {
    if (position === index) step.setAttribute("aria-current", "step");
    else step.removeAttribute("aria-current");
    step.toggleAttribute("data-complete", position < index);
    step.setAttribute("aria-label", `${step.textContent}: ${position < index ? "concluída" : position === index ? "atual" : "pendente"}`);
  });
}
new MutationObserver(update).observe(document.body, { attributes: true, attributeFilter: ["data-desktop-step"] });
update();
