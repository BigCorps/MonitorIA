import type { Metadata } from "next";
import Link from "next/link";
import {
  CopyFields,
  DocumentLink,
  StructuredData,
  SupportButton,
  TutorialAction,
  TutorialBody,
  TutorialFigure,
  TutorialHeader,
  TutorialNotice,
  TutorialPage,
  TutorialStep,
  type TutorialSection,
} from "@/src/components/help/tutorial";
import styles from "@/src/components/help/tutorial.module.css";
import { appConfig } from "@/src/lib/app-config";
import { helpPath, vmpayKeyTutorial, vmpayTutorial } from "@/src/lib/help/tutorials";
import {
  bigCorpsPublicFields,
  vmpayDocumentBasePath,
  vmpayDocumentSupportPath,
  vmpayDocuments,
  vmpayPurpose,
  vmpaySupport,
  vmpaySupportMessage,
} from "@/src/lib/help/vmpay";
import { absoluteUrl, createPageMetadata } from "@/src/lib/seo";
import termImage from "@/public/ajuda/vmpay/termo-de-responsabilidade.webp";
import customerImage from "@/public/ajuda/vmpay/dados-da-empresa.webp";
import thirdPartyImage from "@/public/ajuda/vmpay/empresa-terceira.webp";

const { title, description, path, updatedAt } = vmpayTutorial;
const pageMetadata = createPageMetadata({ title, description, path });

export const metadata: Metadata = {
  ...pageMetadata,
  openGraph: { ...pageMetadata.openGraph, type: "article", modifiedTime: updatedAt },
};

const breadcrumbs = [
  { label: "Início", path: "/" },
  { label: "Central de ajuda", path: helpPath },
  { label: "Liberação da API do VMpay", path },
];

const sections = {
  requirements: { id: "pre-requisitos", title: "Pré-requisitos" },
  form: { id: "abrir-formulario", title: "Acessar o formulário", step: 1 },
  term: { id: "termo-de-responsabilidade", title: "Aceitar o termo de responsabilidade", step: 2 },
  customer: { id: "dados-da-empresa", title: "Preencher os dados da sua empresa", step: 3 },
  thirdParty: { id: "empresa-terceira", title: "Informar a existência de empresa terceira", step: 4 },
  bigCorps: { id: "dados-da-bigcorps", title: "Preencher os dados da BigCorps", step: 5 },
  submit: { id: "enviar-solicitacao", title: "Enviar a solicitação", step: 6 },
  approval: { id: "prazo-de-aprovacao", title: "Prazo e acompanhamento" },
  configure: { id: "configurar-integracao", title: "Gerar a chave e combinar a configuração", step: 7 },
} satisfies Record<string, TutorialSection>;

const customerFields = [
  { label: "Razão social", description: "Informe o nome empresarial que consta no Cartão CNPJ da empresa cadastrada no VMpay." },
  { label: "CNPJ", description: "Use o CNPJ da empresa titular da conta VMpay para a qual você solicita acesso." },
  { label: "Endereço empresarial", description: "Use o endereço do cadastro da empresa. Informe logradouro, número, complemento, bairro, cidade, UF e CEP conforme os campos apresentados." },
  { label: "Nome e CPF do representante legal", description: "Informe o nome completo e, se solicitado, o CPF de quem tem poderes para assinar pela sua empresa." },
  { label: "E-mail do representante legal", description: "Informe um endereço que o representante acompanhe para receber as instruções de assinatura." },
  { label: "Contato da solicitação", description: "Se houver campos de e-mail ou telefone para acompanhamento, use os dados de quem responderá às pendências." },
];

export default function VmpayTutorialPage() {
  const canonical = absoluteUrl(path);
  return (
    <TutorialPage>
      <article aria-label={title}>
        <StructuredData data={{
          "@context": "https://schema.org",
          "@type": "Article",
          headline: title,
          description,
          mainEntityOfPage: canonical,
          url: canonical,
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
              <TutorialAction href="#abrir-formulario">Começar a solicitação <span aria-hidden="true">↓</span></TutorialAction>
              <TutorialAction href="#dados-da-bigcorps" secondary>Ver dados da BigCorps</TutorialAction>
            </>
          }
        />
        <TutorialBody sections={Object.values(sections)}>
          <TutorialStep section={sections.requirements} tutorialPath={path}>
            <p>A solicitação é feita junto à VMpay, da VM Tecnologia/Nayax, pela empresa que usa o sistema de vendas. Este guia atende operações de varejo e mercados autônomos que desejam conciliar vendas com imagens das câmeras.</p>
            <ul>
              <li>Conta na MonitorIA e conta ativa no VMpay.</li>
              <li>Dados da empresa cadastrada no VMpay.</li>
              <li>Cartão CNPJ e Contrato Social atualizados da sua empresa.</li>
              <li>Disponibilidade do representante legal para assinar o termo.</li>
            </ul>
          </TutorialStep>

          <TutorialStep section={sections.form} tutorialPath={path}>
            <p>Abra a solicitação de acesso à API do VMpay publicada pela Nayax Brasil no Pipefy. Use esse formulário para iniciar um novo pedido.</p>
            <TutorialNotice>
              <p>Use o formulário de solicitação inicial. Links recebidos para corrigir pendências pertencem ao protocolo que já está em análise.</p>
            </TutorialNotice>
            <div className={styles.actions}>
              <TutorialAction href={vmpaySupport.accessRequestForm} external>Abrir formulário oficial de liberação</TutorialAction>
              <TutorialAction href={vmpaySupport.apiKeyGuide} external secondary>Conferir a referência oficial</TutorialAction>
            </div>
          </TutorialStep>

          <TutorialStep section={sections.term} tutorialPath={path}>
            <p>Leia o termo apresentado pela VMpay, confira o escopo da autorização e marque a opção de aceite para prosseguir. Combine a assinatura com o representante legal da sua empresa.</p>
            <TutorialFigure src={termImage}
              alt="Esquema de dois passos: ler as condições do termo e marcar a opção de aceitação no formulário."
              caption="Ilustração da MonitorIA para a etapa de aceite."
            />
          </TutorialStep>

          <TutorialStep section={sections.customer} tutorialPath={path}>
            <p>Preencha os campos apresentados na seção do cliente com os dados da empresa que opera o VMpay. Confira se eles coincidem com o cadastro e os documentos que você vai anexar.</p>
            <dl className={styles.fieldList}>
              {customerFields.map(({ label, description: fieldDescription }) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{fieldDescription}</dd>
                </div>
              ))}
            </dl>
            <CopyFields fields={[
              { label: "Software ou ERP de destino", value: appConfig.productName },
              { label: "Finalidade da integração", value: vmpayPurpose },
            ]} />
            <p>Nos campos de anexos desta seção, envie o <strong>Cartão CNPJ</strong> e o <strong>Contrato Social</strong> atualizados da sua empresa.</p>
            <TutorialFigure src={customerImage}
              alt="Esquema com os dados da empresa titular da conta VMpay, MonitorIA como software de destino e os documentos da empresa cliente."
              caption="Ilustração da MonitorIA para os dados da empresa cliente."
            />
          </TutorialStep>

          <TutorialStep section={sections.thirdParty} tutorialPath={path}>
            <p>Na pergunta sobre a existência de uma empresa terceira responsável pela integração, selecione <strong>Sim</strong>. A BigCorps é a empresa responsável pela plataforma MonitorIA. Use a seção que se abre para preencher os dados dela.</p>
            <TutorialFigure src={thirdPartyImage}
              alt="Esquema indicando a resposta Sim para a empresa terceira e a BigCorps como responsável pela plataforma MonitorIA."
              caption="Ilustração da MonitorIA para a indicação da empresa terceira."
            />
          </TutorialStep>

          <TutorialStep section={sections.bigCorps} tutorialPath={path}>
            <p>Use os dados empresariais abaixo na seção da empresa terceira. Para os dados do representante legal da BigCorps, solicite pelo <Link className={styles.textLink} href={vmpayDocumentSupportPath}>suporte no painel</Link> apenas o que o formulário exigir.</p>
            <CopyFields fields={bigCorpsPublicFields} copyAll />
            <TutorialNotice>
              <p>A grafia da razão social no Cartão CNPJ recebido difere da registrada no Contrato Social. Confirme com o suporte qual grafia e qual versão do comprovante usar antes de enviar.</p>
            </TutorialNotice>
            <ul className={styles.documents} aria-label="Documentos empresariais da BigCorps">
              {vmpayDocuments.map(({ id, title: documentTitle }) => (
                <DocumentLink
                  key={id}
                  title={`Acessar ${documentTitle}`}
                  href={`${vmpayDocumentBasePath}/${id}`}
                  description="Download do PDF original para clientes autenticados."
                />
              ))}
            </ul>
          </TutorialStep>

          <TutorialStep section={sections.submit} tutorialPath={path}>
            <ol>
              <li>Confira os dados da sua empresa e da BigCorps nas respectivas seções.</li>
              <li>Verifique se os documentos estão legíveis, atualizados e anexados à empresa correspondente.</li>
              <li>Envie o formulário e guarde o protocolo ou o e-mail de confirmação, se recebido.</li>
            </ol>
            <p>A VMpay poderá enviar o termo de responsabilidade depois, para assinatura digital. Peça ao representante legal que acompanhe a caixa de entrada e veja se há pendências no e-mail de acompanhamento.</p>
          </TutorialStep>

          <TutorialStep section={sections.approval} tutorialPath={path}>
            <p>A análise e o prazo são definidos pela VMpay. Para saber a previsão para o seu pedido, acompanhe o protocolo na comunicação recebida da equipe de integrações da Nayax Brasil ou acesse a central de atendimento da VM Tecnologia.</p>
            <TutorialAction href={vmpaySupport.helpCenter} external secondary>Ver atendimento da VM Tecnologia</TutorialAction>
          </TutorialStep>

          <TutorialStep section={sections.configure} tutorialPath={path}>
            <p>Após a autorização, entre no VMpay com o perfil de administrador habilitado e acesse Configurações → Chaves de Operador. Inicie o cadastro de uma chave e siga o guia abaixo. Use <strong>MonitorIA</strong> para identificar a chave e guarde-a em local seguro.</p>
            <div className={styles.actions}>
              <TutorialAction href={vmpayKeyTutorial.path} secondary>Ver como gerar a chave de API no VMpay</TutorialAction>
            </div>
            <TutorialNotice>
              <strong>Configuração acompanhada pelo suporte</strong>
              <p>Quando o cadastro estiver liberado para sua organização, abra Integrações → Conectar VMpay no dashboard da MonitorIA e salve a chave no campo protegido. Se a opção não aparecer, solicite a liberação à equipe. A leitura de vendas depende da validação da API e das máquinas. Nunca compartilhe a chave por WhatsApp, e-mail ou em canais públicos.</p>
            </TutorialNotice>
            <SupportButton message={vmpaySupportMessage} />
          </TutorialStep>
        </TutorialBody>
      </article>
    </TutorialPage>
  );
}
