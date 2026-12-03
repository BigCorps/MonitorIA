export const tutorialVideos = {
  protect: { vertical: "qab4zLYTUGs", horizontal: "VLdg7XOuD5U", title: "Como instalar?", description: "Veja como instalar o aplicativo, vincular sua conta e configurar os aparelhos da sua loja." },
  standard: { vertical: "niTzrMGa6Kw", horizontal: "P-4NCI9W8jM", title: "Como funciona?", description: "Veja como a MonitorIA pode revolucionar a sua operação!" },
} as const;
export type TutorialProduct = keyof typeof tutorialVideos;
export const tutorialVerticalQuery = "(max-width: 900px) and (orientation: portrait)";
export function tutorialVideoId(product: TutorialProduct, vertical: boolean) {
  return tutorialVideos[product][vertical ? "vertical" : "horizontal"];
}
