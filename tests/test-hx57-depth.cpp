// Host-only regression for the #658 backport. No GGUF or DSP required.
#include "speculative-adaptive.h"
#include <cstdio>

int main() {
    common_speculative_io_adaptive_config cfg{};
    cfg.enabled = true;
    cfg.min_draft = 0;
    cfg.win_cap_max_window = 0; // Exercise the configured hard cap at every W.
    int pairs = 0;
    for (int w : {32, 80, 160, 256}) {
        for (int rows : {1, 2, 4, 8}) {
            common_speculative_io_adaptive_state a{}, b{};
            for (int i = 0; i < 128; ++i) {
                int k = a.plan_k(cfg, 6, w, rows);
                if (b.plan_k(cfg, 6, w, rows) != k || k > rows - 1 || k < 0) return 1;
                common_speculative_io_adaptive_observation x{};
                x.deterministic = true;
                x.window_width = w;
                x.window_max_rows = rows;
                x.n_expert = 256;
                x.n_kv = 64 + i * 64;
                x.k_verified = k;
                x.n_accepted = i % 3 ? 0 : k;
                x.d_unique = 0;
                x.step_ms = 0;
                a.observe(cfg, x, 6);
                x.d_unique = 300;
                x.d_miss = 282;
                x.d_io_ms = 250;
                x.step_ms = 400;
                x.draft_ms = 90;
                b.observe(cfg, x, 6);
                if (a.k_cur != b.k_cur || a.miss_rate_ema != b.miss_rate_ema ||
                    a.t_base_ema != b.t_base_ema || a.t_draft_cnt || b.t_draft_cnt ||
                    a.last_n_kv != x.n_kv || a.stats.n_updates != b.stats.n_updates) return 2;
                ++pairs;
            }
        }
    }
    auto io = common_speculative_io_adaptive_apply_lookup(cfg, [](const char * name) {
        return !std::strcmp(name, "LLAMA_SPEC_DEPTH_MODE") ? "io" : (const char *) nullptr;
    });
    if (!io.force_io) return 3;
    common_speculative_io_adaptive_state st{};
    common_speculative_io_adaptive_observation x{};
    x.deterministic = true;
    x.n_expert = 256;
    x.window_width = 80;
    x.window_max_rows = 8;
    st.observe(io, x, 6);
    if (st.has_io_sample) return 4;
    st.observe(cfg, x, 6);
    if (!st.has_io_sample || st.miss_rate_ema <= 0) return 5;
    std::printf("%d paired plans OK\n", pairs);
}
