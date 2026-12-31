package com.hexora.harness

import android.app.Activity
import android.content.Intent
import android.os.Bundle

/**
 * Activity invisible : ouvre le panneau de traduction OEM ColorOS via ACTION_PROCESS_TEXT.
 * La reponse est correlee par reqId (une reponse tardive ne complete pas une autre demande).
 * L'ouverture du panneau n'est jamais enregistree comme une traduction (translated=false).
 */
class TranslateProxyActivity : Activity() {
    companion object { private const val REQ_TRANSLATE = 7001 }

    private var reqId: String? = null
    private var source = ""

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        reqId = intent?.getStringExtra("reqId")
        source = intent?.getStringExtra("text").orEmpty()
        if (source.isBlank()) {
            OemTranslate.complete(reqId, OemTranslate.errorResponse(reqId, "texte vide"))
            finish()
            return
        }
        val i = Intent(Intent.ACTION_PROCESS_TEXT)
            .setType("text/plain")
            .putExtra(Intent.EXTRA_PROCESS_TEXT, source)
            .putExtra(Intent.EXTRA_PROCESS_TEXT_READONLY, true)
            .setPackage("com.coloros.translate")
        try {
            // ACTION_PROCESS_TEXT peut renvoyer le texte traduit via le resultat d'Activity.
            @Suppress("DEPRECATION")
            startActivityForResult(i, REQ_TRANSLATE)
        } catch (e: Exception) {
            OemTranslate.complete(reqId, OemTranslate.errorResponse(reqId, "Traducteur OEM ColorOS indisponible : ${e.message}"))
            finish()
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == REQ_TRANSLATE) {
            val translated = if (resultCode == RESULT_OK) {
                data?.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT)?.toString()
                    ?: data?.getStringExtra(Intent.EXTRA_PROCESS_TEXT)
            } else null
            if (!translated.isNullOrBlank()) {
                val o = org.json.JSONObject()
                    .put("provider", "coloros.translate")
                    .put("status", "ok")
                    .put("translated", true)
                    .put("text", translated)
                    .put("inputText", source)
                    .put("detail", "Traduction extraite du resultat ACTION_PROCESS_TEXT ColorOS.")
                reqId?.let { o.put("requestId", it) }
                OemTranslate.complete(reqId, o.toString())
            } else {
                // Le panneau OEM s'est ouvert mais aucun texte n'a ete renvoye : ne jamais inventer.
                OemTranslate.complete(
                    reqId,
                    OemTranslate.panelOpenResponse(
                        reqId,
                        source,
                        "Panneau de traduction OEM ColorOS ouvert avec le texte. Traduction non extraite par le pont (aucun texte traduit retourne).",
                    ),
                )
            }
            finish()
            return
        }
        super.onActivityResult(requestCode, resultCode, data)
    }
}
