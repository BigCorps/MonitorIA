package cam.monitoria.agent
import org.json.JSONObject
/** Device-wide cadence survives lane recreation/process death. Unknown boot identity fails closed. */
object PdvCadence {
 data class Decision(val allowed:Boolean,val state:JSONObject)
 fun decide(previous:JSONObject?,boot:Int,mono:Long):Decision {
  if(boot<0)return Decision(false,previous?:JSONObject())
  if(previous!=null&&previous.optInt("boot",-1)!=boot)return Decision(false,JSONObject().put("boot",boot).put("notBeforeMono",mono+60_000))
  val deadline=previous?.optLong("notBeforeMono",0)?:0
  if(mono<deadline)return Decision(false,previous!!)
  return Decision(true,JSONObject().put("boot",boot).put("notBeforeMono",mono+12_000))
 }
}
