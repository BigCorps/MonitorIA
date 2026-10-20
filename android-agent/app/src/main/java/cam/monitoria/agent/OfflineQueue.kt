package cam.monitoria.agent

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONObject

/** Payload includes immutable event/camera/session/timestamps/JPEGs. Transaction commit precedes ACK deletion. */
class OfflineQueue(context: Context, private val vault: Vault): SQLiteOpenHelper(context,"outbox.v1.db",null,2) {
    init { setWriteAheadLoggingEnabled(true) }
    override fun onCreate(db:SQLiteDatabase) { createActive(db); db.execSQL("CREATE TABLE outbox(id TEXT PRIMARY KEY,camera TEXT NOT NULL,created INTEGER NOT NULL,payload BLOB NOT NULL,held INTEGER NOT NULL DEFAULT 0,attempt INTEGER NOT NULL DEFAULT 0,next_attempt INTEGER NOT NULL DEFAULT 0)") }
    private fun createActive(db:SQLiteDatabase){db.execSQL("CREATE TABLE IF NOT EXISTS active_outbox(id TEXT PRIMARY KEY,camera TEXT NOT NULL,created INTEGER NOT NULL,payload BLOB NOT NULL)")}
    override fun onUpgrade(db:SQLiteDatabase,oldVersion:Int,newVersion:Int) { if(oldVersion==1&&newVersion==2){createActive(db);db.execSQL("ALTER TABLE outbox ADD COLUMN held INTEGER NOT NULL DEFAULT 0")} else error("explicit_migration_required") }
    @Synchronized fun checkpoint(id:String,camera:String,payload:ByteArray,now:Long=System.currentTimeMillis()):Boolean {
        if(payload.size>600_000)return false
        val sealed=vault.seal(payload);val db=writableDatabase;db.beginTransaction();var original:Throwable?=null
        try {
            val size=db.rawQuery("SELECT (SELECT COALESCE(SUM(length(payload)),0) FROM outbox)+(SELECT COALESCE(SUM(length(payload)),0) FROM active_outbox WHERE id<>?)",arrayOf(id)).use {it.moveToFirst();it.getLong(0)}
            if(size+sealed.size>128L*1024*1024)return false
            val values=android.content.ContentValues().apply {put("id",id);put("camera",camera);put("created",now);put("payload",sealed)}
            check(db.insertWithOnConflict("active_outbox",null,values,SQLiteDatabase.CONFLICT_REPLACE)>=0){"checkpoint_not_committed"};db.setTransactionSuccessful();return true
        }catch(error:Throwable){original=error;throw error}finally{try{db.endTransaction()}catch(cleanup:Exception){if(original!=null)original.addSuppressed(cleanup)else throw cleanup}}
    }
    @Synchronized fun recover():Boolean {
        val items=readableDatabase.rawQuery("SELECT id,camera,created,payload FROM active_outbox",null).use {c->buildList {while(c.moveToNext())add(Item(c.getString(0),c.getString(1),c.getLong(2),vault.open(c.getBlob(3)),0))}}
        for(item in items)if(!enqueue(item.id,item.camera,item.payload,item.created))return false
        return true
    }
    data class Item(val id:String,val camera:String,val created:Long,val payload:ByteArray,val attempt:Int)
    @Synchronized fun enqueue(id:String,camera:String,payload:ByteArray,now:Long = System.currentTimeMillis()): Boolean {
        val db=writableDatabase; db.beginTransaction(); var original:Throwable?=null
        try {
            if (db.rawQuery("SELECT 1 FROM outbox WHERE id=?",arrayOf(id)).use { it.moveToFirst() }) { db.setTransactionSuccessful(); return true }
            val size=db.rawQuery("SELECT (SELECT COALESCE(SUM(length(payload)),0) FROM outbox)+(SELECT COALESCE(SUM(length(payload)),0) FROM active_outbox WHERE id<>?)",arrayOf(id)).use { it.moveToFirst();it.getLong(0) }
            if (payload.size > 600_000 || size+payload.size+28 > 128L*1024*1024) return false
            val values=android.content.ContentValues().apply { put("id",id); put("camera",camera); put("created",now); put("payload",vault.seal(payload)) }
            db.insertOrThrow("outbox",null,values); db.delete("active_outbox","id=?",arrayOf(id)); db.setTransactionSuccessful(); return true
        } catch(error:Throwable){original=error;throw error} finally { try{db.endTransaction()}catch(cleanup:Exception){if(original!=null)original.addSuppressed(cleanup)else throw cleanup} }
    }
    @Synchronized fun next(now:Long = System.currentTimeMillis()): Item? = readableDatabase.rawQuery("SELECT id,camera,created,payload,attempt FROM outbox WHERE held=0 AND created>=? AND next_attempt<=? ORDER BY created LIMIT 1",arrayOf((now-7L*86400*1000).toString(),now.toString())).use {
        if (!it.moveToFirst()) null else Item(it.getString(0),it.getString(1),it.getLong(2),vault.open(it.getBlob(3)),it.getInt(4))
    }
    @Synchronized fun acknowledge(item:Item,response:JSONObject): Boolean {
        if (!DeliveryAck.durable(response,item.id,item.camera)) return false
        return writableDatabase.delete("outbox","id=? AND camera=?",arrayOf(item.id,item.camera))==1
    }
    fun retry(item:Item,now:Long=System.currentTimeMillis()) {
        val delay=(5000L shl item.attempt.coerceAtMost(6)).coerceAtMost(300_000)
        writableDatabase.execSQL("UPDATE outbox SET attempt=attempt+1,next_attempt=? WHERE id=?",arrayOf<Any>(now+delay,item.id))
    }
    fun count():Long = readableDatabase.rawQuery("SELECT (SELECT count(*) FROM outbox)+(SELECT count(*) FROM active_outbox)",null).use {it.moveToFirst();it.getLong(0)}
    fun quarantineExpired(now:Long=System.currentTimeMillis()){writableDatabase.execSQL("UPDATE outbox SET held=1 WHERE created<?",arrayOf(now-7L*86400*1000))}
    fun heldCount():Long=readableDatabase.rawQuery("SELECT count(*) FROM outbox WHERE held=1",null).use {it.moveToFirst();it.getLong(0)}
    fun oldestAge(now:Long=System.currentTimeMillis()):Long = readableDatabase.rawQuery("SELECT min(created) FROM outbox WHERE held=0",null).use {it.moveToFirst();if(it.isNull(0))0 else now-it.getLong(0)}
}
object DeliveryAck {
    fun durable(value:JSONObject,eventId:String,cameraId:String):Boolean = value.optBoolean("ok") &&
        value.optString("acceptedAgentEventId")==eventId && value.optString("acceptedCameraId")==cameraId &&
        value.optString("analysisJobId").matches(Regex("[a-fA-F0-9-]{36}")) &&
        ((value.has("pending") && !value.optBoolean("pending")) || (value.optBoolean("pending") && value.optString("ingestionId").matches(Regex("[a-fA-F0-9-]{36}"))))
}
