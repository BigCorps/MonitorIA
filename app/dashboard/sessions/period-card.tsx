import Link from "next/link";
import {EventThumbnailImage} from "../events/event-thumbnail";
import {PeriodClipThumbnail} from "./period-clip-thumbnail";
import eventStyles from "../events/events.module.css";
import styles from "./sessions.module.css";
import type {PdvMediaGeometry} from "@/src/pdv-legal/media-geometry";

export type PeriodCameraCardImage=Readonly<{id:string;name:string;assetId?:string|null;previewPath?:string;previewOnError?:boolean;geometry?:PdvMediaGeometry}>;
function cameraPreview(cam:PeriodCameraCardImage){
 return cam.previewPath?<PeriodClipThumbnail src={cam.previewPath} label={"Imagem do vídeo da câmera "+cam.name} geometry={cam.geometry}/>
  :<span className={styles.periodImagePending}>{cam.assetId?"Imagem indisponível":"Imagem pendente"}</span>;
}
type Props=Readonly<{href:string;title:string;identity:string;location:string;time:string;description:string;
 state:"compatible"|"difference"|"cancelled"|"pending"|"review"|"unmatched"|"ambiguous"|"visual";
 metrics:readonly string[];cameras:readonly PeriodCameraCardImage[]}>;
/** Supplier-neutral card. The caller supplies authorized, ordered angles
 * and evidence-based identity/status. Additional cameras belong to detail. */
export function PeriodCard({href,title,identity,location,time,description,state,metrics,cameras}:Props){
 const saleState=state==="compatible"?"compatible":state==="difference"||state==="visual"?"difference":"review_estimate";
 return <Link href={href} className={eventStyles.card+" "+styles.periodCard} data-source="pdv-legal" data-sale-state={saleState} data-period-state={state} prefetch={false}>
  <div className={styles.periodCameraPair} aria-label="Imagens do período" data-count={Math.min(2,cameras.length)}>
   {cameras.slice(0,2).map(cam=><div key={cam.id} className={styles.periodCamera}>
    <div className={styles.periodCameraImage}>
     {cam.assetId?<EventThumbnailImage assetId={cam.assetId} alt={"Imagem da câmera "+cam.name} mediaGeometry={cam.geometry}
      fallbackClassName={styles.fallbackLogo} unavailableFallback={cam.previewOnError?cameraPreview(cam):undefined}/>
      :cameraPreview(cam)}
    </div>
    <span className={styles.periodCameraName}>{cam.name}</span>
   </div>)}
  </div>
  <div className={eventStyles.cardBody+" "+styles.periodCardBody}>
   <div className={eventStyles.cardHeading}>
    <div><span>{location}</span><h2><span className={styles.periodStatusTitle}>{title}</span> <span className={styles.periodCardIdentity}>– {identity}</span></h2></div>
    <time>{time}</time>
   </div>
   <p className={eventStyles.saleStatusLine+" "+styles.periodDescription}>{description}</p>
   <div className={eventStyles.meta+" "+styles.periodMetrics}>{metrics.map((metric,i)=><span key={i}>{metric}</span>)}
    {cameras.length>2?<span>+ {cameras.length-2} câmeras no detalhe</span>:null}
   </div>
  </div>
 </Link>;
}
