/** Isolated, evidence-only projection; never persists or dispatches external AI. */
export function projectPilot(input) {
  const facts=Array.isArray(input.facts)?input.facts:[];
  const temporal=input.temporal?.schemaVersion==="monitoria-hybrid-temporal/1"?input.temporal:null;
  const finite=v=>typeof v==="number"&&Number.isFinite(v)&&v>=0&&v<=1;
  const strong=f=>finite(f?.confidence)&&f.confidence>=.6&&Number.isInteger(f.windowsWithSupport)&&f.windowsWithSupport>=2;
  const observed=input.test_status==="observed";
  const supported=observed?facts.filter(strong):[];
  const peopleFact=supported.find(f=>f.type==="person_present"&&f.observedClass==="person");
  const vehicleClasses=["car","truck","bus","motorcycle","bicycle"];
  const vehicleFact=supported.find(f=>f.type==="vehicle_present"&&vehicleClasses.includes(f.observedClass));
  const peak=v=>Number.isInteger(v)&&v>0&&v<=80?v:null;
  const peoplePeak=peopleFact?peak(input.people_peak):null,vehiclePeak=vehicleFact?peak(input.vehicles_peak):null;
  const objectLabels={chair:"cadeira",laptop:"notebook",keyboard:"teclado",tv:"tela",dining_table:"mesa",bottle:"garrafa",cup:"copo",backpack:"mochila",handbag:"bolsa",suitcase:"mala",cell_phone:"celular",umbrella:"guarda-chuva",bench:"banco",potted_plant:"planta"};
  const colors={red:"vermelha",orange:"laranja",yellow:"amarela",green:"verde",blue:"azul",purple:"roxa",pink:"rosa",black:"preta",white:"branca",gray:"cinza"};
  const gaps=Array.isArray(input.coverage?.gaps)?input.coverage.gaps:[];
  const calibration=Array.isArray(input.calibration)?input.calibration:[];
  const needsCalibration=!Array.isArray(input.calibration)||calibration.some(x=>x.endsWith("_review")||x==="profile_missing"||x==="ignore_zone");
  const offset=f=>{const start=Date.parse(input.started_at??""), at=Date.parse(f.firstObservedAt??"");return Number.isFinite(start)&&Number.isFinite(at)?Math.max(0,Math.round((at-start)/1000)):0;};
  const observations=[], objects=[], people=[], reasons=[], tags=[];
  const add=(f,type,description,zoneIds=[])=>observations.push({type,offsetSeconds:offset(f),description,zoneIds,confidence:f.confidence});
  const sentences=[], actions=[];
  let headline="Acontecimento sem conclusão visual", primary="other";
  if(observed&&peopleFact){
    headline="Pessoas no ambiente";primary="person_present";
    const desc=peoplePeak===1?"Uma pessoa foi identificada nos trechos analisados.":peoplePeak?`Foram identificadas até ${peoplePeak} pessoas ao mesmo tempo.`:"Foi identificada presença de pessoas nos trechos analisados.";
    sentences.push(desc);add(peopleFact,"person_present",desc);tags.push("pessoas");
  }
  if(observed&&vehicleFact){
    if(!peopleFact){headline="Presença de veículos";primary="vehicle_present";}
    const desc=vehiclePeak===1?"Foi identificado um veículo.":vehiclePeak?`Foram identificados até ${vehiclePeak} veículos ao mesmo tempo.`:"Foi identificada presença de veículos.";
    sentences.push(desc);add(vehicleFact,"vehicle_present",desc);tags.push("veículos");
  }
  const objectsByClass=new Map();
  for(const f of supported) if(f.ruleCode==="presence"&&f.type==="other"&&Object.hasOwn(objectLabels,f.observedClass)) {
    const prev=objectsByClass.get(f.observedClass);if(!prev||prev.confidence<f.confidence)objectsByClass.set(f.observedClass,f);
  }
  const actionDefs={
    person_entered:["Entrada de pessoa","Foi observada uma entrada no sentido de entrada configurado."],
    person_exited:["Saída de pessoa","Foi observada uma saída no sentido de saída configurado."],
    vehicle_entered:["Entrada de veículo","Foi observada a entrada de um veículo."],
    vehicle_exited:["Saída de veículo","Foi observada a saída de um veículo."],
    dwell:["Permanência na área","Foi observada permanência na área monitorada."],
    occupancy:["Ocupação da área","A área atingiu o limite de ocupação configurado."],
    possible_queue:["Possível fila","Foi observado um agrupamento persistente na área de fila."],
    restricted_presence:["Presença em área restrita","Foi observada presença na área restrita."],
    object_moved:["Movimentação de objeto","Foi observado deslocamento de um objeto."],
    person_moved:["Movimentação de pessoas","Houve deslocamento de pessoas nos trechos observados."]
  };
  const usedActions=new Set();
  if(observed&&temporal){
    for(const support of temporal.observations){
      const f=facts[support.factIndex];if(!finite(f?.confidence)||f.confidence<.6||!Array.isArray(support.evidence))continue;
      const isVisual=f.ruleCode==="visual_change"&&support.evidence.length===3;
      const isLine=f.ruleCode==="line_crossing"&&["person_entered","person_exited","vehicle_entered","vehicle_exited"].includes(f.type);
      const isZone=["dwell","occupancy","possible_queue","restricted_presence"].includes(f.ruleCode);
      let key=null;
      if(isVisual&&f.type==="other"&&f.observedClass==="person")key="person_moved";
      if(isVisual&&f.type==="object_moved"&&f.observedClass!=="person")key="object_moved";
      if(!needsCalibration&&f.ruleId&&support.evidence.length>=2){if(isLine)key=f.type;if(isZone)key=f.ruleCode;}
      if(!key||usedActions.has(key))continue;
      usedActions.add(key);
      const [title,desc]=actionDefs[key];
      const type=key==="person_moved"||["dwell","occupancy","possible_queue"].includes(key)?"other":key==="restricted_presence"?"zone_intrusion":key;
      const zones=isZone&&typeof f.ruleId==="string"&&/^[0-9a-f-]{36}$/i.test(f.ruleId)?[f.ruleId]:[];
      add(f,type,desc,zones);actions.push({title,desc,type,priority:key==="restricted_presence"?0:isLine?1:key==="object_moved"?2:isZone?3:4});
      if(key==="object_moved"&&Object.hasOwn(objectLabels,f.observedClass))objectsByClass.set(f.observedClass,f);
    }
  }
  actions.sort((a,b)=>a.priority-b.priority);
  if(actions.length){headline=actions[0].title;primary=actions[0].type==="other"&&peopleFact?"person_present":actions[0].type;sentences.unshift(actions[0].desc);for(const a of actions.slice(1))sentences.push(a.desc);}
  for(const [cls,f] of objectsByClass){objects.push({localTrackId:null,label:objectLabels[cls],color:null,state:f.type==="object_moved"?"moved":"present",zoneIds:[],confidence:f.confidence});}
  if(objects.length){const list=new Intl.ListFormat("pt-BR",{style:"long",type:"conjunction"}).format(objects.map(o=>o.label));sentences.push("Entre os objetos detectados estão "+list+".");if(!peopleFact&&!vehicleFact&&!actions.length)headline="Objetos no ambiente";}
  const seen=new Set(), upper=new Set(), lower=new Set();
  if(observed&&peopleFact&&temporal)for(const track of temporal.appearance){
    if(seen.has(track.localTrackId))continue;
    seen.add(track.localTrackId);
    const parts={};
    for(const part of track.clothing)if(Object.hasOwn(colors,part.color)&&["upper","lower"].includes(part.region)&&part.fraction>=.72&&part.evidence?.length===3){
      parts[part.region]=part.color;(part.region==="upper"?upper:lower).add(colors[part.color]);
    }
    if(!parts.upper&&!parts.lower)continue;
    people.push({localTrackId:track.localTrackId,role:"unknown",roleConfidence:0,apparentAgeGroup:"unknown",apparentAgeGroupConfidence:0,upperClothingColor:parts.upper??null,lowerClothingColor:parts.lower??null,accessories:[],carrying:[],zoneIds:[],confidence:0,appearance:{upperClothingColor:parts.upper??"unknown",lowerClothingColor:parts.lower??"unknown",upperClothingType:"unknown",lowerClothingType:"unknown",hairColor:"unknown",hairLength:"unknown",facialHair:"unknown",eyewear:"unknown",bodyBuild:"unknown",headwear:"unknown",distinctiveVisibleFeatures:[],visibility:"partial",confidence:0}});
  }
  const formatList=set=>new Intl.ListFormat("pt-BR",{style:"long",type:"conjunction"}).format([...set]);
  if(upper.size||lower.size)sentences.push("As cores estimadas das roupas incluem "+[upper.size?formatList(upper)+" na parte superior":null,lower.size?formatList(lower)+" na parte inferior":null].filter(Boolean).join(" e ")+".");
  if(!observed){sentences.push(input.test_status==="deadline"?"A análise não foi concluída dentro do prazo.":input.test_status==="inconclusive"?"Não havia evidência suficiente para concluir o que aconteceu.":"A análise ainda não foi concluída.");reasons.push("analysis_not_complete");}
  if(!sentences.length){sentences.push("Não há observações com suporte suficiente para descrever o acontecimento.");}
  if(!observations.length&&!objects.length)reasons.push("insufficient_supported_facts");
  if(!temporal)reasons.push("temporal_evidence_missing");
  if(!Array.isArray(input.coverage?.gaps)||gaps.length||temporal?.limitations.includes("coverage_incomplete"))reasons.push("coverage_incomplete");
  if(needsCalibration)reasons.push("calibration_pending");
  if(peopleFact){reasons.push("person_roles_and_specific_actions_unverified");if(people.length>(peoplePeak??0))reasons.push("track_count_not_unique_people");}
  if(vehicleFact)reasons.push("vehicle_identity_unverified");
  if(people.length)reasons.push("clothing_estimates_unverified");
  reasons.push("same_recording_validation_pending");
  if(reasons.includes("coverage_incomplete")&&observed)sentences.push("A captura tem lacunas; não é possível concluir o que ocorreu nos trechos não observados.");
  const confidence=observations.length?Math.min(...observations.map(o=>o.confidence)):objects.length?Math.min(...objects.map(o=>o.confidence)):0;
  const zones=[...new Set(observations.flatMap(o=>o.zoneIds))];
  const event={schemaVersion:"1.5",headline,primaryEventType:primary,summary:sentences.join(" ").slice(0,800),observations,people,vehicles:[],objects,stateObservations:[],sessionSignals:[],entityRelations:[],sceneComplexity:{visiblePersonCount:peoplePeak??0,visibleVehicleCount:vehiclePeak??0,simultaneousActionCount:0,crowdLevel:peoplePeak===null?"none":peoplePeak<=2?"low":peoplePeak<=5?"medium":"high",occlusionLevel:"none",identityAmbiguity:"high",actionAssignmentConfidence:0,notes:["Contagens são picos observados; zero sem detecção não comprova ausência.","Registros de roupa são trajetórias locais, não uma contagem de pessoas únicas.","Papéis, ações específicas, relações e estados sem evidência não avaliados; campos vazios e zeros são desconhecidos."],confidence},zoneIds:zones,tags,confidence,requiresReview:true,reviewReasons:reasons};
  const blockers=reasons.filter(x=>x!=="same_recording_validation_pending");
  return {event,quality:{status:!observed?"not_complete":blockers.length?"review_required":"candidate",reasons,peoplePeak,vehiclePeak,appearanceTracks:people.length,actions:actions.length,coverageComplete:!reasons.includes("coverage_incomplete"),calibrationPending:needsCalibration,version:"pilot-projection-1.5-v1"}};
}
