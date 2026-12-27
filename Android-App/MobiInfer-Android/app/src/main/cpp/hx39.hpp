#pragma once
#include "ggml-backend-impl.h"
#include <dlfcn.h>
#include <cstdlib>
#include <cstring>
#include <string>

namespace hx39 {
inline const char * value(const char * key) {
    auto x = std::getenv(key);
    return x ? x : "-";
}
inline bool enabled(const char * key) { return !std::strcmp(value(key), "1"); }
inline std::string probe() {
    if (!enabled("HEXORA_OPENCL")) return "off";
    try {
        static const std::string result = []() -> std::string {
            // Pin for the process lifetime. Never mutate the global scheduler.
            void * h = dlopen("libhx39-opencl.so", RTLD_NOW | RTLD_LOCAL);
            if (!h) {
                auto e = dlerror();
                return std::string("dlopen_failed ") + (e ? e : "?");
            }
            using Init = ggml_backend_reg_t (*)();
            auto init = reinterpret_cast<Init>(dlsym(h, "ggml_backend_opencl_reg"));
            if (!init) init = reinterpret_cast<Init>(dlsym(h, "ggml_backend_init"));
            if (!init) return "export_missing";
            auto r = init();
            if (!r || r->api_version != GGML_BACKEND_API_VERSION) return "api_mismatch";
            auto & f = r->iface;
            if (!f.get_name || !f.get_device_count || !f.get_device) return "bad_iface";
            auto name = f.get_name(r);
            if (!name || std::strcmp(name,"OpenCL")) return "wrong_registry";
            if (!f.get_device_count(r)) return "no_device";
            auto d = f.get_device(r,0);
            if (!d || d->reg != r || !d->iface.get_description) return "bad_device";
            auto desc = d->iface.get_description(d);
            return std::string("enumerated device0=") + (desc ? desc : "?");
        }();
        return result;
    } catch (...) { return "exception"; }
}
}
