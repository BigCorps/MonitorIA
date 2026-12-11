import OpenAI from "openai";
import {z} from "zod";
import {zodResponseFormat} from "openai/helpers/zod";
import {createHash} from "node:crypto";
import {PDV_OPENAI_VISION_MODEL,estimatePdvOpenAiCostUsd} from "../vision/pdv-temporal-provider";
import {COUNTER_REVIEW_PROMPT} from "./counter-review-runtime";
import {corroborateCounterReview} from "./counter-review-selection";

const output=z.object({snapshots:z.array(z.object({frameNumber:z.number().int().min(1).max(12),visibleItems:z.number().int().min(1).max(100),confidence:z.number().min(0).max(1),groups:z.array(z.object({kind:z.enum(["packaged_item","bottle_or_can","produce"]),count:z.number().int().min(1).max(100)}).strict()).min(1).max(20)}).strict()).max(12)}).strict();
/** Same independent prompt and corroboration as the current PDV Legal
 * counter. No first-pass result, fiscal quantities, or payment inference. */
export async function reviewLocalLunaCounter(images:readonly {evidenceId:string;dataUrl:string}[],frames:readonly {evidenceId:string;offsetMs:number}[]){
 const fallback={count:null,snapshots:[],reason:"provider_inconclusive",usage:{providerCalls:1,status:"unknown",estimatedCostUsd:null as number|null}};
 if(images.length<2||images.length>12||frames.length!==images.length||frames.some((f,i)=>f.evidenceId!==images[i]!.evidenceId))return {...fallback,reason:"invalid_samples",usage:{...fallback.usage,providerCalls:0}};
 try{
  const samples=frames.map((f,i)=>({...f,sha256:createHash("sha256").update(images[i]!.dataUrl).digest("hex"),score:0}));
  const client=new OpenAI({apiKey:process.env.OPENAI_API_KEY,maxRetries:0,timeout:45000});
  const start=performance.now();
  const parts:OpenAI.Chat.Completions.ChatCompletionContentPart[]=images.flatMap((f,i)=>[{type:"text" as const,text:"Quadro "+(i+1)},{type:"image_url" as const,image_url:{url:f.dataUrl,detail:"high" as const}}]);
  const result=await client.chat.completions.create({model:PDV_OPENAI_VISION_MODEL,reasoning_effort:"low",max_completion_tokens:4096,stream:false,response_format:zodResponseFormat(output,"pdv_independent_counter_review"),messages:[{role:"system",content:COUNTER_REVIEW_PROMPT+" Ignore mercadorias preexistentes claramente alheias à sessão; mercadorias envolvidas no atendimento podem estar paradas."},{role:"user",content:parts}]},{timeout:45000,maxRetries:0});
  const u=result.usage;
  const usage={providerCalls:1,status:u?"known":"unknown",estimatedCostUsd:u?estimatePdvOpenAiCostUsd(u.prompt_tokens,u.prompt_tokens_details?.cached_tokens??0,u.completion_tokens):null,inputTokens:u?.prompt_tokens??null,outputTokens:u?.completion_tokens??null,cachedInputTokens:u?.prompt_tokens_details?.cached_tokens??null,latencyMs:Math.round(performance.now()-start),sampledFrames:images.length};
  const answer=result.choices[0];let wire:unknown=null;
  try{if(answer?.finish_reason==="stop"&&answer.message.content)wire=JSON.parse(answer.message.content);}catch{}
  const checked=output.safeParse(wire);
  if(!checked.success)return {...fallback,usage};
  const verified=corroborateCounterReview(checked.data.snapshots,samples);
  return {...verified,reason:verified.count===null?"no_corroboration":null,usage};
 }catch{return fallback;}
}
