import "server-only";
import { createClient } from "@supabase/supabase-js";
import { unstable_cache } from "next/cache";
import {
  articleSlugPattern,
  normalizePublicArticle,
  type PublicArticle,
} from "./article-schema";

// Invalidação explícita após publicação no Supabase (Vercel cache tags).
export const MARKETING_ARTICLES_TAG = "monitoria-public-articles";

const FIELDS = "slug,title,excerpt,category,meta_title,meta_description,published_at,updated_at,sections";

/**
 * Somente chave pública, sem cookies/sessão, sem service_role.
 * Segurança: grants SELECT + RLS somente para artigos publicados e liberados.
 * O catálogo foi ativado com RLS e grants mínimos em 2026-11-13.
 */
function publicClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function loadPublicArticles(): Promise<PublicArticle[]> {
  const client = publicClient();
  if (!client) return [];
  const { data, error } = await client
    .from("marketing_articles")
    .select(FIELDS)
    .eq("status", "published")
    .lte("published_at", new Date().toISOString())
    .order("published_at", { ascending: false })
    .limit(100);
  if (error) {
    // Instalação sem tabela editorial: mantém páginas operacionais intactas.
    if (error.code !== "42P01" && error.code !== "PGRST205") {
      console.error("[marketing] Falha na leitura pública de artigos:", error.code);
    }
    return [];
  }
  return (data ?? []).map(normalizePublicArticle).filter((a): a is PublicArticle => a !== null);
}

export const getPublishedArticles = unstable_cache(
  loadPublicArticles,
  ["monitoria-marketing-articles-v1"],
  { revalidate: 3600, tags: [MARKETING_ARTICLES_TAG] },
);

async function loadPublicArticle(slug: string): Promise<PublicArticle | null> {
  if (!articleSlugPattern.test(slug)) return null;
  const client = publicClient();
  if (!client) return null;
  const { data, error } = await client
    .from("marketing_articles")
    .select(FIELDS)
    .eq("status", "published")
    .eq("slug", slug)
    .lte("published_at", new Date().toISOString())
    .maybeSingle();
  if (error) {
    if (error.code !== "42P01" && error.code !== "PGRST205") {
      console.error("[marketing] Falha ao buscar artigo:", error.code);
    }
    return null;
  }
  return normalizePublicArticle(data);
}

const getCachedArticle = unstable_cache(
  loadPublicArticle,
  ["monitoria-marketing-article-v1"],
  { revalidate: 3600, tags: [MARKETING_ARTICLES_TAG] },
);
export function getPublishedArticle(slug: string) {
  if (!articleSlugPattern.test(slug) || slug.length > 100) return Promise.resolve(null);
  return getCachedArticle(slug);
}
