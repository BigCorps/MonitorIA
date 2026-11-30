package cam.monitoria.agent

/** Preserve enabled, version-scoped consents on the direct PDV code25 → 26
 * upgrade. No other version may inherit approval. Callers still enforce
 * their armed flag, local pairing and fresh server authorization. */
internal object PdvUpgradeConsent {
    fun matches(approved:String,current:String):Boolean = approved.isNotBlank() &&
        (approved==current || (approved=="0.2.23-private" && current=="0.2.24-private"))
}
