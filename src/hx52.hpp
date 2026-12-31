#pragma once
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#if defined(__linux__)
#include <sys/mman.h>
#include <unistd.h>
#endif

namespace hx52 {
// One serialized launch/collect pair per BatchFlight. Blood compiles the
// policy into a table indexed by two measured cost buckets. No host RPC.
struct Cell {
    int64_t us[3] = {};
    bool blocked[3] = {};
    unsigned visits = 0;
    int bucket(int route) const {
        if (blocked[route]) return 11;
        if (!us[route]) return 12;
        return int(std::min<int64_t>(10, 10 * us[route] / std::max<int64_t>(1, us[0])));
    }
};

struct Router {
    std::array<Cell,80> cells{};
    char policy[169]{};
    FILE *log = nullptr;
    char *mapped = nullptr;
    size_t cursor = 0;
    static constexpr size_t limit = 512*1024;
    int layer = -1, rows = 0, choice = 0, index = -1;
    uint64_t epoch = 0;
    int64_t start = 0;
    bool pending = false;
    Router() {
        const char *protect = std::getenv("LLAMA_MOE_PREFILL_PROTECT_DECODE");
        if (protect && std::strcmp(protect,"0")) return;
        const char *table = std::getenv("HEXORA_HX52_TABLE");
        const char *path = std::getenv("HEXORA_HX52_TRACE");
        if (!table || !path || !*path || std::strlen(table)!=sizeof(policy) ||
            std::strspn(table,"012")!=sizeof(policy)) return;
        std::memcpy(policy,table,sizeof(policy));
        const char *test=std::getenv("HEXORA_HX54_CASE");
        if (test && !std::strcmp(test,"T4")) {
#if defined(__linux__)
            log=std::fopen(path,"w+x");
            if (!log) return;
            if (!ftruncate(fileno(log),limit)) {
                void *p=mmap(nullptr,limit,PROT_READ|PROT_WRITE,MAP_SHARED,fileno(log),0);
                if (p!=MAP_FAILED) { mapped=static_cast<char*>(p); return; }
            }
            std::fclose(log);
            log=nullptr;
#endif
            return;
        }
        log = std::fopen(path,"wx");
    }
    Router(const Router &) = delete;
    Router &operator=(const Router &) = delete;
    ~Router() {
#if defined(__linux__)
        if (mapped) munmap(mapped,limit);
#endif
        if (log) std::fclose(log);
    }

    Cell &cell() { return cells[size_t(layer+(rows-1)*40)]; }
    int begin(uint64_t e,int l,int n,int64_t now) {
        if (!log || l<0 || l>=40 || n<1 || n>2) return 0;
        epoch=e; layer=l; rows=n; start=now; pending=true;
        auto &c=cell();
        index=-1;
        choice=0;
        // First visit and every eighth visit refresh the HTP control.
        if (c.us[0] && c.visits%8) {
            index=c.bucket(1)*13+c.bucket(2);
            const int next=policy[index]-'0';
            if (!c.blocked[next]) choice=next;
        }
        ++c.visits;
        return choice;
    }
    bool matches(uint64_t e,int l,int n) const {
        return pending && epoch==e && layer==l && rows==n;
    }
    void finish(bool exact,int64_t join,int64_t done) {
        auto &c=cell();
        auto &t=c.us[choice];
        const auto dt=std::max<int64_t>(1,done-start);
        if (!exact && choice) c.blocked[choice]=true;
        if (exact) t=t ? (3*t+dt+2)/4 : dt;
        char line[320];
        const int len=std::snprintf(line,sizeof(line),"HX52 epoch=%llu layer=%d rows=%d index=%d choice=%d used=%d exact=%d window_us=%lld collect_us=%lld elapsed_us=%lld\n",
            (unsigned long long)epoch,layer,rows,index,choice,exact?choice:0,int(exact),
            (long long)(join-start),(long long)(done-join),(long long)(done-start));
        if (len>0 && size_t(len)<sizeof(line)) {
            if (mapped) {
                if (size_t(len)<=limit-cursor) {
                    std::memcpy(mapped+cursor,line,size_t(len));
                    cursor+=size_t(len);
                }
            } else {
                std::fputs(line,log);
                std::fflush(log);
            }
        }
        pending=false;
    }
};

// The caller already copied HTP's eight outputs. Check the entire batch
// before substituting either row. A single unequal bit keeps all HTP values.
template<class Batch>
bool commit(float *out,size_t width,int rows,const Batch &batch) {
    if (!out || !width || rows<1 || rows>2 || batch.size()!=size_t(rows)) return false;
    for (int i=0;i<rows;++i) {
        const auto &pair=batch[i].pair;
        if (pair.size()!=2*width) return false;
        for (float v:pair) if (!std::isfinite(v)) return false;
        if (std::memcmp(out+(8*i+6)*width,pair.data(),2*width*sizeof(float))) return false;
    }
    for (int i=0;i<rows;++i)
        std::memcpy(out+(8*i+6)*width,batch[i].pair.data(),2*width*sizeof(float));
    return true;
}
} // namespace hx52
