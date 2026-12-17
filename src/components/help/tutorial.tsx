import Image, { type StaticImageData } from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import { MarketingBrand } from "@/src/components/marketing/site-chrome";
import { appConfig } from "@/src/lib/app-config";
import { helpPath } from "@/src/lib/help/tutorials";
import { absoluteUrl } from "@/src/lib/seo";
import { CopyButton, EnlargeButton, StepCompletion } from "./tutorial-interactions";
import styles from "./tutorial.module.css";

export type BreadcrumbItem = { label: string; path: string };

export type TutorialSection = {
  id: string;
  title: string;
  step?: number;
};

export function Breadcrumbs({ items }: { items: readonly BreadcrumbItem[] }) {
  const schema = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map(({ label, path }, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: label,
      item: absoluteUrl(path),
    })),
  };

  return (
    <>
      <StructuredData data={schema} />
      <nav className={styles.breadcrumbs} aria-label="Caminho da página">
        <ol>
          {items.map(({ label, path }, index) => (
            <li key={path}>
              {index === items.length - 1 ? (
                <span aria-current="page">{label}</span>
              ) : (
                <Link href={path}>{label}</Link>
              )}
            </li>
          ))}
        </ol>
      </nav>
    </>
  );
}

export function StructuredData({ data }: { data: Record<string, unknown> }) {
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, "\\u003c") }}
    />
  );
}

export function TutorialPage({ children }: { children: ReactNode }) {
  return (
    <div className={styles.page}>
      <header className={styles.siteHeader}>
        <div className={styles.container}>
          <MarketingBrand />
          <nav aria-label="Links da MonitorIA">
            <Link href={helpPath}>Central de ajuda</Link>
            <Link href="/dashboard">Acessar painel</Link>
          </nav>
        </div>
      </header>
      <main>{children}</main>
      <footer className={styles.footer}>
        <div className={styles.container}>
          <MarketingBrand />
          <nav aria-label="Links do rodapé">
            <Link href={helpPath}>Central de ajuda</Link>
            <Link href="/contato">Contato</Link>
            <Link href="/privacidade">Privacidade</Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}

export function TutorialHeader({
  breadcrumbs,
  title,
  description,
  updatedAt,
  actions,
}: {
  breadcrumbs: readonly BreadcrumbItem[];
  title: string;
  description: string;
  updatedAt: string;
  actions: ReactNode;
}) {
  return (
    <header className={styles.hero}>
      <div className={styles.container}>
        <Breadcrumbs items={breadcrumbs} />
        <div className={styles.heroCopy}>
          <h1>{title}</h1>
          <p>{description}</p>
          <div className={styles.actions}>{actions}</div>
          <TutorialDate date={updatedAt} />
        </div>
      </div>
    </header>
  );
}

function TutorialDate({ date }: { date: string }) {
  const formatted = new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(new Date(date));

  return (
    <p className={styles.updated}>
      Atualizado em <time dateTime={date}>{formatted}</time>
    </p>
  );
}

export function TutorialBody({
  sections,
  children,
}: {
  sections: readonly TutorialSection[];
  children: ReactNode;
}) {
  const links = sections.map(({ id, title, step }) => (
    <li key={id}>
      <a href={`#${id}`}>
        <span aria-hidden="true">{step ?? "—"}</span>
        {title}
      </a>
    </li>
  ));

  return (
    <div className={`${styles.container} ${styles.columns}`}>
      <aside className={styles.index}>
        <nav className={styles.desktopIndex} aria-label="Índice do tutorial">
          <p>Índice do tutorial</p>
          <ol>{links}</ol>
        </nav>
        <nav className={styles.mobileIndex} aria-label="Índice do tutorial">
          <details>
            <summary>Índice do tutorial</summary>
            <ol>{links}</ol>
          </details>
        </nav>
      </aside>
      <div className={styles.prose}>{children}</div>
    </div>
  );
}

export function TutorialStep({
  section,
  tutorialPath,
  children,
}: {
  section: TutorialSection;
  tutorialPath: string;
  children: ReactNode;
}) {
  return (
    <section id={section.id} className={styles.step} aria-labelledby={`${section.id}-title`}>
      <h2 id={`${section.id}-title`}>
        {section.step && <span aria-label={`Etapa ${section.step}`}>{section.step}</span>}
        {section.title}
      </h2>
      <div className={styles.stepContent}>
        {children}
        {section.step && <StepCompletion tutorialPath={tutorialPath} stepId={section.id} />}
      </div>
    </section>
  );
}

export function CopyFields({
  fields,
  copyAll = false,
}: {
  fields: readonly { label: string; value: string }[];
  copyAll?: boolean;
}) {
  return (
    <div className={styles.copyFields}>
      <dl>
        {fields.map(({ label, value }) => (
          <div className={styles.copyField} key={label}>
            <dt>{label}</dt>
            <dd>
              <span>{value}</span>
              <CopyButton label={label} value={value} />
            </dd>
          </div>
        ))}
      </dl>
      {copyAll && (
        <CopyButton
          label="dados empresariais"
          buttonText="Copiar todos os dados"
          value={fields.map(({ label, value }) => `${label}: ${value}`).join("\n")}
        />
      )}
    </div>
  );
}

export function TutorialNotice({ children }: { children: ReactNode }) {
  return <div className={styles.notice}>{children}</div>;
}

export function TutorialFigure({
  src,
  alt,
  caption,
}: {
  src: StaticImageData;
  alt: string;
  caption: string;
}) {
  return (
    <figure className={styles.figure}>
      <EnlargeButton src={src.src} alt={alt} caption={caption}>
        <Image src={src} alt={alt} sizes="(max-width: 799px) 92vw, 720px" />
      </EnlargeButton>
      <figcaption>{caption}</figcaption>
    </figure>
  );
}

export function TutorialAction({
  href,
  children,
  external = false,
  secondary = false,
}: {
  href: string;
  children: ReactNode;
  external?: boolean;
  secondary?: boolean;
}) {
  const className = secondary ? styles.secondaryButton : styles.primaryButton;
  return external ? (
    <a className={className} href={href} target="_blank" rel="noopener noreferrer">
      {children} <span aria-hidden="true">↗</span>
    </a>
  ) : (
    <a className={className} href={href}>{children}</a>
  );
}

export function SupportButton({ message, children = "Falar com a MonitorIA no WhatsApp" }: {
  message: string;
  children?: ReactNode;
}) {
  const href = `https://wa.me/${appConfig.whatsappNumber}?text=${encodeURIComponent(message)}`;
  return <TutorialAction href={href} external>{children}</TutorialAction>;
}

export function DocumentLink({ title, href, description }: {
  title: string;
  href: string;
  description: string;
}) {
  return (
    <li className={styles.document}>
      <a href={href}>{title} <span aria-hidden="true">→</span></a>
      <p>{description}</p>
    </li>
  );
}
