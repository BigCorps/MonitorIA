import type { Metadata } from "next";
import { notFound } from "next/navigation";
import {
  StructuredData,
  SupportButton,
  TutorialAction,
  TutorialBody,
  TutorialHeader,
  TutorialPage,
  TutorialStep,
} from "@/src/components/help/tutorial";
import { appConfig } from "@/src/lib/app-config";
import { helpPath, integrationTutorials } from "@/src/lib/help/tutorials";
import { absoluteUrl, createPageMetadata } from "@/src/lib/seo";
import { procedures } from "./procedures";

type PageProps = { params: Promise<{ guia: string }> };

export const dynamicParams = false;

export function generateStaticParams() {
  return integrationTutorials.map(({ slug }) => ({ guia: slug }));
}

async function getTutorial({ params }: PageProps) {
  const { guia } = await params;
  const tutorial = integrationTutorials.find(({ slug }) => slug === guia);
  if (!tutorial) notFound();
  return tutorial;
}

export async function generateMetadata(props: PageProps): Promise<Metadata> {
  const { title, description, path, updatedAt } = await getTutorial(props);
  const metadata = createPageMetadata({ title, description, path });
  return {
    ...metadata,
    openGraph: { ...metadata.openGraph, type: "article", modifiedTime: updatedAt },
  };
}

export default async function IntegrationTutorialPage(props: PageProps) {
  const { title, description, path, updatedAt, slug, provider } = await getTutorial(props);
  const steps = procedures[slug];
  const sections = steps.map(({ id, title: heading }, index) => ({
    id, title: heading, step: index + 1,
  }));
  const breadcrumbs = [
    { label: "Início", path: "/" },
    { label: "Central de ajuda", path: helpPath },
    { label: provider, path },
  ];
  const url = absoluteUrl(path);

  return (
    <TutorialPage>
      <article aria-label={title}>
        <StructuredData data={{
          "@context": "https://schema.org",
          "@type": "Article",
          headline: title,
          description,
          mainEntityOfPage: url,
          url,
          inLanguage: appConfig.language,
          dateModified: updatedAt,
          author: { "@type": "Organization", name: appConfig.name, url: appConfig.url },
          publisher: { "@type": "Organization", name: appConfig.company },
          image: absoluteUrl("/opengraph-image"),
        }} />
        <TutorialHeader
          breadcrumbs={breadcrumbs}
          title={title}
          description={description}
          updatedAt={updatedAt}
          actions={
            <>
              <TutorialAction href={`#${steps[0].id}`}>Começar o passo a passo <span aria-hidden="true">↓</span></TutorialAction>
              <TutorialAction href={helpPath} secondary>Ver outros tutoriais</TutorialAction>
            </>
          }
        />
        <TutorialBody sections={sections}>
          {steps.map(({ id, content }, index) => (
            <TutorialStep key={id} section={sections[index]} tutorialPath={path}>
              {content}
              {index === steps.length - 1 && (
                <SupportButton message={`Olá! Preciso de ajuda com ${provider} na MonitorIA.`} />
              )}
            </TutorialStep>
          ))}
        </TutorialBody>
      </article>
    </TutorialPage>
  );
}
