/** Experimental evidence-only Portuguese projection. Never infers actions from mere object presence. */
export function interpretPilot(input) {
  const confirmed = (input.facts ?? []).filter(f=>Number.isFinite(f.confidence)&&f.confidence>=0.6&&Number.isInteger(f.windowsWithSupport)&&f.windowsWithSupport>=2);
  const uncertain = (input.facts ?? []).filter(f=>!confirmed.includes(f));
  const person=confirmed.find(f=>f.type==="person_present"&&f.observedClass==="person");
  const vehicle=confirmed.find(f=>f.type==="vehicle_present"&&["car","truck","bus","motorcycle","bicycle"].includes(f.observedClass));
  const count=n=>Number.isInteger(n)&&n>0?n:null;
  const people=person?count(input.people_peak):null, vehicles=vehicle?count(input.vehicles_peak):null;
  const sentences=[],observations=[];
  let headline="Acontecimento sem conclusão visual";
  if(input.test_status!=="observed") {
    const summary=input.test_status==="deadline"?"A análise não foi concluída dentro do prazo.":input.test_status==="inconclusive"?"Não havia evidência visual suficiente para concluir o que aconteceu.": "A análise ainda não foi concluída.";
    return {version:"pilot-pt-BR-1",headline,summary,observations,uncertain,requiresReview:true,primaryEventType:null};
  }
  if(person) {
    headline="Presença de pessoas no ambiente";
    const description=people===null?"Foi identificada presença de pessoas durante o período.":people===1?"Uma pessoa foi identificada nos quadros analisados.":"Foram identificadas até "+people+" pessoas ao mesmo tempo.";
    sentences.push(description);
    observations.push({type:"person_present",description,confidence:person.confidence});
  }
  if(vehicle) {
    headline=person?"Pessoas e veículos no ambiente":"Presença de veículos";
    const description=vehicles===null?"Também há evidência de presença de veículos.".replace(person?"":"Também ",""):vehicles===1?"Foi identificado um veículo nos quadros analisados.":"Foram identificados até "+vehicles+" veículos ao mesmo tempo.";
    sentences.push(description);
    observations.push({type:"vehicle_present",description,confidence:vehicle.confidence});
  }
  const labels={chair:"cadeira",laptop:"notebook",keyboard:"teclado",tv:"tela",dining_table:"mesa",bottle:"garrafa",cup:"copo",backpack:"mochila",handbag:"bolsa",suitcase:"mala",cell_phone:"celular",umbrella:"guarda-chuva",bench:"banco",potted_plant:"planta"};
  const objects=confirmed.filter(f=>f.type==="other"&&f.ruleCode==="presence"&&Object.hasOwn(labels,f.observedClass));
  const objectNames=[...new Set(objects.map(f=>labels[f.observedClass]))];
  if(objectNames.length) {
    const list=new Intl.ListFormat("pt-BR",{style:"long",type:"conjunction"}).format(objectNames);
    sentences.push((sentences.length?"Também foram":"Foram")+" reconhecidos os seguintes objetos: "+list+".");
    if(!person&&!vehicle)headline="Objetos identificados no ambiente";
    observations.push(...objects.map(f=>({type:"other",description:"Presença de "+labels[f.observedClass]+" observada nos quadros.",confidence:f.confidence})));
  }
  const temporal = input.temporal;
  const actions = {
    person_entered: ["Entrada de pessoa", "Uma pessoa cruzou a linha calibrada no sentido de entrada."],
    person_exited: ["Saída de pessoa", "Uma pessoa cruzou a linha calibrada no sentido de saída."],
    vehicle_entered: ["Entrada de veículo", "Um veículo cruzou a linha calibrada no sentido de entrada."],
    vehicle_exited: ["Saída de veículo", "Um veículo cruzou a linha calibrada no sentido de saída."],
    dwell: ["Permanência na área", "Houve permanência na área durante o trecho observado."],
    occupancy: ["Ocupação da área", "O limite configurado de ocupação foi atingido no trecho observado."],
    possible_queue: ["Possível fila", "Houve um agrupamento persistente na área de possível fila."],
    restricted_presence: ["Presença em área restrita", "Houve presença observada na área restrita."],
    object_moved: ["Deslocamento de objeto", "Um objeto apresentou deslocamento em amostras sucessivas."],
    person_moved: ["Deslocamento de pessoa", "Uma pessoa se deslocou no campo de visão."],
  };
  let primary = null;
  if(temporal?.schemaVersion==="monitoria-hybrid-temporal/1") {
    const descriptions = new Set();
    for (const support of temporal.observations) {
      const fact = input.facts?.[support.factIndex];
      if (!fact || !(fact.confidence>=.6)) continue;
      const key = fact.type==="other" && fact.ruleCode==="visual_change" ? "person_moved" :
        fact.type==="other" || fact.ruleCode==="restricted_presence" ? fact.ruleCode : fact.type;
      if (!Object.hasOwn(actions,key)) continue;
      const [title,description]=actions[key];
      if (!primary) { primary=fact.type; headline=title; }
      if (!descriptions.has(description)) sentences.push(description);
      descriptions.add(description);
      observations.push({type:fact.type,description,confidence:fact.confidence,evidence:support.evidence});
      const at=uncertain.indexOf(fact);
      if(at>=0) uncertain.splice(at,1);
    }
    const colors = {red:"vermelha",orange:"laranja",yellow:"amarela",green:"verde",blue:"azul",
      purple:"roxa",pink:"rosa",black:"preta",white:"branca",gray:"cinza"};
    const clothing = new Set();
    for (const person of temporal.appearance) for (const part of person.clothing) {
      if(Object.hasOwn(colors,part.color)) clothing.add("Foi observada roupa "+colors[part.color]+
        " na parte "+(part.region==="upper"?"superior":"inferior")+".");
    }
    sentences.push(...clothing);
    if(temporal.limitations.includes("coverage_incomplete"))
      sentences.push("Houve lacunas na captura. As observações se limitam aos trechos disponíveis.");
  }
  if(!sentences.length)sentences.push("Há detecções locais, mas nenhuma com suporte suficiente para descrever com segurança.");
  return {version:primary || temporal?.appearance?.length ? "pilot-pt-BR-2" : "pilot-pt-BR-1",headline,summary:sentences.join(" "),observations,uncertain,requiresReview:true,primaryEventType:primary ?? (person?"person_present":vehicle?"vehicle_present":objectNames.length?"other":null)};
}
