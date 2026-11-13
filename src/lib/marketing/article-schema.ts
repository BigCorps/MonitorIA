/** Dados editoriais públicos. HTML arbitrário nunca é renderizado no site. */
export type ArticleSection = {
  heading: string;
  paragraphs: string[];
  bullets: string[];
};
export type PublicArticle = {
  slug: string;
  title: string;
  excerpt: string;
  category: string;
  metaTitle: string;
  metaDescription: string;
  publishedAt: string;
  updatedAt: string;
  sections: ArticleSection[];
};
export const articleSlugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function plain(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= limit;
}
function validDate(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}
/** Fail closed para linhas incompletas, malformatadas ou não revisadas. */
export function normalizePublicArticle(value: unknown): PublicArticle | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (!plain(row.slug, 100) || !articleSlugPattern.test(row.slug)) return null;
  if (!plain(row.title, 160) || !plain(row.excerpt, 400)) return null;
  if (!plain(row.category, 80) || !plain(row.meta_title, 160)) return null;
  if (!plain(row.meta_description, 200)) return null;
  if (!validDate(row.published_at) || !validDate(row.updated_at)) return null;
  if (!Array.isArray(row.sections) || row.sections.length === 0 || row.sections.length > 16) return null;

  const sections: ArticleSection[] = [];
  for (const raw of row.sections) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const section = raw as Record<string, unknown>;
    if (!plain(section.heading, 160)) return null;
    if (!Array.isArray(section.paragraphs) || section.paragraphs.length > 12 ||
        !section.paragraphs.every((p) => plain(p, 1800))) return null;
    if (section.bullets !== undefined && (!Array.isArray(section.bullets) ||
        section.bullets.length > 20 || !section.bullets.every((b) => plain(b, 500)))) return null;
    if (section.paragraphs.length === 0 && (!section.bullets || section.bullets.length === 0)) return null;
    sections.push({
      heading: section.heading,
      paragraphs: section.paragraphs as string[],
      bullets: (section.bullets as string[] | undefined) ?? [],
    });
  }
  return {
    slug: row.slug, title: row.title, excerpt: row.excerpt, category: row.category,
    metaTitle: row.meta_title, metaDescription: row.meta_description,
    publishedAt: row.published_at, updatedAt: row.updated_at, sections,
  };
}
