package com.hexora.harness

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.inputmethod.InputMethodManager
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Mode flottant Hexora Harness :
 * - orbe cyan deplacable par-dessus les autres applis ;
 * - clic = ouvre un panneau flottant avec mini-chat (backend local 4317), micro STT et lecture TTS ;
 * - bouton "Ouvrir" = ramene l'application complete ; "—" replie en orbe.
 */
class OverlayService : Service() {
    companion object {
        @Volatile var active: Boolean = false
    }

    private lateinit var wm: WindowManager
    private var orb: TextView? = null
    private var orbAdded = false
    private var panel: LinearLayout? = null
    private var responseView: TextView? = null
    private var inputView: EditText? = null
    private var statusView: TextView? = null
    private var sendBtn: Button? = null
    private var micBtn: Button? = null
    private var ttsBtn: Button? = null
    private var scrollView: ScrollView? = null
    private var ttsEnabled = true
    private var busy = false
    @Volatile private var destroyed = false
    private var density = 1f
    private val ui = Handler(Looper.getMainLooper())
    private val sendOps = java.util.concurrent.Executors.newSingleThreadExecutor { r ->
        Thread(r, "hexora-overlay-chat").apply { isDaemon = true }
    }
    private val speakOps = java.util.concurrent.Executors.newSingleThreadExecutor { r ->
        Thread(r, "hexora-overlay-speak").apply { isDaemon = true }
    }
    private val activeConns = java.util.Collections.synchronizedSet(mutableSetOf<HttpURLConnection>())
    private fun onUi(block: () -> Unit) {
        if (destroyed) return
        ui.post { if (!destroyed) block() }
    }

    override fun onCreate() {
        super.onCreate()
        HexoraTrace.init(this)
        val __tr = HexoraTrace.begin("ANDROID", "OverlayService.onCreate")
        density = resources.displayMetrics.density
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel("overlay", "Mode flottant Hexora", NotificationManager.IMPORTANCE_LOW))
        val notif = Notification.Builder(this, "overlay")
            .setSmallIcon(android.R.drawable.ic_menu_compass)
            .setContentTitle("Hexora Harness")
            .setContentText("Mode flottant actif (orbe + commande vocale)")
            .build()
        startForeground(3, notif)
        if (!Settings.canDrawOverlays(this)) {
            active = false
            stopSelf()
            return
        }
        wm = getSystemService(WINDOW_SERVICE) as WindowManager
        createOrb()
        addOrb()
        active = true
        __tr?.end()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.getBooleanExtra("expand", false) == true && active) onUi { showPanel() }
        return START_STICKY
    }
    override fun onBind(intent: Intent?): IBinder? = null

    private fun dp(v: Int): Int = (v * density).roundToInt()

    private fun orbParams(): WindowManager.LayoutParams {
        val size = dp(56)
        return WindowManager.LayoutParams(
            size, size,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = dp(12)
            y = dp(240)
        }
    }

    private fun createOrb() {
        val tv = TextView(this).apply {
            text = "H"
            textSize = 22f
            gravity = Gravity.CENTER
            setTextColor(Color.parseColor("#062430"))
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.parseColor("#83E5FF"))
            }
            elevation = 8 * density
        }
        val p = orbParams()
        var downX = 0f
        var downY = 0f
        var startX = 0
        var startY = 0
        var moved = false
        tv.setOnTouchListener { v, ev ->
            when (ev.action) {
                MotionEvent.ACTION_DOWN -> {
                    downX = ev.rawX; downY = ev.rawY; startX = p.x; startY = p.y; moved = false
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = ev.rawX - downX
                    val dy = ev.rawY - downY
                    if (abs(dx) > 8 || abs(dy) > 8) moved = true
                    p.x = startX + dx.toInt()
                    p.y = startY + dy.toInt()
                    try { wm.updateViewLayout(v, p) } catch (_: Exception) { stopSelf() }
                }
                MotionEvent.ACTION_UP -> {
                    if (!moved) showPanel()
                }
            }
            true
        }
        orb = tv
    }

    private fun addOrb() {
        val v = orb ?: return
        if (orbAdded) return
        try {
            wm.addView(v, orbParams())
            orbAdded = true
        } catch (_: Exception) {
            active = false
            stopSelf()
        }
    }

    private fun removeOrb() {
        val v = orb ?: return
        if (!orbAdded) return
        try { wm.removeView(v) } catch (_: Exception) {}
        orbAdded = false
    }

    private fun buildPanel() {
        if (panel != null) return
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), dp(10), dp(12), dp(10))
            background = GradientDrawable().apply {
                cornerRadius = 18f * density
                setColor(Color.parseColor("#F20B111D"))
                setStroke(dp(1), Color.parseColor("#4DA9C5FF"))
            }
            elevation = 12 * density
        }
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val title = TextView(this).apply {
            text = "Hexora"
            setTextColor(Color.parseColor("#83E5FF"))
            textSize = 15f
            setTypeface(typeface, android.graphics.Typeface.BOLD)
        }
        val status = TextView(this).apply {
            text = "prêt"
            setTextColor(Color.parseColor("#93A4C4"))
            textSize = 11f
            setPadding(dp(8), 0, 0, 0)
        }
        statusView = status
        val openBtn = Button(this).apply {
            text = "Ouvrir"
            textSize = 11f
            setOnClickListener { openApp() }
        }
        val collapseBtn = Button(this).apply {
            text = "—"
            textSize = 14f
            setOnClickListener { hidePanel() }
        }
        header.addView(title)
        header.addView(status, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        header.addView(openBtn, LinearLayout.LayoutParams(dp(64), dp(34)))
        header.addView(collapseBtn, LinearLayout.LayoutParams(dp(38), dp(34)))
        root.addView(header)

        val scroll = ScrollView(this).apply {
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(132))
            setPadding(0, dp(6), 0, dp(4))
        }
        val resp = TextView(this).apply {
            text = "Pose ta question ou dicte une commande."
            setTextColor(Color.parseColor("#E9EFFF"))
            textSize = 12.5f
            setLineSpacing(dp(2).toFloat(), 1f)
        }
        scroll.addView(resp)
        scrollView = scroll
        responseView = resp
        root.addView(scroll)

        val inputRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val input = EditText(this).apply {
            hint = "Commande…"
            textSize = 12.5f
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
            maxLines = 3
            setSingleLine(false)
            setTextColor(Color.parseColor("#E9EFFF"))
            setHintTextColor(Color.parseColor("#93A4C4"))
            setBackgroundColor(Color.parseColor("#1A2438"))
            setPadding(dp(8), dp(6), dp(8), dp(6))
        }
        inputView = input
        val mic = Button(this).apply {
            text = "🎤"
            textSize = 14f
            setOnClickListener { listen() }
        }
        micBtn = mic
        val send = Button(this).apply {
            text = "➤"
            textSize = 14f
            setOnClickListener {
                val t = input.text?.toString()?.trim().orEmpty()
                if (t.isNotEmpty()) { input.setText(""); sendCommand(t) }
            }
        }
        sendBtn = send
        val tts = Button(this).apply {
            text = "🔊"
            textSize = 14f
            setOnClickListener {
                ttsEnabled = !ttsEnabled
                text = if (ttsEnabled) "🔊" else "🔇"
                statusView?.text = if (ttsEnabled) "lecture vocale activée" else "lecture vocale coupée"
            }
        }
        ttsBtn = tts
        val lpBtn = LinearLayout.LayoutParams(dp(38), dp(36))
        inputRow.addView(input, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        inputRow.addView(mic, lpBtn)
        inputRow.addView(send, lpBtn)
        inputRow.addView(tts, lpBtn)
        root.addView(inputRow)
        panel = root
    }

    private fun showPanel() {
        if (panel == null) buildPanel()
        val p = panel ?: return
        removeOrb()
        try {
            if (p.parent == null) {
                val screenW = resources.displayMetrics.widthPixels
                val w = min((screenW * 0.92f).toInt(), dp(420))
                val lp = WindowManager.LayoutParams(
                    w,
                    WindowManager.LayoutParams.WRAP_CONTENT,
                    WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                    WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
                    PixelFormat.TRANSLUCENT,
                ).apply {
                    gravity = Gravity.TOP or Gravity.START
                    x = dp(12)
                    y = dp(70)
                    softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
                }
                wm.addView(p, lp)
            }
            inputView?.let { inp ->
                inp.requestFocus()
                inp.post {
                    try {
                        val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
                        imm.showSoftInput(inp, InputMethodManager.SHOW_IMPLICIT)
                    } catch (_: Exception) {}
                }
            }
        } catch (_: Exception) {
            addOrb()
        }
    }

    private fun hidePanel() {
        val p = panel ?: return
        try {
            val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
            inputView?.let { imm.hideSoftInputFromWindow(it.windowToken, 0) }
        } catch (_: Exception) {}
        try { if (p.parent != null) wm.removeView(p) } catch (_: Exception) {}
        addOrb()
    }

    private fun openApp() {
        try {
            startActivity(Intent(this, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))
        } catch (_: Exception) {}
    }

    private fun api(method: String, path: String, json: String? = null, readTimeoutMs: Int = 120000): String {
        val __tr = HexoraTrace.begin("ANDROID", "overlay.api $method $path", "wait", args = JSONObject().put("method", method).put("path", path))
        val token = BridgeService.getOrCreateToken(this)
        val conn = (URL("http://127.0.0.1:4317$path").openConnection() as HttpURLConnection)
        activeConns.add(conn)
        try {
            conn.apply {
                requestMethod = method
                connectTimeout = 4000
                readTimeout = readTimeoutMs
                setRequestProperty("Authorization", "Bearer $token")
                if (json != null) {
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json")
                    outputStream.use { it.write(json.toByteArray(Charsets.UTF_8)) }
                }
            }
            val code = conn.responseCode
            val stream = if (code >= 400) conn.errorStream else conn.inputStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { reader ->
                val body = StringBuilder()
                val buffer = CharArray(4096)
                while (true) {
                    val count = reader.read(buffer)
                    if (count < 0) break
                    if (body.length + count > 2_000_000) throw IOException("Réponse trop volumineuse")
                    body.append(buffer, 0, count)
                }
                body.toString()
            } ?: ""
            if (code >= 400) throw IOException("HTTP $code ${text.take(180)}")
            return text
        } finally {
            activeConns.remove(conn)
            conn.disconnect()
            __tr?.end()
        }
    }

    private fun sessionId(): String {
        val prefs = getSharedPreferences("hexora_overlay", MODE_PRIVATE)
        return prefs.getString("session_id", "") ?: ""
    }

    private fun saveSessionId(id: String) {
        getSharedPreferences("hexora_overlay", MODE_PRIVATE).edit().putString("session_id", id).apply()
    }

    private fun ensureSession(): String {
        val existing = sessionId()
        if (existing.isNotEmpty()) return existing
        val raw = api("POST", "/api/sessions", JSONObject().put("provider", "qwen4").put("title", "Bulle flottante").toString(), 20000)
        val id = JSONObject(raw).optString("id", "")
        if (id.isEmpty()) throw IOException("session vide")
        saveSessionId(id)
        return id
    }

    private fun appendLine(line: String) {
        onUi {
            val rv = responseView ?: return@onUi
            val old = rv.text?.toString().orEmpty()
            rv.text = (if (old.isBlank()) line else "$old\n\n$line").takeLast(32768)
            scrollView?.post { scrollView?.fullScroll(View.FOCUS_DOWN) }
        }
    }

    private fun setUiState(text: String, sending: Boolean) {
        onUi {
            statusView?.text = text
            sendBtn?.isEnabled = !sending
            micBtn?.isEnabled = !sending
            inputView?.isEnabled = !sending
            if (!sending) {
                sendBtn?.text = "➤"
            } else {
                sendBtn?.text = "…"
            }
            if (!sending && panel?.parent != null) {
                // garder le champ pret a une nouvelle commande
                inputView?.requestFocus()
            }
        }
    }

    private fun sendCommand(text: String) {
        if (busy) return
        busy = true
        appendLine("Vous : $text")
        setUiState("réflexion…", true)
        sendOps.execute {
            try {
                if (destroyed) return@execute
                var sid = ensureSession()
                var raw = try {
                    api("POST", "/api/sessions/$sid/messages", JSONObject().put("text", text).toString(), 180000)
                } catch (e: IOException) {
                    if (e.message?.contains("HTTP 404") == true) {
                        saveSessionId("")
                        sid = ensureSession()
                        api("POST", "/api/sessions/$sid/messages", JSONObject().put("text", text).toString(), 180000)
                    } else throw e
                }
                var answer = ""
                val streamed = StringBuilder()
                var complete = false
                var receivedAnswer = false
                var error = ""
                var pending = false
                for (line in raw.lineSequence()) {
                    val l = line.trim()
                    if (!l.startsWith("data:")) continue
                    val payload = l.removePrefix("data:").trim()
                    if (payload == "[DONE]") { complete = true; break }
                    if (payload.isEmpty()) continue
                    try {
                        val o = JSONObject(payload)
                        when (o.optString("type")) {
                            "text" -> streamed.append(o.optString("text", ""))
                            "done" -> {
                                receivedAnswer = true
                                answer = o.optString("message", streamed.toString())
                            }
                            "error" -> error = o.optString("message", "erreur agent")
                            "confirmation" -> pending = true
                        }
                    } catch (e: org.json.JSONException) {
                        throw IOException("Événement SSE invalide", e)
                    }
                }
                if (!complete) throw IOException("Flux interrompu avant [DONE]")
                if (!receivedAnswer && !pending && error.isEmpty()) throw IOException("Réponse sans événement final")
                val finalText = when {
                    pending -> "Action sensible en attente de confirmation : ouvre l'application Hexora pour valider ou refuser."
                    error.isNotEmpty() -> "Erreur : $error"
                    answer.isNotBlank() -> answer
                    streamed.isNotBlank() -> streamed.toString()
                    else -> "Réponse vide."
                }
                appendLine("Hexora : $finalText")
                setUiState("prêt", false)
                if (ttsEnabled && error.isEmpty() && !pending) speak(finalText)
            } catch (e: Exception) {
                appendLine("Erreur : ${e.message ?: e.javaClass.simpleName}")
                setUiState("erreur", false)
            } finally {
                busy = false
            }
        }
    }

    private fun speak(text: String) {
        val clean = text.replace(Regex("```[\\s\\S]*?```"), " ").replace(Regex("[#*`_>]"), " ")
            .take(1000)
        if (clean.isBlank()) return
        speakOps.execute {
            if (destroyed) return@execute
            try { api("POST", "/api/oem/speak", JSONObject().put("text", clean).toString(), 120000) } catch (_: Exception) {}
        }
    }

    private fun listen() {
        if (busy) return
        busy = true
        setUiState("écoute…", true)
        sendOps.execute {
            try {
                if (destroyed) return@execute
                val raw = api("POST", "/api/oem/listen", JSONObject().put("language", "fr-FR").put("timeout_ms", 6000).toString(), 25000)
                val o = JSONObject(raw)
                val text = o.optString("text", "").trim()
                val ok = o.optBoolean("ok", false)
                if (ok && text.isNotEmpty()) {
                    onUi {
                        inputView?.setText(text)
                        inputView?.setSelection(text.length)
                        statusView?.text = "dictée prête"
                    }
                } else {
                    setUiState("aucune parole reconnue", false)
                }
            } catch (e: Exception) {
                setUiState("micro indisponible", false)
            } finally {
                busy = false
                onUi { micBtn?.isEnabled = true; sendBtn?.isEnabled = true; inputView?.isEnabled = true }
            }
        }
    }

    override fun onDestroy() {
        HexoraTrace.instant("ANDROID", "OverlayService.onDestroy")
        destroyed = true
        active = false
        ui.removeCallbacksAndMessages(null)
        sendOps.shutdownNow()
        speakOps.shutdownNow()
        synchronized(activeConns) {
            for (c in activeConns) runCatching { c.disconnect() }
            activeConns.clear()
        }
        try { panel?.let { if (it.parent != null) wm.removeView(it) } } catch (_: Exception) {}
        try { orb?.let { if (orbAdded) wm.removeView(it) } } catch (_: Exception) {}
        orbAdded = false
        panel = null
        orb = null
        responseView = null
        inputView = null
        statusView = null
        sendBtn = null
        micBtn = null
        ttsBtn = null
        scrollView = null
        super.onDestroy()
    }
}
