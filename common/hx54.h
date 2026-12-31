#pragma once
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cstddef>
#include <algorithm>
#include <array>
#include <cmath>
#include <utility>
#include <cstdint>
#if defined(__ANDROID__)
#include <dlfcn.h>
#endif

// Opt-in, one cold process and one completion. Separate DSOs append whole lines.
namespace hx54 {
inline const char *path() {
    static const char *const p = std::getenv("HEXORA_HX54_TRACE");
    return p && *p ? p : nullptr;
}
inline bool is(const char *test) {
    const char *t = std::getenv("HEXORA_HX54_CASE");
    return path() && t && !std::strcmp(t,test);
}
#if defined(__clang__)
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wformat-security"
#elif defined(__GNUC__)
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wformat-security"
#endif
template<size_t N, class... A> inline void emit(const char (&fmt)[N],A... args) {
    if (!path()) return;
    if (FILE *f = std::fopen(path(),"a")) {
        std::fprintf(f,fmt,args...);
        std::fclose(f);
    }
}
#if defined(__clang__)
#pragma clang diagnostic pop
#elif defined(__GNUC__)
#pragma GCC diagnostic pop
#endif
inline unsigned long long fingerprint(const void *p,size_t n) {
    auto b = static_cast<const unsigned char *>(p);
    unsigned long long v=14695981039346656037ULL;
    for(size_t i=0;i<n;++i) v=(v^b[i])*1099511628211ULL;
    return v;
}
inline void logits(const float *v,int n,int pos,int draft,int sample,int replay) {
    if (!v || n<16) { emit("ERROR logits\n"); return; }
    std::array<std::pair<float,int>,16> best;
    best.fill({-INFINITY,0});
    for(int i=0;i<n;++i) {
        if (!std::isfinite(v[i])) { emit("ERROR nonfinite\n"); return; }
        std::pair<float,int> a{v[i],-i};
        if (a<=best.back()) continue;
        for(auto &b:best) if(a>b) std::swap(a,b);
    }
    char s[1024]={};
    size_t off=0;
    for (auto b:best) {
        int k=std::snprintf(s+off,sizeof(s)-off," %d:%.9g",-b.second,double(b.first));
        if(k<0 || size_t(k)>=sizeof(s)-off) return;
        off+=size_t(k);
    }
    emit("L %d %d %d %d %llu%s\n",pos,draft,sample,replay,fingerprint(v,n*sizeof(float)),s);
}
inline bool init_cl() {
#if defined(__ANDROID__)
    // Probe and retain one GPU context until process exit. Never submit work.
    static void *lib=dlopen("libOpenCL.so",RTLD_NOW|RTLD_LOCAL);
    if (!lib) return false;
    auto platforms=reinterpret_cast<int(*)(unsigned,void**,unsigned*)>(dlsym(lib,"clGetPlatformIDs"));
    auto devices=reinterpret_cast<int(*)(void*,uint64_t,unsigned,void**,unsigned*)>(dlsym(lib,"clGetDeviceIDs"));
    using Notify=void(*)(const char*,const void*,size_t,void*);
    auto create=reinterpret_cast<void*(*)(const intptr_t*,unsigned,void*const*,Notify,void*,int*)>(dlsym(lib,"clCreateContext"));
    void *p=nullptr,*d=nullptr;
    int err=-1;
    return platforms && devices && create && !platforms(1,&p,nullptr) && p &&
        !devices(p,4,1,&d,nullptr) && d && create(nullptr,1,&d,nullptr,nullptr,&err) && !err;
#else
    return false;
#endif
}
}
