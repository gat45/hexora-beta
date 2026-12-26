package com.mobiinfer.demo

import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.Settings
import android.system.Os
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.BaseAdapter
import android.widget.ListView
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.widget.Toolbar
import java.io.File
import java.nio.file.Files
import java.util.Locale

/**
 * Dev-only folder navigator for the MobiInfer clone.
 *
 * Lets the user browse the device/app folders, inspect detected GGUF model
 * bundles, and either select an already-installed catalog model or link an
 * external model folder into `files/models/<id>` with a symlink (no copy of
 * the 31 GB bundle required).
 */
class ModelFolderBrowserActivity : AppCompatActivity() {

    private data class Entry(
        val file: File,
        val isDir: Boolean,
        val subtitle: String,
        val isModelBundle: Boolean,
    )

    private data class Candidate(
        val model: ModelInfo,
        val sourceDir: File,
    )

    private lateinit var tvPath: TextView
    private lateinit var tvSummary: TextView
    private lateinit var tvEmpty: TextView
    private lateinit var listView: ListView
    private lateinit var btnStorageAccess: View

    private var currentDir: File = File("")
    private val entries = mutableListOf<Entry>()
    private lateinit var adapter: EntriesAdapter

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_model_folder_browser)

        val toolbar = findViewById<Toolbar>(R.id.browser_toolbar)
        toolbar.setNavigationOnClickListener { finish() }

        tvPath = findViewById(R.id.tv_browser_path)
        tvSummary = findViewById(R.id.tv_browser_summary)
        tvEmpty = findViewById(R.id.tv_browser_empty)
        listView = findViewById(R.id.list_browser_entries)
        btnStorageAccess = findViewById(R.id.btn_browser_storage_access)

        adapter = EntriesAdapter()
        listView.adapter = adapter
        listView.setOnItemClickListener { _, _, position, _ ->
            val entry = entries.getOrNull(position) ?: return@setOnItemClickListener
            if (entry.isDir) {
                navigateTo(entry.file)
            } else {
                Toast.makeText(
                    this,
                    "${entry.file.name}\n${formatBytes(entry.file.length())}\n${entry.file.absolutePath}",
                    Toast.LENGTH_LONG,
                ).show()
            }
        }

        findViewById<View>(R.id.btn_browser_up).setOnClickListener {
            currentDir.parentFile?.let { navigateTo(it) }
        }
        findViewById<View>(R.id.btn_browser_home_models).setOnClickListener {
            navigateTo(File(ModelStorage.modelDir(this)))
        }
        findViewById<View>(R.id.btn_browser_root_sdcard).setOnClickListener {
            navigateTo(File(Environment.getExternalStorageDirectory().absolutePath))
        }
        findViewById<View>(R.id.btn_browser_root_external).setOnClickListener {
            val ext = getExternalFilesDir(null)
            if (ext != null) navigateTo(ext)
            else Toast.makeText(this, R.string.model_browser_external_unavailable, Toast.LENGTH_SHORT).show()
        }
        btnStorageAccess.setOnClickListener { openAllFilesAccessSettings() }
        findViewById<View>(R.id.btn_browser_use_folder).setOnClickListener { onUseCurrentFolder() }

        navigateTo(File(ModelStorage.modelDir(this)))
    }

    override fun onResume() {
        super.onResume()
        refreshStorageAccessButton()
    }

    private fun hasAllFilesAccess(): Boolean =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Environment.isExternalStorageManager()
        } else {
            true
        }

    private fun refreshStorageAccessButton() {
        btnStorageAccess.visibility = if (hasAllFilesAccess()) View.GONE else View.VISIBLE
    }

    private fun openAllFilesAccessSettings() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return
        try {
            val intent = Intent(
                Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                Uri.parse("package:$packageName"),
            )
            startActivity(intent)
        } catch (_: Throwable) {
            startActivity(Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION))
        }
    }

    private fun navigateTo(dir: File) {
        val target = try {
            dir.canonicalFile
        } catch (_: Throwable) {
            dir.absoluteFile
        }
        if (!target.exists() || !target.isDirectory || !target.canRead()) {
            Toast.makeText(this, getString(R.string.model_browser_cannot_open, target.absolutePath), Toast.LENGTH_SHORT).show()
            return
        }
        currentDir = target
        refresh()
    }

    private fun refresh() {
        tvPath.text = currentDir.absolutePath
        refreshStorageAccessButton()
        entries.clear()

        val children = currentDir.listFiles()?.toList().orEmpty()
        val dirs = children.filter { it.isDirectory && it.canRead() }.sortedBy { it.name.lowercase(Locale.ROOT) }
        val files = children.filter { it.isFile }.sortedBy { it.name.lowercase(Locale.ROOT) }

        for (d in dirs) {
            val modelCount = analyzeFolderModels(d).size
            val ggufCount = countGgufs(d)
            val hasExperts = File(d, "experts-htp-tiled").isDirectory
            val detail = buildString {
                append(if (modelCount > 0) getString(R.string.model_browser_model_badge, modelCount) else getString(R.string.model_browser_dir_label))
                if (ggufCount > 0) append(" · $ggufCount GGUF")
                if (hasExperts) append(" · experts-htp-tiled")
            }
            entries.add(Entry(d, true, detail, modelCount > 0))
        }
        for (f in files) {
            val lower = f.name.lowercase(Locale.ROOT)
            val isGguf = lower.endsWith(".gguf")
            val detail = buildString {
                append(formatBytes(f.length()))
                if (isGguf) append(" · GGUF")
                if (lower.endsWith(".gguf") && lower.contains("mmproj")) append(" · vision")
                if (lower.contains("dflash") || lower.contains("dspark") || lower.contains("draft")) append(" · draft")
            }
            entries.add(Entry(f, false, detail, isGguf))
        }

        adapter.notifyDataSetChanged()
        tvEmpty.visibility = if (entries.isEmpty()) View.VISIBLE else View.GONE

        val candidates = analyzeFolderModels(currentDir)
        val summary = buildString {
            append(getString(R.string.model_browser_summary_counts, dirs.size, files.size))
            if (candidates.isNotEmpty()) {
                append(" · ")
                append(getString(R.string.model_browser_summary_models, candidates.joinToString(", ") { it.model.displayName }))
            }
            if (!hasAllFilesAccess() && currentDir.absolutePath.startsWith("/storage")) {
                append(" · ")
                append(getString(R.string.model_browser_storage_limited))
            }
        }
        tvSummary.text = summary
    }

    private fun countGgufs(dir: File): Int {
        val roots = listOf(dir, File(dir, "models"))
        var count = 0
        for (root in roots) {
            root.listFiles()?.forEach { f ->
                if (f.isFile && f.name.lowercase(Locale.ROOT).endsWith(".gguf")) count++
            }
        }
        return count
    }

    private fun candidateModelsIn(dir: File): List<ModelInfo> {
        val models = ModelInfo.ALL_KNOWN_MODELS
        val result = LinkedHashSet<ModelInfo>()
        // Exact directory-name match first (e.g. files/models/qwen4-35b-a3b-q40).
        models.firstOrNull { !it.isImage && it.effectiveDirName == dir.name }?.let { result.add(it) }
        val directFiles = (dir.listFiles()?.filter { it.isFile }.orEmpty() +
            File(dir, "models").listFiles()?.filter { it.isFile }.orEmpty())
        for (model in models) {
            if (model.isImage || model.isTts) continue
            val ggufName = File(model.ggufFileName).name
            if (directFiles.any { it.name == ggufName }) {
                result.add(model)
            }
        }
        return result.toList()
    }

    private fun analyzeFolderModels(dir: File): List<Candidate> {
        val out = mutableListOf<Candidate>()
        val own = candidateModelsIn(dir)
        if (own.isNotEmpty()) {
            if (own.size == 1 || dir.name in own.map { it.effectiveDirName }) {
                // Prefer exact dir-name match when multiple catalog entries share a GGUF.
                val exact = own.firstOrNull { it.effectiveDirName == dir.name }
                if (exact != null) out.add(Candidate(exact, dir))
                else own.forEach { out.add(Candidate(it, dir)) }
            } else {
                own.forEach { out.add(Candidate(it, dir)) }
            }
        }
        // If the user selected the models root, offer direct child model dirs too.
        if (out.isEmpty() || dir.absolutePath == File(ModelStorage.modelDir(this)).absolutePath) {
            dir.listFiles()?.filter { it.isDirectory }?.sortedBy { it.name }?.forEach { child ->
                val exact = ModelInfo.ALL_KNOWN_MODELS.firstOrNull { !it.isImage && it.effectiveDirName == child.name }
                if (exact != null && out.none { it.model.id == exact.id && it.sourceDir == child }) {
                    out.add(Candidate(exact, child))
                }
            }
        }
        return out
    }

    private fun onUseCurrentFolder() {
        val candidates = analyzeFolderModels(currentDir)
        if (candidates.isEmpty()) {
            val ggufs = listOf(currentDir, File(currentDir, "models")).flatMap { root ->
                root.listFiles()?.filter { it.isFile && it.name.lowercase(Locale.ROOT).endsWith(".gguf") }.orEmpty()
            }
            val detail = if (ggufs.isEmpty()) {
                getString(R.string.model_browser_no_gguf)
            } else {
                getString(R.string.model_browser_no_catalog_match, ggufs.joinToString("\n") { "• ${it.name}" })
            }
            AlertDialog.Builder(this)
                .setTitle(R.string.model_browser_not_model_title)
                .setMessage(detail)
                .setPositiveButton(android.R.string.ok, null)
                .show()
            return
        }
        if (candidates.size == 1) {
            confirmLink(candidates.first())
        } else {
            val labels = candidates.map { "${it.model.displayName}\n${it.sourceDir.absolutePath}" }.toTypedArray()
            AlertDialog.Builder(this)
                .setTitle(R.string.model_browser_choose_model_title)
                .setItems(labels) { _, which -> confirmLink(candidates[which]) }
                .setNegativeButton(android.R.string.cancel, null)
                .show()
        }
    }

    private fun confirmLink(candidate: Candidate) {
        val model = candidate.model
        val source = candidate.sourceDir
        val target = File(ModelStorage.modelDir(this), model.effectiveDirName)

        val targetIsLink = try {
            Files.isSymbolicLink(target.toPath())
        } catch (_: Throwable) {
            false
        }
        val sameAsTarget = try {
            target.exists() && target.canonicalFile == source.canonicalFile
        } catch (_: Throwable) {
            false
        }

        if (sameAsTarget && !targetIsLink) {
            // Already the app's own model directory: simply select it.
            selectModel(model)
            return
        }
        if (target.exists() && !targetIsLink) {
            AlertDialog.Builder(this)
                .setTitle(R.string.model_browser_already_installed_title)
                .setMessage(getString(R.string.model_browser_already_installed_message, model.displayName, target.absolutePath))
                .setPositiveButton(R.string.model_browser_select_existing) { _, _ -> selectModel(model) }
                .setNegativeButton(android.R.string.cancel, null)
                .show()
            return
        }

        val message = getString(
            R.string.model_browser_link_confirm_message,
            model.displayName,
            model.effectiveDirName,
            source.absolutePath,
        )
        AlertDialog.Builder(this)
            .setTitle(R.string.model_browser_link_confirm_title)
            .setMessage(message)
            .setPositiveButton(R.string.model_browser_link_action) { _, _ -> linkFolder(model, source, target, targetIsLink) }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    private fun linkFolder(model: ModelInfo, source: File, target: File, targetIsLink: Boolean) {
        try {
            val root = File(ModelStorage.modelDir(this))
            if (!root.exists()) root.mkdirs()
            if (targetIsLink) {
                Files.delete(target.toPath())
            }
            Os.symlink(source.absolutePath, target.absolutePath)
            ModelStorage.invalidateLocalFilesPresence(model.id)
            ModelStorage.markLocalFilesPresence(model.id, true)
            LlamaEngine.setSelectedModel(this, model.id)
            Toast.makeText(
                this,
                getString(R.string.model_browser_link_success, model.displayName),
                Toast.LENGTH_LONG,
            ).show()
            setResult(RESULT_OK)
            navigateTo(target)
        } catch (e: Throwable) {
            AlertDialog.Builder(this)
                .setTitle(R.string.model_browser_link_failed_title)
                .setMessage(e.message ?: e.javaClass.simpleName)
                .setPositiveButton(android.R.string.ok, null)
                .show()
        }
    }

    private fun selectModel(model: ModelInfo) {
        LlamaEngine.setSelectedModel(this, model.id)
        Toast.makeText(
            this,
            getString(R.string.model_browser_selected, model.displayName),
            Toast.LENGTH_LONG,
        ).show()
        setResult(RESULT_OK)
        finish()
    }

    private fun formatBytes(bytes: Long): String {
        if (bytes < 1024) return "$bytes B"
        val units = arrayOf("KiB", "MiB", "GiB", "TiB")
        var value = bytes.toDouble()
        var idx = -1
        while (value >= 1024.0 && idx < units.lastIndex) {
            value /= 1024.0
            idx++
        }
        return String.format(Locale.US, "%.1f %s", value, units[idx])
    }

    private inner class EntriesAdapter : BaseAdapter() {
        override fun getCount(): Int = entries.size
        override fun getItem(position: Int): Any = entries[position]
        override fun getItemId(position: Int): Long = position.toLong()

        override fun getView(position: Int, convertView: View?, parent: ViewGroup?): View {
            val view = convertView ?: LayoutInflater.from(this@ModelFolderBrowserActivity)
                .inflate(R.layout.item_browser_entry, parent, false)
            val entry = entries[position]
            val tvName = view.findViewById<TextView>(R.id.tv_entry_name)
            val tvDetail = view.findViewById<TextView>(R.id.tv_entry_detail)
            tvName.text = if (entry.isDir) "${entry.file.name}/" else entry.file.name
            tvDetail.text = if (entry.isDir && entry.file.name == "..") "" else entry.subtitle
            if (entry.isDir) {
                tvName.setTextColor(getColor(if (entry.isModelBundle) R.color.local_api_lan_warning else R.color.settings_text_primary))
            } else {
                tvName.setTextColor(if (entry.isModelBundle) getColor(R.color.local_api_lan_warning) else Color.parseColor("#334155"))
            }
            return view
        }
    }
}
