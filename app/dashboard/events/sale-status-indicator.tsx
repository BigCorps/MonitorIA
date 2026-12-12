import type {SaleCardState} from "@/src/pdv-legal/sale-customer-presentation";
import styles from "./sale-status-indicator.module.css";

/** A visual indication of the existing automatic comparison, not a human vote
 * or evidence of loss. Pending/unverified never receive a positive/negative thumb. */
export function SaleStatusIndicator({state,title}:{state:SaleCardState;title:string}){
 return <span className={styles.indicator} data-state={state}>
  {state==="compatible"||state==="difference"?<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" width="17" height="17" className={state==="difference"?styles.down:undefined}>
    <path d="M7 10v11H3a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1h4Zm0 11h12a2 2 0 0 0 2-1.7l1-7A2 2 0 0 0 20 10h-5V6a3 3 0 0 0-3-3l-5 7"/>
   </svg>:null}
  <span>{title}</span>
 </span>;
}
