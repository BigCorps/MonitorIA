package cam.monitoria.agent
import org.json.JSONArray
import org.json.JSONObject
/** Six total attempts/minute, including retries. Restart/boot never resets retained permits. */
object PdvTraffic {
 data class Decision(val allowed:Boolean,val state:JSONObject)
 fun decide(previous:JSONObject?,boot:Int,mono:Long):Decision {
  if(boot<0)return Decision(false,previous?:JSONObject())
  if(previous!=null&&previous.optInt("boot",-1)!=boot)return Decision(false,JSONObject().put("boot",boot).put("blockedUntil",mono+60_000).put("attempts",JSONArray()))
  if(previous?.optLong("blockedUntil",0)?.let {it>mono}==true)return Decision(false,previous)
  val old=previous?.optJSONArray("attempts")?:JSONArray();val kept=(0 until old.length()).map {old.getLong(it)}.filter {it>mono-60_000}
  val state=JSONObject().put("boot",boot).put("blockedUntil",0).put("attempts",JSONArray(kept))
  if(kept.size>=6)return Decision(false,state)
  state.getJSONArray("attempts").put(mono);return Decision(true,state)
 }
}
