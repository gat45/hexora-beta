#pragma once
// Experimental CPU-side Q4_0 tiled expert compute for CPU+HTP mix prototypes.
// Reads only caller-supplied resident tile pointers; no file I/O, no weight copy.
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <stdexcept>
#include <vector>

namespace hx_cpu {

inline float dot_tile(const unsigned char * p, unsigned rows, unsigned cols,
                      unsigned r, const float * x) {
    if (!p || !x || !rows || !cols || rows > 65536 || cols > 65536 ||
        (rows % 32) || (cols % 32) || r >= rows) {
        throw std::invalid_argument("hx_cpu shape");
    }
    float s = 0.0f;
    for (unsigned t = 0; t < cols / 32; ++t) {
        const unsigned char * b = p + 576ull * ((size_t)(r / 32) * (cols / 32) + t);
        const unsigned char * d = b + 512 + 2 * (r % 32);
        unsigned h = unsigned(d[0]) + 256u * unsigned(d[1]);
        unsigned e = (h >> 10) & 31u;
        unsigned m = h & 1023u;
        if (e == 31u) throw std::domain_error("hx_cpu fp16");
        float scale = std::ldexp(float(m + (e ? 1024u : 0u)), e ? int(e) - 25 : -24);
        float acc = 0.0f;
        for (unsigned j = 0; j < 16; ++j) {
            int z = b[32 * j + (r % 32)];
            acc += float((z & 15) - 8) * x[32 * t + 2 * j];
            acc += float((z >> 4) - 8) * x[32 * t + 2 * j + 1];
        }
        s += (h & 32768u ? -scale : scale) * acc;
    }
    return s;
}

// gate/up: rows=hidden, cols=width. down: rows=width, cols=hidden.
inline void expert_forward(const unsigned char * gate, const unsigned char * up,
                           const unsigned char * down, unsigned width, unsigned hidden,
                           const float * x, float * out,
                           float & t_gate, float & t_up, float & t_act, float & t_down) {
    (void)t_gate; (void)t_up; (void)t_act; (void)t_down;
    if (!gate || !up || !down || !x || !out || !width || !hidden ||
        (width % 32) || (hidden % 32) || width * hidden != 1048576u) {
        throw std::invalid_argument("hx_cpu expert geometry");
    }
    std::vector<float> tmp(hidden);
    for (unsigned i = 0; i < hidden; ++i) {
        float g = dot_tile(gate, hidden, width, i, x);
        float u = dot_tile(up, hidden, width, i, x);
        tmp[i] = (g / (1.0f + std::exp(-g))) * u;
    }
    for (unsigned i = 0; i < width; ++i) {
        out[i] = dot_tile(down, width, hidden, i, tmp.data());
    }
}

} // namespace hx_cpu
