package cam.monitoria.agent

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONObject

/** Payload includes immutable event/camera/session/timestamps/JPEGs. Transaction commit precedes ACK deletion. */
class OfflineQueue(context: Context, private val vault: Vault): SQLiteOpenHelper(context,"outbox.v1.db",null,3) {
    init { setWriteAheadLoggingEnabled(true) }
    override fun onCreate(db:SQLiteDatabase) { createActive(db); db.execSQL("CREATE TABLE outbox(id TEXT PRIMARY KEY,camera TEXT NOT NULL,created INTEGER NOT NULL,payload BLOB NOT NULL,kind TEXT NOT NULL DEFAULT 'event',held INTEGER NOT NULL DEFAULT 0,attempt INTEGER NOT NULL DEFAULT 0,next_attempt INTEGER NOT NULL DEFAULT 0,payload_sha256 TEXT,purged_bytes INTEGER NOT NULL DEFAULT 0,purged_reason TEXT)") }
    private fun createActive(db:SQLiteDatabase){db.execSQL("CREATE TABLE IF NOT EXISTS active_outbox(id TEXT PRIMARY KEY,camera TEXT NOT NULL,created INTEGER NOT NULL,payload BLOB NOT NULL,kind TEXT NOT NULL DEFAULT 'event')")}
    override fun onUpgrade(db:SQLiteDatabase,oldVersion:Int,newVersion:Int) {
        if(oldVersion<2){createActive(db);db.execSQL("ALTER TABLE outbox ADD COLUMN held INTEGER NOT NULL DEFAULT 0")}
        if(oldVersion<3){db.execSQL("ALTER TABLE outbox ADD COLUMN kind TEXT NOT NULL DEFAULT 'event'");db.execSQL("ALTER TABLE outbox ADD COLUMN payload_sha256 TEXT");db.execSQL("ALTER TABLE outbox ADD COLUMN purged_bytes INTEGER NOT NULL DEFAULT 0");db.execSQL("ALTER TABLE outbox ADD COLUMN purged_reason TEXT");
            val columns=db.rawQuery("PRAGMA table_info(active_outbox)",null).use {c->buildSet {while(c.moveToNext())add(c.getString(1))}}
            if("kind" !in columns)db.execSQL("ALTER TABLE active_outbox ADD COLUMN kind TEXT NOT NULL DEFAULT 'event'")}
    }
    // CursorWindow defaults may be smaller than a valid encrypted temporal request.
    private fun blobQuery(db:SQLiteDatabase,sql:String,args:Array<String>?):android.database.Cursor = db.rawQuery(sql,args).also {c->if(c is android.database.sqlite.SQLiteCursor)c.window=android.database.CursorWindow("monitoria-bounded-evidence",6L*1024*1024)}
    private fun limit(kind:String):Int {require(kind=="event"||kind=="pdv");return if(kind=="pdv")PdvCapturePolicy.MAX_REQUEST else 600_000}
    private fun hasRoom(db:SQLiteDatabase,id:String,kind:String,bytes:Int,recovering:Boolean=false):Boolean {
        val total=db.rawQuery("SELECT (SELECT COALESCE(SUM(length(payload)),0) FROM outbox)+(SELECT COALESCE(SUM(length(payload)),0) FROM active_outbox WHERE id<>?)",
            arrayOf(id)).use {it.moveToFirst();it.getLong(0)}
        if(total+bytes>128L*1024*1024)return false
        if(kind!="pdv" || recovering)return true
        val fiscal=db.rawQuery("SELECT (SELECT COALESCE(SUM(length(payload)),0) FROM outbox WHERE kind='pdv')+(SELECT COALESCE(SUM(length(payload)),0) FROM active_outbox WHERE kind='pdv' AND id<>?)",
            arrayOf(id)).use {it.moveToFirst();it.getLong(0)}
        return fiscal+bytes<=48L*1024*1024
    }
    @Synchronized fun checkpoint(id:String,camera:String,payload:ByteArray,now:Long=System.currentTimeMillis(),kind:String="event"):Boolean {
        if(payload.size>limit(kind))return false
        val sealed=vault.seal(payload);val db=writableDatabase;db.beginTransaction();var original:Throwable?=null
        try {
            val existing=blobQuery(db,"SELECT camera,payload,kind FROM outbox WHERE id=?",arrayOf(id)).use {c->if(c.moveToFirst())Triple(c.getString(0),c.getBlob(1),c.getString(2)) else null}
            if(existing!=null){val same=existing.first==camera&&existing.third==kind&&existing.second.size>=28&&vault.open(existing.second).contentEquals(payload);if(same)db.setTransactionSuccessful();return same}
            if(!hasRoom(db,id,kind,sealed.size))return false
            val values=android.content.ContentValues().apply {put("id",id);put("camera",camera);put("created",now);put("payload",sealed);put("kind",kind)}
            check(db.insertWithOnConflict("active_outbox",null,values,SQLiteDatabase.CONFLICT_REPLACE)>=0){"checkpoint_not_committed"};db.setTransactionSuccessful();return true
        }catch(error:Throwable){original=error;throw error}finally{try{db.endTransaction()}catch(cleanup:Exception){if(original!=null)original.addSuppressed(cleanup)else throw cleanup}}
    }
    @Synchronized fun recover():Boolean {
        quarantineExpired()
        val ids=readableDatabase.rawQuery("SELECT id FROM active_outbox",null).use {c->
            buildList {while(c.moveToNext())add(c.getString(0))}
        }
        for(id in ids){
            val item=blobQuery(readableDatabase,"SELECT id,camera,created,payload,0,kind FROM active_outbox WHERE id=?",arrayOf(id))
                .use {c->if(c.moveToFirst())decodeItem(c) else null} ?:continue
            if(!store(item.id,item.camera,item.payload,item.created,item.kind,recovering=true) && item.kind=="event")return false
        }
        return true
    }
    data class Item(val id:String,val camera:String,val created:Long,val payload:ByteArray,val attempt:Int,val kind:String="event")
    @Synchronized fun enqueue(id:String,camera:String,payload:ByteArray,now:Long = System.currentTimeMillis(),kind:String="event"): Boolean =
        store(id,camera,payload,now,kind,recovering=false)
    private fun store(id:String,camera:String,payload:ByteArray,now:Long,kind:String,recovering:Boolean): Boolean {
        val db=writableDatabase; db.beginTransaction(); var original:Throwable?=null
        try {
            val prior=blobQuery(db,"SELECT camera,payload,kind FROM outbox WHERE id=?",arrayOf(id)).use {c->if(c.moveToFirst())Triple(c.getString(0),c.getBlob(1),c.getString(2)) else null}
            if(prior!=null){if(prior.first!=camera||prior.third!=kind||(prior.second.size<28||!vault.open(prior.second).contentEquals(payload)))return false;db.delete("active_outbox","id=?",arrayOf(id));db.setTransactionSuccessful();return true}
            if (payload.size > limit(kind) || !hasRoom(db,id,kind,payload.size+28,recovering)) return false
            val values=android.content.ContentValues().apply { put("id",id); put("camera",camera); put("created",now); put("payload",vault.seal(payload));put("kind",kind) }
            db.insertOrThrow("outbox",null,values); db.delete("active_outbox","id=?",arrayOf(id)); db.setTransactionSuccessful(); return true
        } catch(error:Throwable){original=error;throw error} finally { try{db.endTransaction()}catch(cleanup:Exception){if(original!=null)original.addSuppressed(cleanup)else throw cleanup} }
    }
    // The checkout's recent evidence must not sit behind a failed old receipt.
    // Once the recent queue is empty, retain FIFO recovery of older eligible
    // rows. Never change payload bytes, ACK rules, or privacy retention.
    private fun queueOrder(preferRecent:Boolean)=if(preferRecent)
        "CASE WHEN created>=? THEN 0 ELSE 1 END, CASE WHEN created>=? THEN created END DESC, created, id" else "created"
    private fun queueOrderArgs(now:Long,preferRecent:Boolean):Array<String> =
        if(preferRecent)arrayOf((now-600_000L).toString(),(now-600_000L).toString()) else emptyArray()
    @Synchronized fun next(now:Long = System.currentTimeMillis(),includePdv:Boolean=true,preferRecent:Boolean=false): Item? =
        blobQuery(readableDatabase,"SELECT id,camera,created,payload,attempt,kind FROM outbox WHERE held=0 AND created>=? AND next_attempt<=? AND (?='1' OR kind<>'pdv') ORDER BY ${queueOrder(preferRecent)} LIMIT 1",
            arrayOf((now-7L*86400*1000).toString(),now.toString(),if(includePdv)"1" else "0")+queueOrderArgs(now,preferRecent)).use {
        if (!it.moveToFirst()) null else decodeItem(it)
    }
    @Synchronized fun nextFiscal(now:Long = System.currentTimeMillis(),preferRecent:Boolean=false):Item? =
        blobQuery(readableDatabase,"SELECT id,camera,created,payload,attempt,kind FROM outbox WHERE held=0 AND kind='pdv' AND created>=? AND next_attempt<=? ORDER BY ${queueOrder(preferRecent)} LIMIT 1",
            arrayOf((now-86_400_000L).toString(),now.toString())+queueOrderArgs(now,preferRecent)).use { if(it.moveToFirst())decodeItem(it) else null }
    private fun decodeItem(row:android.database.Cursor)=Item(
        row.getString(0),row.getString(1),row.getLong(2),vault.open(row.getBlob(3)),row.getInt(4),row.getString(5))
    @Synchronized fun acknowledge(item:Item,response:JSONObject): Boolean {
        if (!(if(item.kind=="pdv")PdvDeliveryAck.durable(response,item) else DeliveryAck.durable(response,item.id,item.camera))) return false
        return writableDatabase.delete("outbox","id=? AND camera=?",arrayOf(item.id,item.camera))==1
    }
    /** Delay an unsent event while its H264 segment is being finalized.
     * No attempt is consumed, and the original durable payload remains intact.
     */
    @Synchronized fun deferUnsentEvent(item:Item, delayMs:Long) {
        if(item.kind!="event" || item.attempt!=0)return
        writableDatabase.execSQL(
            "UPDATE outbox SET next_attempt=? WHERE id=? AND camera=? AND kind='event' AND attempt=0",
            arrayOf<Any>(System.currentTimeMillis()+delayMs.coerceIn(1000,20_000),item.id,item.camera))
    }
    /** Replace images before their first HTTP transmission, atomically.
     * Never rewrite a retried receipt: the backend must see immutable bytes.
     */
    @Synchronized fun upgradeUnsentEvent(item:Item,enhanced:ByteArray):Item? {
        if(item.kind!="event" || item.attempt!=0 || enhanced.size>600_000)return null
        val db=writableDatabase
        db.beginTransaction()
        try {
            val old=blobQuery(db,"SELECT payload FROM outbox WHERE id=? AND camera=? AND kind='event' AND attempt=0",
                arrayOf(item.id,item.camera)).use { c->if(c.moveToFirst())vault.open(c.getBlob(0)) else null }
            if(old==null || !old.contentEquals(item.payload))return null
            val stored=vault.seal(enhanced)
            val total=db.rawQuery(
                "SELECT (SELECT COALESCE(SUM(length(payload)),0) FROM outbox)+(SELECT COALESCE(SUM(length(payload)),0) FROM active_outbox)",null)
                .use { c->c.moveToFirst();c.getLong(0) }
            if(total-old.size-28+stored.size>128L*1024*1024)return null
            val values=android.content.ContentValues().apply {put("payload",stored)}
            if(db.update("outbox",values,"id=? AND camera=? AND kind='event' AND attempt=0",
                    arrayOf(item.id,item.camera))!=1)return null
            db.setTransactionSuccessful()
            return item.copy(payload=enhanced)
        } finally { db.endTransaction() }
    }
    fun retry(item:Item,now:Long=System.currentTimeMillis(),protectPdv:Boolean=false) {
        beginDelivery(item,now,protectPdv)
    }
    /** Persist the attempt before dispatch. A lost ACK or process death must
     * never make a transmitted receipt eligible for image replacement. */
    @Synchronized fun beginDelivery(item:Item,now:Long=System.currentTimeMillis(),protectPdv:Boolean=false):Boolean {
        val delay=if(protectPdv && now-item.created>=600_000L)
            (120_000L shl item.attempt.coerceIn(0,3)).coerceAtMost(900_000L)
            else (5000L shl item.attempt.coerceAtMost(6)).coerceAtMost(300_000)
        val values=android.content.ContentValues().apply {
            put("attempt",(item.attempt.toLong()+1L).coerceAtMost(Int.MAX_VALUE.toLong()))
            put("next_attempt",now+delay)
        }
        return writableDatabase.update("outbox",values,"id=? AND camera=? AND attempt=? AND held=0",
            arrayOf(item.id,item.camera,item.attempt.toString()))==1
    }
    fun count():Long = readableDatabase.rawQuery("SELECT (SELECT count(*) FROM outbox)+(SELECT count(*) FROM active_outbox)",null).use {it.moveToFirst();it.getLong(0)}
    @Synchronized fun quarantineExpired(now:Long=System.currentTimeMillis()){
        val db=writableDatabase;db.beginTransaction()
        try{
            // Purge expired ACTIVE checkpoints before recovery can promote or transmit them.
            blobQuery(db,"SELECT id,camera,created,payload FROM active_outbox WHERE kind='pdv' AND created<?",arrayOf((now-86400_000).toString())).use {c->while(c.moveToNext()){
                val id=c.getString(0);val camera=c.getString(1);val created=c.getLong(2);val plain=vault.open(c.getBlob(3))
                db.execSQL("INSERT OR IGNORE INTO outbox(id,camera,created,payload,kind,held,payload_sha256,purged_bytes,purged_reason) VALUES(?,?,?,x'','pdv',1,?,?,'retention_24h')",arrayOf(id,camera,created,Proof.sha(plain),plain.size));db.delete("active_outbox","id=?",arrayOf(id))
            }}
            blobQuery(db,"SELECT id,camera,created,payload FROM outbox WHERE kind='pdv' AND purged_reason IS NULL AND created<?",arrayOf((now-86400_000).toString())).use {c->while(c.moveToNext()){
                val id=c.getString(0);val plain=vault.open(c.getBlob(3))
                db.execSQL("UPDATE outbox SET held=1,payload=x'',payload_sha256=?,purged_bytes=?,purged_reason='retention_24h' WHERE id=?",arrayOf(Proof.sha(plain),plain.size,id))
            }}
            db.execSQL("UPDATE outbox SET held=1 WHERE created<?",arrayOf(now-7L*86400*1000))
            db.execSQL("DELETE FROM outbox WHERE kind='pdv' AND purged_reason='retention_24h' AND created<?",arrayOf(now-7L*86400*1000))
            db.setTransactionSuccessful()
        }finally{db.endTransaction()}
    }
    fun purgedTemporalCount():Long=readableDatabase.rawQuery("SELECT count(*) FROM outbox WHERE purged_reason='retention_24h'",null).use {it.moveToFirst();it.getLong(0)}
    fun purgedTemporalBytes():Long=readableDatabase.rawQuery("SELECT coalesce(sum(purged_bytes),0) FROM outbox WHERE purged_reason='retention_24h'",null).use {it.moveToFirst();it.getLong(0)}
    fun heldCount():Long=readableDatabase.rawQuery("SELECT count(*) FROM outbox WHERE held=1",null).use {it.moveToFirst();it.getLong(0)}
    fun oldestAge(now:Long=System.currentTimeMillis()):Long = readableDatabase.rawQuery("SELECT min(created) FROM outbox WHERE held=0",null).use {it.moveToFirst();if(it.isNull(0))0 else now-it.getLong(0)}
}
object DeliveryAck {
    fun durable(value:JSONObject,eventId:String,cameraId:String):Boolean = value.optBoolean("ok") &&
        value.optString("acceptedAgentEventId")==eventId && value.optString("acceptedCameraId")==cameraId &&
        value.optString("analysisJobId").matches(Regex("[a-fA-F0-9-]{36}")) &&
        ((value.has("pending") && !value.optBoolean("pending")) || (value.optBoolean("pending") && value.optString("ingestionId").matches(Regex("[a-fA-F0-9-]{36}"))))
}

object PdvDeliveryAck {
    fun durable(value:JSONObject,item:OfflineQueue.Item):Boolean=runCatching {
        val original=JSONObject(String(item.payload,Charsets.UTF_8));val seq=original.getJSONObject("sequence");val context=original.getJSONObject("android")
        value.optBoolean("ok")&&value.optBoolean("durable")&&value.optString("status")=="queued"&&value.optString("sessionId")==item.id&&
        value.optString("acceptedCameraId")==item.camera&&value.optString("organizationId")==seq.getString("organizationId")&&
        value.optString("captureSessionId")==context.getString("captureSessionId")&&value.optString("submissionSha256")==Proof.sha(item.payload)
    }.getOrDefault(false)
}
