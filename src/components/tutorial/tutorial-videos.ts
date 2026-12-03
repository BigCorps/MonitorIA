export const tutorialVideos = {
  protect: { vertical: "qab4zLYTUGs", horizontal: "VLdg7XOuD5U", title: "Como instalar a MonitorIA Protect", description: "Veja como instalar o aplicativo, vincular sua conta e configurar os aparelhos da sua loja." },
  standard: { vertical: "niTzrMGa6Kw", horizontal: "P-4NCI9W8jM", title: "Como instalar a MonitorIA", description: "Acompanhe o passo a passo para preparar sua instalação e começar a usar a MonitorIA." },
} as const;
export type TutorialProduct = keyof typeof tutorialVideos;
export const tutorialVerticalQuery = "(max-width: 900px) and (orientation: portrait)";
export function tutorialVideoId(product: TutorialProduct, vertical: boolean) {
  return tutorialVideos[product][vertical ? "vertical" : "horizontal"];
}
