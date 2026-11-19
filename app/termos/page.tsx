import { ContentSection, MarketingPage, Note, Prose } from "@/src/components/marketing/content-page";
import { appConfig } from "@/src/lib/app-config";
import { createPageMetadata } from "@/src/lib/seo";

export const metadata = createPageMetadata({
  title: "Termos de uso",
  description: "Termos de uso da MonitorIA.cam sobre contratação, instalação, limites da análise visual, responsabilidades, disponibilidade e propriedade intelectual.",
  path: "/termos",
});

export default function TermosPage() {
  return (
    <MarketingPage
      eyebrow="Termos de uso"
      title="Condições gerais para utilização da MonitorIA.cam."
      lead="Última atualização: 18 de novembro de 2026. Ao contratar ou utilizar o serviço, a organização declara ter lido e aceito estes termos e as condições comerciais aplicáveis."
    >
      <ContentSection label="Termos" title="Regras gerais do serviço.">
        <Prose>
          <h2>1. Identificação do fornecedor</h2>
          <p>A MonitorIA.cam é fornecido por {appConfig.legal.legalName}, nome fantasia {appConfig.legal.tradeName}, CNPJ {appConfig.legal.taxId}, com endereço em {appConfig.legal.address}. O representante legal é {appConfig.legal.legalRepresentative.name}, {appConfig.legal.legalRepresentative.role}. O contato institucional é <a href={`mailto:${appConfig.legal.legalEmail}`}>{appConfig.legal.legalEmail}</a> ou <a href={appConfig.legal.institutionalPhoneHref}>{appConfig.legal.institutionalPhone}</a>.</p>

          <h2>2. Serviço</h2>
          <p>A MonitorIA.cam oferece uma camada de análise e pesquisa sobre câmeras compatíveis. O serviço pode incluir Agent local, painel, análise visual, armazenamento de metadados, relatórios e assistente.</p>

          <h2>3. Não substituição da segurança</h2>
          <p>A MonitorIA.cam não substitui DVR, NVR, alarmes, vigilância humana, controle de acesso, procedimentos de emergência ou avaliação profissional de segurança.</p>

          <h2>4. Limites da inteligência artificial</h2>
          <p>Resultados podem conter omissões, erros ou interpretações incompletas. Iluminação, enquadramento, resolução, obstruções, movimento e qualidade do equipamento afetam a análise. Decisões relevantes devem considerar a gravação original e outras evidências.</p>

          <h2>5. Uso proibido</h2>
          <p>É proibido utilizar o serviço para atividades ilegais, perseguição, discriminação, identificação biométrica não autorizada, invasão de sistemas, violação de direitos ou monitoramento sem base legal.</p>

          <h2>6. Obrigações do cliente</h2>
          <p>O cliente é responsável pelas câmeras, rede, energia, computador do Agent, credenciais, avisos de monitoramento, bases legais, usuários autorizados e legitimidade das instruções fornecidas ao sistema.</p>

          <h2>7. Conta e acesso</h2>
          <p>Credenciais de acesso são pessoais e devem ser protegidas. O cliente deve comunicar uso indevido, manter usuários atualizados e remover acessos que não sejam mais necessários.</p>

          <h2>8. Planos, limites e pagamento</h2>
          <p>Valores, quantidade de locais, câmeras, eventos, modos, retenção, suporte e serviços de implantação serão definidos na proposta ou contratação vigente.</p>

          <h2>9. Disponibilidade</h2>
          <p>Buscamos manter o serviço disponível, mas podem ocorrer manutenções, falhas de internet, indisponibilidade de fornecedores, incompatibilidades de equipamento ou interrupções fora do nosso controle.</p>

          <h2>10. Propriedade intelectual</h2>
          <p>O software, marca, interface, documentação, modelos de dados e componentes da MonitorIA.cam pertencem à BigCorps ou a seus licenciadores. O cliente mantém os direitos sobre os dados e conteúdos que legitimamente fornece.</p>

          <h2>11. Suspensão e encerramento</h2>
          <p>O acesso pode ser suspenso por inadimplência, risco de segurança, abuso, violação destes termos ou exigência legal. Após mais de 30 dias do término da cobertura paga, sem renovação ou cobertura válida, imagens e vídeos preservados na nuvem podem ser eliminados, mantendo-se os metadados leves pelos prazos contratados. O tratamento dos dados após encerramento seguirá a <a href="/retencao">política de retenção</a>, a política de privacidade e as condições contratadas.</p>

          <h2>12. Alterações</h2>
          <p>Os termos podem ser atualizados para refletir mudanças no serviço ou na legislação. Mudanças relevantes poderão ser comunicadas pelos canais cadastrados.</p>

          <h2>13. Legislação e foro</h2>
          <p>Estes termos são regidos pela legislação brasileira. Fica eleito o {appConfig.legal.jurisdiction}, observadas as regras legais de competência aplicáveis.</p>

          <Note>Propostas, pedidos, planos e contratos específicos podem complementar estes termos quanto a preço, SLA, implantação, suporte, limites e cancelamento.</Note>
        </Prose>
      </ContentSection>
    </MarketingPage>
  );
}
