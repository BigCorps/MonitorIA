"use client";
import { useActionState, type ReactNode } from "react";
import { saveAvisoRuleFeedbackAction, manageAvisoRuleFeedbackAction,
  saveAvisoLimitsFeedbackAction, setAvisoSelfRecipientFeedbackAction, type AvisoFormFeedback } from "./actions";

const INITIAL:AvisoFormFeedback={ok:false,message:""};
type Props={kind:"rule"|"manage"|"limits"|"recipient"; children:ReactNode; className?:string;confirmDelete?:boolean};
export function AvisosActionForm({kind,children,className,confirmDelete}:Props){
  const action=kind==="rule"?saveAvisoRuleFeedbackAction:
    kind==="manage"?manageAvisoRuleFeedbackAction:
    kind==="recipient"?setAvisoSelfRecipientFeedbackAction:saveAvisoLimitsFeedbackAction;
  const [state,formAction,pending]=useActionState(action,INITIAL);
  return <form action={formAction} className={className} aria-busy={pending}
    onSubmit={event=>{
      if(pending){event.preventDefault();return;}
      const submitter=(event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement|null;
      if(confirmDelete && submitter?.value==="delete" &&
        !window.confirm("Excluir este aviso? Os registros anteriores permanecerão no histórico."))
        event.preventDefault();
    }}

  >
    {children}
    {state.message?<p role={state.ok?"status":"alert"} className={state.ok?"":"avisos-form-error"}>
      {state.message}
    </p>:null}
  </form>;
}

