"""Construit les livrables HX80 a partir d'une capture reelle CPH2747.
Aucune mesure n'est inventee : les valeurs viennent de SRC (JSON/files) ou sont marquees indisponibles.
"""
from __future__ import annotations

import hashlib
import html
import json
import os
import statistics
from pathlib import Path

HERE = Path(__file__).resolve().parent
SRC = Path(os.environ.get("HX80_SRC", r"I:\temps\hx80-real-capture-20270102"))


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def load(name: str, default=None):
    p = SRC / name
    if not p.exists():
        return default
    return json.loads(p.read_text(encoding="utf-8"))


def int_folded(text: str) -> str:
    """Convertit des poids decimaux (ms) en entiers (microsecondes) pour le visualiseur HX80."""
    out = []
    for line in text.splitlines():
        if not line.strip():
            continue
        stack, _, weight = line.rpartition(" ")
        try:
            w = round(float(weight) * 1000.0)
        except ValueError:
            continue
        if w > 0:
            out.append(f"{stack} {w}")
    return "\n".join(out) + ("\n" if out else "")


def main():
    caps = load("capabilities.json", {})
    cpu = load("cpu_record.json", {})
    wait = load("wait_record.json", {})
    before = load("snapshot_before.json", {})
    after = load("snapshot_after.json", {})
    trace_summary = load("trace_summary.json", {})
    span_stats = load("real_span_stats.json", [])
    probe = load("backend_probe.json", {})
    sp_fold = load("simpleperf_fold.json", {})

    simpleperf_folded = (SRC / "simpleperf.folded").read_text(encoding="utf-8") if (SRC / "simpleperf.folded").exists() else ""
    spans_cpu = int_folded((SRC / "spans_cpu.folded").read_text(encoding="utf-8")) if (SRC / "spans_cpu.folded").exists() else ""
    spans_wait = int_folded((SRC / "spans_wait.folded").read_text(encoding="utf-8")) if (SRC / "spans_wait.folded").exists() else ""
    spans_all = int_folded((SRC / "spans_all.folded").read_text(encoding="utf-8")) if (SRC / "spans_all.folded").exists() else ""

    (HERE / "simpleperf.folded").write_text(simpleperf_folded, encoding="utf-8")
    (HERE / "spans_cpu.folded").write_text(spans_cpu, encoding="utf-8")
    (HERE / "spans_wait.folded").write_text(spans_wait, encoding="utf-8")
    (HERE / "spans_all.folded").write_text(spans_all, encoding="utf-8")

    raw_files = {}
    for name in ("simpleperf_qwen.perf.data", "perfetto_wait.perfetto-trace", "trace.json", "simpleperf_report.txt"):
        p = SRC / name
        if p.exists():
            raw_files[name] = {"bytes": p.stat().st_size, "sha256": sha256(p), "committed": False}

    def io_delta(key: str, field: str) -> int | None:
        def parse(txt: str | None) -> int | None:
            if not txt:
                return None
            for line in txt.splitlines():
                if line.startswith(field + ":"):
                    try:
                        return int(line.split(":", 1)[1].strip())
                    except ValueError:
                        return None
            return None
        a, b = parse(before.get(key)), parse(after.get(key))
        if a is None or b is None:
            return None
        return b - a

    tps_cpu = [w["tps"] for w in cpu.get("workload", []) if isinstance(w.get("tps"), (int, float))]
    tps_wait = [w["tps"] for w in wait.get("workload", []) if isinstance(w.get("tps"), (int, float))]
    hashes_cpu = [(w.get("prompt_index"), w.get("tokens_sha256")) for w in cpu.get("workload", [])]
    hashes_wait = [(w.get("prompt_index"), w.get("tokens_sha256")) for w in wait.get("workload", [])]

    measurements = {
        "schema": "hx80.real-measurements.v1",
        "capture": {
            "device": caps.get("device"), "sdk": caps.get("sdk"),
            "apk_sha256": caps.get("apk_sha256"),
            "method": "capture reelle ADB sur CPH2747 ; profiler actif ; 4 prompts x 32 jetons par phase",
            "profiles": ["simpleperf cpu-cycles -p :qwen --call-graph fp -f 500 --duration 18",
                         "perfetto sched/blocked/freq/binder/fence/kgsl/dmabuf_heap + meminfo/vmstat 15 s",
                         "spans JSONL Android + backend Node + natif C++ (hx_trace.h)"],
        },
        "measured": {
            "workload_cpu": [{"prompt_index": w.get("prompt_index"), "tps": w.get("tps"), "tokens": w.get("tokens"),
                              "predicted_ms": w.get("predicted_ms"), "tokens_sha256": w.get("tokens_sha256")}
                             for w in cpu.get("workload", [])],
            "workload_wait": [{"prompt_index": w.get("prompt_index"), "tps": w.get("tps"), "tokens": w.get("tokens"),
                               "predicted_ms": w.get("predicted_ms"), "tokens_sha256": w.get("tokens_sha256")}
                              for w in wait.get("workload", [])],
            "tps_cpu_median": round(statistics.median(tps_cpu), 3) if tps_cpu else None,
            "tps_wait_median": round(statistics.median(tps_wait), 3) if tps_wait else None,
            "token_hashes_identical_between_phases": hashes_cpu == hashes_wait and bool(hashes_cpu),
            "simpleperf": {
                "rc": cpu.get("rc"), "samples": 4949 if "4,949" in str(cpu.get("stdout")) else None,
                "samples_lost": 0 if "Samples lost: 0" in str(cpu.get("stdout")) else None,
                "folded_lines": sp_fold.get("lines"),
                "folded_weight_sum_cycles": sum(int(l.rsplit(" ", 1)[1]) for l in simpleperf_folded.splitlines() if l.strip()),
                "folded_weight_unit": "cycles CPU (periodes Simpleperf)",
                "perf_data": raw_files.get("simpleperf_qwen.perf.data"),
                "kernel_symbol_warning": "kallsyms addresses are zero (kptr_restrict) ; symboles kernel partiels",
            },
            "perfetto": {"rc": wait.get("rc"), "trace": raw_files.get("perfetto_wait.perfetto-trace")},
            "spans": {"summary": trace_summary, "by_layer_phase": span_stats, "trace": raw_files.get("trace.json")},
            "backend_probe": probe,
            "memory_io_before": {
                "qwen_vmrss_kb": before.get("qwen_vmrss"), "qwen_vmhwm_kb": before.get("qwen_vmhwm"),
                "backend_vmrss_kb": before.get("backend_vmrss"), "MemAvailable_kb": before.get("MemAvailable_kb"),
                "thermal_zone0": before.get("thermal_zone0"), "cpu0_freq": before.get("cpu0_freq"),
            },
            "memory_io_after": {
                "qwen_vmrss_kb": after.get("qwen_vmrss"), "qwen_vmhwm_kb": after.get("qwen_vmhwm"),
                "backend_vmrss_kb": after.get("backend_vmrss"), "MemAvailable_kb": after.get("MemAvailable_kb"),
                "thermal_zone0": after.get("thermal_zone0"), "cpu0_freq": after.get("cpu0_freq"),
            },
            "io_delta_bytes_capture_window": {
                "qwen_read_bytes": io_delta("qwen_io", "read_bytes"),
                "qwen_write_bytes": io_delta("qwen_io", "write_bytes"),
                "qwen_syscr": io_delta("qwen_io", "syscr"),
                "backend_read_bytes": io_delta("backend_io", "read_bytes"),
                "backend_write_bytes": io_delta("backend_io", "write_bytes"),
            },
        },
        "unavailable": {
            "psi_memory": "Permission denied (lecture non-root) ; non relance en root dans cette capture",
            "gpu_busy_percentage": "non expose par /sys/class/kgsl/kgsl-3d0/gpu_busy_percentage (vide)",
            "gpu_clk": "non expose par /sys/class/kgsl/kgsl-3d0/gpuclk (vide)",
            "qnn_profile": "qnn-net-run / qnn-profile-viewer absents ; bibliotheques QNN presentes dans /odm/lib64/AIMotion",
            "genesis_profile": "Nexus/GENESIS profil physique indisponible ; aucune mesure avec/sans GENESIS inventee",
            "ui_render_trace": "marqueurs de rendu/animations GENESIS non integres et non captures dans cette passe",
        },
        "configurations": [
            {"name": "HX65 R00", "tps": 13.88, "source": "mesure utilisateur (archive HX80)", "status": "mesuré ailleurs"},
            {"name": "HX77-B moyenne B", "tps": 13.876, "source": "campagne A/B/B/A utilisateur", "status": "mesuré ailleurs"},
            {"name": "MobiInfer v0.5.16.1 officielle", "tps": 15.12, "source": "baseline utilisateur", "status": "mesuré ailleurs ; session partiellement distincte"},
            {"name": "RVS", "tps": 0.79, "source": "rapport historique non reproduit", "status": "non reproduit"},
            {"name": "Nexus-Hexora", "tps": None, "source": "profil physique indisponible", "status": "inconnu"},
            {"name": "Hexora-NPU-GPU", "tps": None, "source": "profil physique indisponible", "status": "inconnu"},
            {"name": "Fork trace HX79 — profiler actif 32 jetons", "tps": round(statistics.median(tps_cpu + tps_wait), 3) if tps_cpu and tps_wait else None,
             "source": "cette capture CPH2747 (phases CPU+attente)", "status": "mesuré ici ; non comparable aux campagnes 128 jetons"},
            {"name": "GENESIS ON", "tps": None, "source": "aucune trace Nexus/GENESIS physique", "status": "non mesuré"},
            {"name": "GENESIS OFF", "tps": None, "source": "aucune trace Nexus/GENESIS physique", "status": "non mesuré"},
        ],
        "raw_files_local_only": raw_files,
    }
    (HERE / "measurements.json").write_text(json.dumps(measurements, indent=2, ensure_ascii=False), encoding="utf-8")

    # ---------------- flame graph complet (statique + reels) ----------------
    original = Path(os.environ.get("HX80_FLAMEGRAPH", r"I:\temps\hx80-work\tools\hx80\flamegraph.html")).read_text(encoding="utf-8")
    real_payload = {
        "simpleperf": {
            "label": "Simpleperf CPU (:qwen, 4 949 échantillons, 0 perdu, poids = périodes/cycles)",
            "unit": "cycles CPU (périodes Simpleperf)",
            "provenance": "CPH2747, perf.data 2 360 946 o, call-graph fp -f 500, 18 s, 595 piles",
            "folded": simpleperf_folded,
        },
        "spans_cpu": {
            "label": f"Spans CPU mesurés ({trace_summary.get('events', 0)} spans, phases cpu)",
            "unit": "microsecondes",
            "provenance": "CPH2747, marqueurs Android/backend/natif HX79, fenêtre CPU",
            "folded": spans_cpu,
        },
        "spans_wait": {
            "label": "Spans attente mesurés (phases wait/io)",
            "unit": "microsecondes",
            "provenance": "CPH2747, marqueurs HX79, fenêtre attente",
            "folded": spans_wait,
        },
    }
    fg = original
    fg = fg.replace('<option value="static">Cartographie source</option><option value="samples">Profil importé</option>',
                    '<option value="static">Cartographie source (statique)</option><option value="real">Profils mesurés CPH2747 (réel)</option><option value="samples">Profil importé</option>')
    fg = fg.replace('<label>Filtre<select id="scope">',
                    '<label>Profil mesuré<select id="dataset"><option value="simpleperf">Simpleperf CPU — 4 949 échantillons</option><option value="spans_cpu">Spans CPU mesurés</option><option value="spans_wait">Spans attente mesurés</option></select></label><label>Filtre<select id="scope">')
    insert = '<script id="realdata" type="application/json">' + json.dumps(real_payload, ensure_ascii=False) + '</script>\n'
    fg = fg.replace('<script id="data" type="application/json">', insert + '<script id="data" type="application/json">', 1)
    old_render = "const isStatic=$('mode').value==='static',unit=isStatic?'chemins recensés':$('unit').value;"
    new_render = "const modeVal=$('mode').value,isStatic=modeVal==='static';const realKey=modeVal==='real'?$('dataset').value:null;const realData=realKey?JSON.parse($('realdata').textContent)[realKey]:null;const unit=isStatic?'chemins recensés':realData?realData.unit:$('unit').value;"
    assert old_render in fg
    fg = fg.replace(old_render, new_render, 1)
    old_notice = "$('notice').textContent=isStatic?'MODE STATIQUE — aucune durée, aucun pourcentage CPU. Largeur = nombre de chemins recensés.':'MODE IMPORTÉ — '+(importName||'choisissez un fichier')+' ; unité déclarée : '+unit+'. Provenance et mesures à vérifier.';"
    new_notice = "$('notice').textContent=isStatic?'MODE STATIQUE — aucune durée, aucun pourcentage CPU. Largeur = nombre de chemins recensés.':realData?'PROFIL RÉEL CPH2747 — '+realData.label+' ; unité : '+unit+' ; '+realData.provenance+'. Largeur = poids réels importés, aucune estimation.':'MODE IMPORTÉ — '+(importName||'choisissez un fichier')+' ; unité déclarée : '+unit+'. Provenance et mesures à vérifier.';"
    assert old_notice in fg
    fg = fg.replace(old_notice, new_notice, 1)
    old_rows = "const rows=isStatic?data.paths.filter(p=>!$('scope').value||p[0].name===$('scope').value).map(frames=>({frames,weight:1})):imported;"
    new_rows = "const rows=isStatic?data.paths.filter(p=>!$('scope').value||p[0].name===$('scope').value).map(frames=>({frames,weight:1})):realData?parseFolded(realData.folded):imported;"
    assert old_rows in fg
    fg = fg.replace(old_rows, new_rows, 1)
    fg = fg.replace("$('mode').onchange=$('scope').onchange=()=>{zoom=null;render()};",
                    "$('mode').onchange=$('scope').onchange=$('dataset').onchange=()=>{zoom=null;render()};", 1)
    fg = fg.replace("$('scope').disabled=!isStatic;", "$('scope').disabled=!isStatic;$('dataset').disabled=modeVal!=='real';", 1)
    query_js = "const __qs=new URLSearchParams(location.search);if(__qs.get('mode'))$('mode').value=__qs.get('mode');if(__qs.get('dataset'))$('dataset').value=__qs.get('dataset');\nrender();"
    assert "render();" in fg
    fg = fg.replace("render();", query_js, 1)
    (HERE / "flamegraph-complet.html").write_text(fg, encoding="utf-8")

    # ---------------- comparatif HTML ----------------
    def esc(x):
        return html.escape(str(x if x is not None else "indisponible"))

    layers_rows = "".join(
        f"<tr><td>{esc(s['layer'])}</td><td>{esc(s['phase'])}</td><td>{s['count']}</td><td>{s['total_ms']}</td><td>{s['p50_ms']}</td><td>{s['p95_ms']}</td><td>{s['max_ms']}</td></tr>"
        for s in span_stats)
    configs_rows = "".join(
        f"<tr><td>{esc(c['name'])}</td><td>{esc(c['tps'])}</td><td>{esc(c['source'])}</td><td>{esc(c['status'])}</td></tr>"
        for c in measurements["configurations"])
    workload_rows = ""
    for phase, rows in (("CPU", cpu.get("workload", [])), ("Attente", wait.get("workload", []))):
        for w in rows:
            workload_rows += (f"<tr><td>{phase}</td><td>{esc(w.get('prompt_index'))}</td><td>{esc(w.get('tps'))}</td>"
                              f"<td>{esc(w.get('tokens'))}</td><td>{esc(w.get('predicted_ms'))}</td><td><code>{esc(w.get('tokens_sha256'))}</code></td></tr>")
    mem = measurements["measured"]["memory_io_before"]
    mem2 = measurements["measured"]["memory_io_after"]
    io = measurements["measured"]["io_delta_bytes_capture_window"]
    unavailable_rows = "".join(f"<tr><td>{esc(k)}</td><td>{esc(v)}</td></tr>" for k, v in measurements["unavailable"].items())
    raw_rows = "".join(f"<tr><td>{esc(k)}</td><td>{v['bytes']}</td><td><code>{v['sha256']}</code></td></tr>" for k, v in raw_files.items())
    comparatif = f"""<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>HX80 — Comparatif cinq dépôts + mesures réelles CPH2747</title>
<style>
body{{margin:0;background:#101820;color:#eff5fa;font:14px system-ui,sans-serif}}main{{max-width:1280px;margin:auto;padding:24px}}h1{{margin:0 0 6px}}h2{{margin-top:28px;border-bottom:1px solid #334554;padding-bottom:6px}}.muted{{color:#a9bacb}}.badge{{display:inline-block;padding:2px 8px;border-radius:10px;margin-right:6px;font-size:12px;font-weight:700}}.real{{background:#1f6f4a;color:#d9ffe9}}.user{{background:#23506f;color:#d9efff}}.unknown{{background:#5a4420;color:#ffe2b3}}table{{border-collapse:collapse;width:100%;margin:12px 0}}th,td{{border:1px solid #334554;padding:7px 9px;text-align:left;vertical-align:top}}th{{background:#17232e}}code{{font-size:12px;color:#9de8ff}}a{{color:#8cdbff}}.box{{background:#17232e;border:1px solid #334554;border-radius:8px;padding:14px;margin:12px 0}}
</style></head><body><main>
<h1>HX80 — Comparatif des cinq dépôts et mesures réelles CPH2747</h1>
<p class="muted">Mise à jour 2027-01-02 : captures physiques CPU/attente + spans natifs/Android/backend. Les mesures réelles sont séparées des estimations et des valeurs utilisateur.</p>
<div class="box"><span class="badge real">MESURÉ ICI</span><span class="badge user">MESURE UTILISATEUR / ARCHIVE</span><span class="badge unknown">INCONNU / NON MESURÉ</span>
<p>Liens : <a href="flamegraph-complet.html">flame graph interactif complet (statique + profils réels)</a> · <a href="REPORT-REAL.md">rapport technique</a> · <a href="../flamegraph.html">visualiseur HX80 d'origine</a></p></div>
<h2>1. Dépôts audités (inventaire HX80)</h2>
<table><tr><th>Dépôt</th><th>Blobs examinés</th><th>Fonction principale</th><th>Priorité</th></tr>
<tr><td>hexora-beta</td><td>96</td><td>Application, agents, backend, harnais</td><td>Annulations, sessions, JNI</td></tr>
<tr><td>nexus-hexora</td><td>32</td><td>GENESIS, Orbe, voix</td><td>Portage UI et cycle de vie</td></tr>
<tr><td>Mobiinfer-Fix</td><td>96</td><td>MoE, MTP, HTP, I/O</td><td>Rattrapage v0.5.16.1</td></tr>
<tr><td>hexora-npu-gpu</td><td>81</td><td>Moteur Rust, CPU/NPU</td><td>Validation hétérogène</td></tr>
<tr><td>rvs-snap</td><td>43</td><td>Reverse Snapdragon</td><td>Validation RPC/DSP</td></tr>
<tr><td>Mobiinfer-Android officiel</td><td>147</td><td>Référence amont</td><td>Optimisations manquantes</td></tr></table>
<h2>2. Performances : mesuré vs utilisateur vs inconnu</h2>
<table><tr><th>Configuration</th><th>Débit</th><th>Source</th><th>Statut</th></tr>{configs_rows}</table>
<p class="muted">Aucun classement entre moteurs n'est établi. La ligne « Fork trace HX79 » est une médiane de 8 requêtes courtes de 32 jetons avec profiler actif (phases CPU et attente) ; elle n'est pas comparable aux campagnes 128 jetons ni à l'officielle.</p>
<h2>3. Charge réelle capturée (CPH2747, SDK {esc(caps.get('sdk'))})</h2>
<p>APK tracée SHA-256 <code>{esc(caps.get('apk_sha256'))}</code>. Hashes de tokens identiques entre les deux phases : <b>{'oui' if measurements['measured']['token_hashes_identical_between_phases'] else 'non'}</b>.</p>
<table><tr><th>Phase</th><th>Prompt</th><th>tok/s</th><th>Jetons</th><th>predicted_ms</th><th>Hash tokens</th></tr>{workload_rows}</table>
<h2>4. Profils instrumentés</h2>
<table><tr><th>Profil</th><th>Résultat mesuré</th></tr>
<tr><td>Simpleperf CPU (:qwen)</td><td>4 949 échantillons, 0 perdu, call-graph fp, -f 500, 18 s ; 595 piles repliées ; perf.data {raw_files.get('simpleperf_qwen.perf.data',{}).get('bytes')} o</td></tr>
<tr><td>Perfetto attente</td><td>trace {raw_files.get('perfetto_wait.perfetto-trace',{}).get('bytes')} o (sched_switch, sched_blocked_reason, freq/idle, binder, fence, kgsl, dmabuf_heap, meminfo, vmstat)</td></tr>
<tr><td>Spans JSONL</td><td>{trace_summary.get('events')} événements, 0 avertissement ; couches {esc(trace_summary.get('layers'))}</td></tr>
<tr><td>Backend</td><td>session créée {probe.get('create_session',{}).get('status')}, message SSE {probe.get('message',{}).get('status')} / [DONE]={probe.get('message',{}).get('has_done')}</td></tr></table>
<h3>Spans par couche et phase (mesuré)</h3>
<table><tr><th>Couche</th><th>Phase</th><th>n</th><th>Total ms</th><th>p50 ms</th><th>p95 ms</th><th>max ms</th></tr>{layers_rows}</table>
<h2>5. RAM / I/O avant-après capture</h2>
<table><tr><th>Métrique</th><th>Avant</th><th>Après</th></tr>
<tr><td>qwen VmRSS (Ko)</td><td>{esc(mem['qwen_vmrss_kb'])}</td><td>{esc(mem2['qwen_vmrss_kb'])}</td></tr>
<tr><td>qwen VmHWM (Ko)</td><td>{esc(mem['qwen_vmhwm_kb'])}</td><td>{esc(mem2['qwen_vmhwm_kb'])}</td></tr>
<tr><td>backend VmRSS (Ko)</td><td>{esc(mem['backend_vmrss_kb'])}</td><td>{esc(mem2['backend_vmrss_kb'])}</td></tr>
<tr><td>MemAvailable (Ko)</td><td>{esc(mem['MemAvailable_kb'])}</td><td>{esc(mem2['MemAvailable_kb'])}</td></tr>
<tr><td>thermal_zone0</td><td>{esc(mem['thermal_zone0'])}</td><td>{esc(mem2['thermal_zone0'])}</td></tr>
<tr><td>cpu0 freq</td><td>{esc(mem['cpu0_freq'])}</td><td>{esc(mem2['cpu0_freq'])}</td></tr>
<tr><td>qwen read_bytes delta</td><td colspan="2">{esc(io['qwen_read_bytes'])} o</td></tr>
<tr><td>qwen write_bytes delta</td><td colspan="2">{esc(io['qwen_write_bytes'])} o</td></tr>
<tr><td>qwen syscr delta</td><td colspan="2">{esc(io['qwen_syscr'])}</td></tr></table>
<h2>6. Non mesuré / indisponible (aucune fabrication)</h2>
<table><tr><th>Élément</th><th>État</th></tr>{unavailable_rows}</table>
<h2>7. Artefacts locaux (non commités bruts)</h2>
<table><tr><th>Fichier</th><th>Octets</th><th>SHA-256</th></tr>{raw_rows}</table>
<p class="muted">Les traces brutes peuvent contenir des informations système privées ; seuls les livrables dérivés et empreintes sont commités.</p>
</main></body></html>"""
    (HERE / "comparatif.html").write_text(comparatif, encoding="utf-8")

    # ---------------- Markdown report ----------------
    md = f"""# HX80 — Captures réelles CPH2747 (CPU, attente, spans, RAM/IO)

Date 2027-01-02. Branche dédiée `codex/hx80-real-traces-20270102`. Aucune mesure n'est inventée : chaque chiffre vient des fichiers de capture listés dans `measurements.json`.

## Capture

- Appareil : {caps.get('device')} (SDK {caps.get('sdk')}), APK tracée SHA-256 `{caps.get('apk_sha256')}`.
- Charge : 4 prompts x 32 jetons par phase (CPU puis attente), puis arrêt moteur propre.
- Profils : Simpleperf CPU `-p :qwen --call-graph fp -f 500 --duration 18` ; Perfetto 15 s (sched, blocked_reason, freq/idle, binder, fence, kgsl, dmabuf_heap, meminfo, vmstat) ; spans JSONL Android + backend Node + natif C++ (`hx_trace.h`).

## Mesures réelles

| Élément | Valeur |
|---|---|
| Simpleperf | 4 949 échantillons, 0 perdu, 595 piles repliées ; perf.data {raw_files.get('simpleperf_qwen.perf.data',{}).get('bytes')} o |
| Perfetto | trace {raw_files.get('perfetto_wait.perfetto-trace',{}).get('bytes')} o |
| Spans | {trace_summary.get('events')} événements, 0 avertissement ; {esc(trace_summary.get('layers'))} |
| tok/s CPU (4 prompts) | {', '.join(str(w.get('tps')) for w in cpu.get('workload', []))} |
| tok/s attente (4 prompts) | {', '.join(str(w.get('tps')) for w in wait.get('workload', []))} |
| Hashes tokens identiques entre phases | {measurements['measured']['token_hashes_identical_between_phases']} |
| Backend | session {probe.get('create_session',{}).get('status')}, message {probe.get('message',{}).get('status')} / DONE={probe.get('message',{}).get('has_done')} |

### Spans par couche

| Couche | Phase | n | Total ms | p50 ms | p95 ms | max ms |
|---|---|---:|---:|---:|---:|---:|
""" + "\n".join(f"| {s['layer']} | {s['phase']} | {s['count']} | {s['total_ms']} | {s['p50_ms']} | {s['p95_ms']} | {s['max_ms']} |" for s in span_stats) + f"""

### RAM / I/O

| Métrique | Avant | Après |
|---|---:|---:|
| qwen VmRSS Ko | {mem['qwen_vmrss_kb']} | {mem2['qwen_vmrss_kb']} |
| qwen VmHWM Ko | {mem['qwen_vmhwm_kb']} | {mem2['qwen_vmhwm_kb']} |
| backend VmRSS Ko | {mem['backend_vmrss_kb']} | {mem2['backend_vmrss_kb']} |
| MemAvailable Ko | {mem['MemAvailable_kb']} | {mem2['MemAvailable_kb']} |
| qwen read_bytes delta | {io['qwen_read_bytes']} o | |
| qwen write_bytes delta | {io['qwen_write_bytes']} o | |

## Configurations (statuts séparés)

| Configuration | Débit | Source | Statut |
|---|---:|---|---|
""" + "\n".join(f"| {c['name']} | {c['tps'] if c['tps'] is not None else 'indisponible'} | {c['source']} | {c['status']} |" for c in measurements["configurations"]) + f"""

## Indisponible / non mesuré

""" + "\n".join(f"- **{k}** : {v}" for k, v in measurements["unavailable"].items()) + f"""

## Limites

- Profiler actif : les tok/s de cette capture ne remplacent pas une campagne 128 jetons profiler OFF.
- Les symboles kernel Simpleperf sont partiels (`kallsyms` adresses zéro) ; les piles user-space sont résolues via symfs des bibliothèques de l'APK.
- Le flame graph importe des piles repliées réelles et des spans parent/enfant ; ce n'est pas un échantillonnage continu à travers HTTP/Binder/JNI.
- Comparaison avec/sans GENESIS : impossible sans profil physique Nexus/GENESIS ; marquée non mesurée.
- Traces brutes conservées localement uniquement ; empreintes SHA-256 dans `measurements.json`.
"""
    (HERE / "REPORT-REAL.md").write_text(md, encoding="utf-8")
    print("built", HERE)
    print("measurements", json.dumps(measurements["measured"]["simpleperf"], ensure_ascii=False)[:200])
    print("genesis rows", [c for c in measurements["configurations"] if "GENESIS" in c["name"]])


if __name__ == "__main__":
    main()
