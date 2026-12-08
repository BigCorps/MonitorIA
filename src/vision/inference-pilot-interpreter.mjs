/** Experimental evidence-only Portuguese projection. Never infers actions from mere object presence. */
export function interpretPilot(input) {
  const confirmed = (input.facts ?? []).filter(f=>Number.isFinite(f.confidence)&&f.confidence>=0.6&&Number.isInteger(f.windowsWithSupport)&&f.windowsWithSupport>=2);
  const uncertain = (input.facts ?? []).filter(f=>!confirmed.includes(f));
  const person=confirmed.find(f=>f.type==="person_present"&&f.observedClass==="person");
  const vehicle=confirmed.find(f=>f.type==="vehicle_present"&&["car","truck","bus","motorcycle","bicycle"].includes(f.observedClass));
  const count=n=>Number.isInteger(n)&&n>0?n:null;
  const people=person?count(input.people_peak):null, vehicles=vehicle?count(input.vehicles_peak):null;
  const plural=(n,one,many)=>n===1?one:many;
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
    sentences.push("Entre os objetos reconhecidos no ambiente estão "+list+".");
    if(!person&&!vehicle)headline="Objetos identificados no ambiente";
    observations.push(...objects.map(f=>({type:"other",description:"Presença de "+labels[f.observedClass]+" observada nos quadros.",confidence:f.confidence})));
  }
  if(!sentences.length)sentences.push("Há detecções locais, mas nenhuma com suporte suficiente para descrever com segurança.");
  return {version:"pilot-pt-BR-1",headline,summary:sentences.join(" "),observations,uncertain,requiresReview:true,primaryEventType:person?"person_present":vehicle?"vehicle_present":objectNames.length?"other":null};
}
