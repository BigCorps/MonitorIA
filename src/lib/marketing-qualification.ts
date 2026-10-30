/* Regras comerciais: classificação não comprova compatibilidade real. */
export const questions = [
 {key:"industry",title:"Que lugar você quer acompanhar com a MonitorIA?",options:[["store","Loja ou comércio de rua"],["condo","Condomínio"],["market","Mercado ou supermercado"],["warehouse","Posto, oficina ou depósito"],["multi","Indústria ou empresa com várias unidades"],["restaurant","Restaurante, padaria ou lanchonete"],["security","Empresa de monitoramento ou segurança"],["home","Minha casa"]]},
 {key:"cameras",title:"Quantas câmeras gravam hoje nesse lugar?",options:[["1-3","1 a 3"],["4-9","4 a 9"],["10-30","10 a 30"],["31-150","31 a 150"],["150+","Mais de 150"]]},
 {key:"recording",title:"Como as suas câmeras gravam?",options:[["dvr","Num DVR ou NVR (a caixinha ligada às câmeras)"],["cloud","Na nuvem da marca (Ring, Nest, Blink, Arlo)"],["wifi","Câmeras Wi-Fi que vejo por aplicativo"],["unknown","Não sei"]]},
 {key:"computer",title:"Tem um computador que pode ficar ligado no local, na mesma internet das câmeras?",options:[["windows","Sim, com Windows"],["linux","Sim, com Linux"],["no","Não"],["unknown","Não sei"]]},
 {key:"urgency",title:"Quando foi a última vez que você precisou procurar alguma coisa na gravação?",options:[["week","Esta semana"],["month","Este mês"],["older","Faz mais tempo"],["never","Nunca precisei"]]},
 {key:"goal",title:"O que você mais quer conseguir encontrar?",options:[["after_hours","O que aconteceu depois de fechar"],["deliveries","Entregas e movimento de estoque"],["request","Pedidos de imagem de cliente, morador ou polícia"],["checkout","Atendimento e caixa"],["gate","Portão ou porta aberta"],["health","Saber se as câmeras estão gravando"]]},
 {key:"decision",title:"Quem decide essa contratação?",options:[["me","Eu"],["partner","Eu e meu sócio"],["council","Síndico com conselho ou assembleia"],["management","Diretoria ou gerência"]]},
] as const;
export type AnswerKey=typeof questions[number]["key"];
export type Answers=Record<AnswerKey,string>;
export type Grade="hot"|"vip"|"warm"|"review";
export type NextAction="trial"|"vip"|"technical";
export function isValidAnswers(value:unknown):value is Answers{
 if(!value||typeof value!=="object"||Array.isArray(value))return false;
 const a=value as Record<string,unknown>;
 return questions.every(q=>q.options.some(option=>option[0]===a[q.key]));
}
export function classifyLead(a:Answers):{grade:Grade;next:NextAction;reason:string;compatibility:"likely"|"needs_review"}{
 const vip=["10-30","31-150","150+"].includes(a.cameras)||["multi","security"].includes(a.industry);
 const cloud=a.recording==="cloud";
 const needsSetup=a.computer==="no"||a.computer==="unknown";
 const needsReview=cloud||needsSetup||a.recording==="unknown";
 if(needsReview)return{grade:"review",next:"technical",compatibility:"needs_review",
 reason:cloud?"Câmeras limitadas à nuvem da marca precisam de avaliação de compatibilidade.":needsSetup?"Precisamos confirmar ou providenciar um computador compatível no local.":"Precisamos confirmar como a câmera disponibiliza o vídeo."};
 if(vip)return{grade:"vip",next:"vip",compatibility:"likely",reason:"Pelo porte da operação, recomendamos uma avaliação assistida para a MonitorIA VIP."};
 if(a.cameras==="4-9"&&["week","month"].includes(a.urgency))
 return{grade:"hot",next:"trial",compatibility:"likely",reason:"Seu cenário indica um bom ponto de partida para o teste grátis da MonitorIA."};
 return{grade:"warm",next:"trial",compatibility:"likely",reason:"Seu cenário pode ser adequado ao teste grátis, após confirmar a fonte de vídeo e o computador."};
}
export function qualificationMessage(grade:Grade){
 return grade==="vip"?"Sua operação merece uma demonstração acompanhada.":grade==="review"?"Vamos confirmar alguns detalhes antes da instalação.":"Você já pode conhecer o teste grátis da MonitorIA.";
}
