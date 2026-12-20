import type { ReactNode } from "react";
import { CopyFields, TutorialAction, TutorialNotice } from "@/src/components/help/tutorial";
import styles from "@/src/components/help/tutorial.module.css";
import { vmpayTutorial, type IntegrationTutorial } from "@/src/lib/help/tutorials";
import { vmpaySupport } from "@/src/lib/help/vmpay";

type Step = { id: string; title: string; content: ReactNode };

const evaluationPath = "/dashboard/integrations#solicitar-integracao";
const fileDiagnosticPath = "/dashboard/integrations#integracao-arquivo-vendas";

function RequestEvaluation({ provider, children }: { provider: string; children: ReactNode }) {
  return (
    <>
      <p>Entre no painel da MonitorIA e abra <strong>Integrações</strong>. Em <strong>Conte qual sistema sua operação já utiliza</strong>, marque <strong>Outro sistema</strong> e escreva <strong>{provider}</strong> no campo <strong>Se marcou “Outro”, qual sistema?</strong></p>
      <p>{children}</p>
      <p>Selecione o que quer cruzar com as câmeras, envie em <strong>Solicitar avaliação</strong> e guarde o protocolo para acompanhar o pedido.</p>
      <TutorialAction href={evaluationPath}>Solicitar avaliação no painel</TutorialAction>
    </>
  );
}

function CheckPdvSales() {
  return (
    <>
      <ol>
        <li>No painel da MonitorIA, abra <strong>Monitoramento</strong> e selecione <strong>Vendas</strong>. Confira o local, a câmera e o período.</li>
        <li>Abra uma venda recente do caixa em teste. Compare horário, terminal e itens com o cupom. Confira as quantidades e os cancelamentos quando estiverem disponíveis.</li>
        <li>Abra a gravação e confira se ela corresponde à venda e ao caixa. O registro da venda pode aparecer antes do vídeo ou da conclusão da análise.</li>
      </ol>
      <p>Uma divergência de quantidade é um sinal para revisar o cupom e a gravação. Se a evidência estiver incompleta, aguarde a conferência ou peça ajuda à equipe.</p>
      <TutorialAction href="/dashboard/events">Abrir Monitoramento</TutorialAction>
    </>
  );
}

export const procedures: Record<IntegrationTutorial["slug"], readonly [Step, ...Step[]]> = {
  "integracao-pdv-legal": [
    {
      id: "preparar-filial",
      title: "Prepare a filial e os terminais",
      content: (
        <>
          <p>Com um administrador da sua organização, confirme com a equipe da MonitorIA quais filiais podem ser conectadas. Separe o código de cada loja no PDV Legal, os terminais em uso e a câmera que cobre cada caixa.</p>
          <p>Para a API oficial, obtenha com o PDV Legal o <strong>Token API da filial</strong>. Mantenha a credencial guardada para uso no painel autenticado. Se a filial já estiver conectada, avance para a conferência das vendas.</p>
        </>
      ),
    },
    {
      id: "vincular-caixas",
      title: "Vincule cada terminal à área da câmera",
      content: (
        <>
          <p>Em <strong>Câmeras</strong>, abra a câmera do caixa e confirme que está conectada. No <strong>perfil inteligente</strong>, aprove uma zona de serviço que cubra a área onde os produtos são registrados.</p>
          <p>Quando a seção <strong>Conferência de produtos</strong> estiver disponível, selecione a filial, o <strong>Terminal do caixa</strong> e a <strong>Área de conferência</strong>, depois use <strong>Salvar configuração</strong>. Em uma câmera com dois caixas, mantenha uma zona por terminal. Se a seção estiver indisponível, confirme o vínculo com o suporte.</p>
          <TutorialAction href="/dashboard/cameras" secondary>Abrir Câmeras</TutorialAction>
        </>
      ),
    },
    {
      id: "validar-api-oficial",
      title: "Valide a API oficial da filial",
      content: (
        <>
          <ol>
            <li>Abra <strong>Integrações</strong> no painel autenticado. Em <strong>Integração por filial</strong>, selecione <strong>Local e filial</strong> e confirme que corresponde à loja autorizada.</li>
            <li>Preencha somente ali o <strong>Token API da filial</strong> e clique em <strong>Validar e salvar filial</strong>. A validação por filial procura pelo menos uma venda nas últimas 24 horas em cada terminal autorizado.</li>
            <li>Se a equipe orientar o uso do cartão <strong>PDV Legal</strong> para uma filial já configurada, siga aquele fluxo com a opção <strong>PDV Legal — API oficial</strong>. Peça ajuda caso a filial ainda não esteja listada.</li>
          </ol>
          <TutorialNotice>
            <p>Use a credencial individual da filial. Reserve o WhatsApp e o e-mail para combinar o atendimento. Digite a credencial no formulário autenticado.</p>
          </TutorialNotice>
          <TutorialAction href="/dashboard/integrations">Abrir Integrações</TutorialAction>
        </>
      ),
    },
    {
      id: "conferir-vendas-pdv-legal",
      title: "Confira a primeira venda de cada caixa",
      content: <CheckPdvSales />,
    },
    {
      id: "resolver-pendencias-pdv-legal",
      title: "Identifique o que ficou pendente",
      content: (
        <ul>
          <li><strong>Filial ausente ou credencial recusada:</strong> confirme a liberação com o suporte e revise se o código e a credencial são da mesma filial.</li>
          <li><strong>Validação sem vendas:</strong> confira se cada terminal autorizado registrou uma venda recente e se está vinculado à câmera correta.</li>
          <li><strong>Venda aparece, mas o vídeo está pendente:</strong> confira a câmera e o enquadramento da zona. Informe ao suporte a filial, o caixa, o horário e a referência da venda.</li>
        </ul>
      ),
    },
  ],
  "integracao-syndata": [
    {
      id: "preparar-loja-syndata",
      title: "Prepare a loja, os caixas e o computador",
      content: (
        <>
          <p>Confirme com a equipe da MonitorIA o código da loja na Syndata, os códigos dos terminais que entrarão na integração e a câmera que cobre cada caixa. Identifique também o computador Windows autorizado a consultar o banco local da loja.</p>
          <p>O conector lê as vendas da Syndata em modo somente leitura. A instalação precisa ter acesso à rede local da loja e ficar ligada durante a operação. A equipe combina essa preparação com o responsável pelo sistema.</p>
        </>
      ),
    },
    {
      id: "conectar-computador-syndata",
      title: "Instale e pareie o computador autorizado",
      content: (
        <>
          <p>Se o Windows já estiver pareado com a MonitorIA, informe isso ao suporte para que a equipe confirme se pode usar a instalação existente.</p>
          <p>Quando a instalação assistida estiver liberada no painel, use <strong>Baixar instalador Windows</strong> e <strong>Gerar código de conexão</strong> para parear o computador. Se o cartão de instalação não estiver disponível, peça ao suporte o pacote compatível com a sua loja.</p>
          <TutorialAction href="/dashboard/installer" secondary>Abrir instalação no painel</TutorialAction>
        </>
      ),
    },
    {
      id: "validar-conector-syndata",
      title: "Valide a leitura local e os vínculos",
      content: (
        <>
          <p>A equipe da MonitorIA configura o conector local da Syndata, confirma a leitura de vendas no banco e associa cada terminal à zona do caixa na câmera correspondente. Se dois caixas estiverem na mesma câmera, a equipe confirma uma zona própria para cada balcão.</p>
          <p>As credenciais do banco são configuradas no computador autorizado. Use o atendimento para combinar o acesso seguro com seu responsável técnico. A ativação acontece depois da verificação local e dos vínculos.</p>
        </>
      ),
    },
    {
      id: "conferir-vendas-syndata",
      title: "Confira a primeira venda de cada caixa",
      content: <CheckPdvSales />,
    },
    {
      id: "resolver-pendencias-syndata",
      title: "Verifique a leitura e o vídeo separadamente",
      content: (
        <ul>
          <li><strong>Venda ausente:</strong> confira se o computador pareado está ligado e se o caixa registrou a venda na loja e no período selecionados. A equipe pode verificar a leitura local e a entrega da venda à MonitorIA.</li>
          <li><strong>Venda aparece, mas faltam itens ou vídeo:</strong> compare com o cupom e verifique a câmera do caixa. O recebimento da venda e a disponibilidade do vídeo são verificações distintas.</li>
          <li><strong>Ao pedir ajuda:</strong> informe loja, caixa, horário e referência da venda. Esses dados ajudam a localizar o registro para revisão.</li>
        </ul>
      ),
    },
  ],
  "gerar-chave-api-vmpay": [
    {
      id: "confirmar-liberacao",
      title: "Confirme que a API foi liberada",
      content: (
        <p>Tenha em mãos a confirmação da VM Tecnologia/Nayax para o CNPJ da operação e entre no VMpay com um perfil de administrador. Se o pedido ainda estiver em análise, acompanhe o protocolo do fornecedor ou consulte o <a href={vmpayTutorial.path} className={styles.textLink}>guia de liberação da API do VMpay</a>.</p>
      ),
    },
    {
      id: "gerar-chave",
      title: "Gere a chave de API no VMpay",
      content: (
        <>
          <p>No menu do VMpay, entre em <strong>Configurações → Chaves de Operador</strong>. Clique em <strong>+ Cadastrar</strong>, identifique a chave como <strong>MonitorIA</strong> e salve. Guarde o valor gerado em local seguro. Caso a área de chaves não apareça, confirme a aprovação do pedido com a Nayax.</p>
          <CopyFields fields={[{ label: "Identificação da chave", value: "MonitorIA" }]} />
          <TutorialAction href={vmpaySupport.apiKeyGuide} external>Consultar o passo a passo da VM Tecnologia</TutorialAction>
        </>
      ),
    },
    {
      id: "combinar-configuracao",
      title: "Cadastre a chave na MonitorIA",
      content: (
        <>
          <p>Entre no dashboard da MonitorIA como proprietário ou administrador e abra <strong>Integrações → Conectar VMpay</strong>. Se o cadastro estiver habilitado para sua organização, cole a chave no campo protegido e salve. Caso a opção não apareça, solicite a liberação à equipe informando o CNPJ e as unidades envolvidas.</p>
          <TutorialNotice>
            <p>A chave não será exibida novamente. O cadastro não confirma o funcionamento da API: a equipe ainda precisa validar a leitura e os vínculos das máquinas. Nunca compartilhe a chave por e-mail, WhatsApp ou captura de tela.</p>
          </TutorialNotice>
        </>
      ),
    },
  ],
  "integracao-accesys": [
    {
      id: "identificar-accesys",
      title: "Identifique o produto Accesys usado na loja",
      content: (
        <>
          <p>Anote o nome exato do produto Accesys, a versão ou o plano contratado e em quais unidades ele registra vendas. Informe quantos caixas e câmeras você pretende incluir na avaliação.</p>
          <p>Para cada caixa, identifique a câmera que enxerga a área de registro dos produtos. Se uma câmera cobre dois caixas, descreva como eles aparecem na imagem.</p>
        </>
      ),
    },
    {
      id: "consultar-accesys",
      title: "Confirme como acessar as vendas com o fornecedor",
      content: (
        <>
          <p>Peça ao suporte do Accesys a documentação vigente para o produto e o plano usados. Confirme se existe acesso de leitura para terceiros ou exportação de relatórios, quem pode habilitar o acesso e se ele pode ser limitado às lojas avaliadas.</p>
          <p>Peça também que a Accesys confirme quais credenciais serão necessárias para a MonitorIA (por exemplo, API-Key, API-Secret, X-Partner-Key) e o identificador do mercado, sem enviar essas chaves na solicitação de avaliação. Verifique se o meio oferecido identifica cada venda, a loja, o caixa, o horário, os itens e as quantidades. Pergunte como estornos e cancelamentos aparecem no retorno.</p>
        </>
      ),
    },
    {
      id: "avaliar-accesys",
      title: "Solicite a avaliação na MonitorIA",
      content: (
        <RequestEvaluation provider="Accesys">
          Informe a versão ou o plano, as lojas e câmeras envolvidas e coloque o contato oficial ou o link da documentação no campo de suporte do fornecedor. Em <strong>Explique rapidamente o cenário</strong>, descreva o acesso oferecido e como os caixas se relacionam com as câmeras.
        </RequestEvaluation>
      ),
    },
    {
      id: "acompanhar-accesys",
      title: "Acompanhe a configuração com a equipe",
      content: (
        <p>A MonitorIA avalia a compatibilidade com base no produto e no acesso informados. Use o protocolo para combinar a configuração e o teste de uma loja. Caso o fornecedor peça uma credencial, aguarde a orientação de entrega segura da MonitorIA.</p>
      ),
    },
  ],
  "liberacao-api-touchpay": [
    {
      id: "identificar-conta-touchpay",
      title: "Identifique a conta Touchpay que será integrada",
      content: (
        <p>Separe a razão social e o CNPJ da empresa titular da conta, as unidades e terminais que você quer incluir e o contato de quem pode autorizar a liberação. Tenha em mãos o acesso ao canal oficial de atendimento do contrato.</p>
      ),
    },
    {
      id: "solicitar-api-touchpay",
      title: "Solicite o acesso de leitura ao Touchpay",
      content: (
        <>
          <p>Abra o pedido no canal oficial de atendimento do Touchpay que consta no seu contrato ou painel. Peça o procedimento vigente para liberar a API a uma empresa terceira e confirme quais permissões cobrem vendas, itens e cancelamentos.</p>
          <CopyFields fields={[{
            label: "Mensagem para o fornecedor",
            value: "Gostaria de solicitar a liberação de acesso de leitura à API do Touchpay para avaliar a conciliação de vendas e cancelamentos com a MonitorIA. Podem informar os pré-requisitos, a documentação vigente, como limitar o acesso às nossas unidades e como revogá-lo?",
          }]} />
          <p>Se a AMLabs disponibilizar o formulário de gestão de contratos, confirme com ela se a categoria para integração com terceiros se aplica ao seu pedido. O procedimento pode exigir assinatura de representantes e testemunhas; confirme os requisitos antes de coletar dados. Antes de enviar documentos, confira o destinatário e os requisitos informados pelo Touchpay. Guarde o protocolo, a documentação e a indicação do escopo liberado.</p>
        </>
      ),
    },
    {
      id: "avaliar-touchpay",
      title: "Encaminhe o retorno para a MonitorIA",
      content: (
        <RequestEvaluation provider="Touchpay">
          Informe as unidades autorizadas, a situação do pedido de API e o canal oficial de contato. Em <strong>Explique rapidamente o cenário</strong>, inclua o protocolo e a descrição das permissões, sem reproduzir segredos de acesso.
        </RequestEvaluation>
      ),
    },
    {
      id: "combinar-touchpay",
      title: "Combine o próximo passo após a liberação",
      content: (
        <p>A aprovação do fornecedor permite que a MonitorIA avalie o acesso. A equipe confirma o fluxo compatível e orienta a entrega segura de credenciais, se for necessária. Para o acesso já emitido, guarde também o processo de revogação informado pelo Touchpay.</p>
      ),
    },
  ],
  "integracao-mercatus": [
    {
      id: "identificar-mercatus",
      title: "Confirme o produto Mercatus e as unidades",
      content: (
        <p>Anote o nome completo do produto ou módulo Mercatus usado no caixa, a versão ou plano e as lojas atendidas. Para o primeiro teste, indique a loja, o terminal e a câmera que cobre a área de registro dos itens.</p>
      ),
    },
    {
      id: "consultar-relatorios-mercatus",
      title: "Confirme as opções de acesso com o fornecedor",
      content: (
        <>
          <p>Peça à equipe do Mercatus a forma de consulta ou exportação disponível para seu produto. Confirme se o relatório identifica uma venda e seus itens, data e hora, situação do pagamento, filial e terminal. Pergunte como é possível reconhecer itens cancelados ou devolvidos.</p>
          <p>Se a eQuattro liberar API, confirme com ela os dados necessários (chave de acesso, identificador da empresa, subdomínio e código da unidade). Em versões que oferecem o Placar de Vendas, consulte o filtro de unidades para localizar o código do mercado. Não envie a chave no formulário de avaliação. Se o fornecedor oferecer arquivo, peça uma amostra estruturada com cabeçalhos. Preserve os identificadores da venda e dos itens na amostra e retire dados pessoais dos consumidores.</p>
        </>
      ),
    },
    {
      id: "avaliar-mercatus",
      title: "Envie o cenário para avaliação da MonitorIA",
      content: (
        <RequestEvaluation provider="Mercatus">
          Preencha o nome do módulo, as unidades, a quantidade de câmeras e o contato ou a documentação do fornecedor. Informe no cenário se a fonte oferecida é acesso de leitura ou arquivo e quais campos estão disponíveis.
        </RequestEvaluation>
      ),
    },
    {
      id: "conferir-amostra-mercatus",
      title: "Diagnostique uma amostra de vendas, se disponível",
      content: (
        <>
          <p>Um administrador ou proprietário da conta pode usar <strong>Integração por arquivo de vendas</strong> para analisar um CSV ou Excel (.xlsx) de até 750 KB. A análise ajuda a identificar os campos disponíveis. A equipe usa o resultado para avaliar como vincular o Mercatus às câmeras.</p>
          <TutorialAction href={fileDiagnosticPath} secondary>Abrir diagnóstico de arquivo</TutorialAction>
        </>
      ),
    },
  ],
  "exportar-vendas-onii": [
    {
      id: "exportar-relatorio-onii",
      title: "Exporte uma amostra do Onii",
      content: (
        <>
          <p>Entre no painel da sua operação Onii e abra a área <strong>Transações</strong>. Filtre a unidade e o período, atualize a lista e use <strong>Salvar</strong> (ou a opção de exportação da sua versão). Prefira o relatório de <strong>transações com itens</strong>, quando disponível. Inclua vendas concluídas e exemplos de cancelamentos ou recusas, quando houver, para a MonitorIA poder conferir os status.</p>
          <p>Use CSV ou Excel (.xlsx). Para o diagnóstico, prepare um arquivo de até 750 KB, com cabeçalhos e uma única tabela. Retire nomes, CPF, e-mails, telefones e dados de cartões dos consumidores.</p>
        </>
      ),
    },
    {
      id: "conferir-colunas-onii",
      title: "Confira os campos antes de enviar",
      content: (
        <>
          <ul>
            <li><strong>Identificação:</strong> preserve o ID da transação, a loja e o terminal quando houver mais de um caixa.</li>
            <li><strong>Horário:</strong> preserve a coluna <strong>Data / Hora (GMT -3)</strong> e confirme com o Onii quando esse horário é registrado. A hora da transação pode precisar de validação antes de ser usada como hora de conclusão da venda.</li>
            <li><strong>Itens:</strong> mantenha o nome, o código ou código de barras e a quantidade de cada item, se o relatório incluir esse detalhe. Uma transação pode ocupar várias linhas.</li>
            <li><strong>Situação:</strong> preserve o <strong>Status</strong> e os indicadores de cancelamento ou estorno. O campo <strong>Total Pago</strong> pode estar preenchido mesmo em transações canceladas ou recusadas.</li>
          </ul>
          <p>Se a exportação tiver apenas totais por transação, peça ao Onii o detalhamento por produto. A conciliação da quantidade depende dos itens e das respectivas quantidades.</p>
        </>
      ),
    },
    {
      id: "diagnosticar-onii",
      title: "Analise e envie o diagnóstico no painel",
      content: (
        <>
          <ol>
            <li>Como administrador ou proprietário, abra <strong>Integrações</strong> e localize <strong>Integração por arquivo de vendas</strong>.</li>
            <li>Em <strong>Sistema utilizado</strong>, informe <strong>Onii</strong> e selecione o arquivo.</li>
            <li>Clique em <strong>Analisar arquivo</strong> e revise o diagnóstico preliminar. Confira os campos essenciais que estiverem ausentes, ambíguos ou em revisão.</li>
            <li>Use <strong>Enviar diagnóstico para avaliação</strong> e guarde a referência exibida.</li>
          </ol>
          <TutorialAction href={fileDiagnosticPath}>Abrir diagnóstico de vendas no painel</TutorialAction>
        </>
      ),
    },
    {
      id: "aguardar-importacao-onii",
      title: "Acompanhe a liberação da importação",
      content: (
        <>
          <TutorialNotice>
            <strong>O diagnóstico identifica a estrutura do relatório</strong>
            <p>A avaliação registra as colunas identificadas e as pendências. A importação de vendas depende da validação dos horários, dos status e do vínculo de cada loja e terminal com a câmera correspondente.</p>
          </TutorialNotice>
          <p>Acompanhe a solicitação no painel. A área <strong>Carregamento diário de vendas</strong> aguarda a validação da integração. Caso a equipe peça outro relatório do Onii, use a referência do primeiro envio para acompanhar a revisão.</p>
        </>
      ),
    },
  ],
};
