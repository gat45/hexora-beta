package com.hexora.harness

import android.content.Context
import android.os.Process
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.atomic.AtomicLong

/**
 * Trace multilcouche Android (schema hexora.trace.v1, JSONL).
 * Activee par le marqueur files/trace/enabled ; sans marqueur, begin()/span()
 * ne font aucun I/O et retournent null.
 */
object HexoraTrace {
    private const val SCHEMA = "hexora.trace.v1"
    @Volatile private var dir: File? = null
    @Volatile private var lastCheckNs: Long = 0L
    @Volatile private var enabled: Boolean = false
    private val seq = AtomicLong(1L)
    private val stack = ThreadLocal.withInitial { ArrayDeque<Long>() }
    private val writeLock = Any()

    fun init(context: Context) {
        dir = File(context.applicationContext.filesDir, "trace")
    }

    private fun isEnabled(): Boolean {
        val d = dir ?: return false
        val now = System.nanoTime()
        if (now - lastCheckNs < 250_000_000L) return enabled
        lastCheckNs = now
        enabled = File(d, "enabled").isFile
        return enabled
    }

    class Span internal constructor(
        private val id: Long,
        private val parent: Long,
        private val pid: Int,
        private val tid: Long,
        private val layer: String,
        private val phase: String,
        private val track: String,
        private val name: String,
        private val tsNs: Long,
        private val args: JSONObject,
        private val outDir: File,
    ) {
        @Volatile private var ended = false
        fun addArgs(extra: JSONObject?) {
            if (extra != null) {
                val it = extra.keys()
                while (it.hasNext()) { val k = it.next(); args.put(k, extra.opt(k)) }
            }
        }
        fun end(extra: JSONObject? = null) {
            if (ended) return
            ended = true
            addArgs(extra)
            val stackDeque = stack.get()
            if (stackDeque.lastOrNull() == id) stackDeque.removeLastOrNull()
            val dur = (System.nanoTime() - tsNs).coerceAtLeast(0L)
            val o = JSONObject()
                .put("schema", SCHEMA).put("span_id", id).put("parent_id", parent)
                .put("pid", pid).put("tid", tid).put("layer", layer).put("phase", phase)
                .put("track", track).put("name", name).put("ts_ns", tsNs).put("dur_ns", dur)
                .put("ph", "X").put("args", args)
            writeLine(outDir, o.toString())
        }
    }

    fun begin(layer: String, name: String, phase: String = "cpu", track: String = "", args: JSONObject? = null): Span? {
        if (!isEnabled()) return null
        val d = dir ?: return null
        val id = seq.getAndIncrement()
        val stackDeque = stack.get()
        val parent = stackDeque.lastOrNull() ?: 0L
        stackDeque.addLast(id)
        return Span(id, parent, Process.myPid(), Thread.currentThread().id, layer, phase, track, name,
            System.nanoTime(), args ?: JSONObject(), d)
    }

    fun instant(layer: String, name: String, args: JSONObject? = null) {
        if (!isEnabled()) return
        val d = dir ?: return
        val stackDeque = stack.get()
        val o = JSONObject()
            .put("schema", SCHEMA).put("span_id", 0L).put("parent_id", stackDeque.lastOrNull() ?: 0L)
            .put("pid", Process.myPid()).put("tid", Thread.currentThread().id)
            .put("layer", layer).put("phase", "cpu").put("track", "").put("name", name)
            .put("ts_ns", System.nanoTime()).put("dur_ns", 0L).put("ph", "i")
            .put("args", args ?: JSONObject())
        writeLine(d, o.toString())
    }

    inline fun <T> span(
        layer: String,
        name: String,
        phase: String = "cpu",
        track: String = "",
        args: JSONObject? = null,
        block: () -> T,
    ): T {
        val s = begin(layer, name, phase, track, args)
        try { return block() } finally { s?.end() }
    }

    private fun writeLine(d: File, line: String) {
        synchronized(writeLock) {
            try {
                d.mkdirs()
                FileOutputStream(File(d, "android.trace.jsonl"), true).use { out ->
                    out.write(line.toByteArray(Charsets.UTF_8))
                    out.write('\n'.code)
                }
            } catch (_: Throwable) { /* le profiling ne casse jamais l'app */ }
        }
    }
}
