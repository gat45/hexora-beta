#pragma once
#include "hx52.hpp"
#include <array>
#include <utility>
#include <cmath>
#include <algorithm>
#include <chrono>
#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <future>
#include <mutex>
#include <memory>
#include <string>
#include <stdexcept>
#include <vector>
#include <sys/stat.h>
#include <unistd.h>
#include <cstdint>
namespace hx47 {
#ifndef HX47_CACHE_SLOTS
#define HX47_CACHE_SLOTS 32
#endif
constexpr unsigned M=589824, R=3*M, capacity=HX47_CACHE_SLOTS, N=capacity*R;
static_assert(capacity>=2 && capacity<=320, "cache capacity");
using IDs=std::array<int,8>;
inline void require(bool b,const char* why){if(!b)throw std::runtime_error(why);}
inline int mode(){
    auto a=std::getenv("HEXORA_OPENCL"),b=std::getenv("HEXORA_HX45");
    if(!a||std::strcmp(a,"1")||!b)return 0;
    return !std::strcmp(b,"mix62")?2:!std::strcmp(b,"serial62")?1:0;
}
inline int cpu_mode(){
    const char* e=std::getenv("HEXORA_CPU_MOE");
    if(!e)return 0;
    if(!std::strcmp(e,"mix71"))return 1;
    if(!std::strcmp(e,"mix62"))return 2;
    return 0;
}
inline int64_t us(){return std::chrono::duration_cast<std::chrono::microseconds>(
    std::chrono::steady_clock::now().time_since_epoch()).count();}
struct Object{
    uint64_t dev,ino;
    bool operator==(const Object&o)const{return dev==o.dev&&ino==o.ino;}
};
inline Object identify(int fd){
    struct stat s{};require(fd>=0&&!fstat(fd,&s)&&s.st_ino,"unidentified fd");
    return {uint64_t(s.st_dev),uint64_t(s.st_ino)};
}
// Opt in before context creation. Keep these settings fixed until teardown.
enum class Arm { off, htp, gpu, serial, parallel, oracle, resident, resident_oracle };
inline Arm arm() {
    static const Arm value=[] {
        const char *s=std::getenv("HEXORA_HX47_BENCH");
        if(!s || !*s || !std::strcmp(s,"off"))return Arm::off;
        if(!std::strcmp(s,"htp"))return Arm::htp;
        if(!std::strcmp(s,"gpu"))return Arm::gpu;
        if(!std::strcmp(s,"serial"))return Arm::serial;
        if(!std::strcmp(s,"parallel"))return Arm::parallel;
        if(!std::strcmp(s,"resident"))return Arm::resident;
        if(!std::strcmp(s,"resident_oracle"))return Arm::resident_oracle;
        if(!std::strcmp(s,"oracle"))return Arm::oracle;
        return Arm::off;
    }();
    return value;
}
inline bool dynamic_route(Arm a){return a==Arm::resident || a==Arm::resident_oracle;}
inline bool full_gpu(Arm a){return a==Arm::gpu || a==Arm::oracle;}
inline bool all_layers(){return arm()!=Arm::off && mode()!=0 && !cpu_mode();}
inline bool stages(){
    static const char *s=std::getenv("HEXORA_HX47_STAGES");
    static const bool enabled=s && !std::strcmp(s,"1");
    return all_layers() && arm()==Arm::oracle && enabled;
}
inline bool q8_oracle(){
    static const char *s=std::getenv("HEXORA_HX47_Q8");
    static const bool enabled=s && !std::strcmp(s,"1");
    return all_layers() && (arm()==Arm::oracle || dynamic_route(arm())) && enabled;
}
// Separate opt-in for resident validation and for an explicitly requested live benchmark.
inline bool hx59(){
    static const char *s=std::getenv("HEXORA_HX59");
    return s && q8_oracle() && ((arm()==Arm::resident_oracle && !std::strcmp(s,"oracle")) ||
        (arm()==Arm::resident && !std::strcmp(s,"bench")));
}
inline bool hx59_profile(){return hx59() && arm()==Arm::resident_oracle;}
inline bool hvx_silu_probe(){
    static const char *s=std::getenv("HEXORA_HX47_HVX_SILU");
    return (stages() || hx59()) && q8_oracle() && s && !std::strcmp(s,"1");
}
// Paired Gate/Up test only. Keep the original division for Down.
inline bool hvx_gate_probe(){
    static const char *s=std::getenv("HEXORA_HX47_HVX_GATE");
    return (stages() || hx59()) && q8_oracle() && s && !std::strcmp(s,"1");
}
inline size_t stage_planes(){return hvx_gate_probe()?12u:8u;}
// The last Qwen4 MoE can see only the selected outputs of a larger
// prefill. Never infer decode eligibility from the local tensor alone.
// For a full sweep reject a projected final layer before opening layer 0.
inline constexpr bool full_batch_rows(int64_t batch, int64_t local, int64_t outputs,
                                      bool projects_last) {
    return (batch == 1 || batch == 2) && local == batch &&
           (!projects_last || outputs == batch);
}
inline bool persistent(){
    const char *opt=std::getenv("HEXORA_HX47_CACHE");
    return all_layers() && (dynamic_route(arm()) || (opt && std::strcmp(opt,"multi")==0));
}
struct Route {
    int a=-1,b=-1;
    bool seed=false;
    bool hit()const{return a>=0 && b>=0 && !seed;}
};
struct Work{
    Route route;
    int layer=0;
    IDs ids{};
    std::array<int,2> pos{};
    std::array<unsigned,3> offset{};
    std::array<uint32_t,2> crc{};
    std::array<int,8> all_pos{};
    std::array<uint32_t,8> all_crc{};
    bool indexed=false;
    std::string path;
    std::vector<Object> htp;
    std::vector<float> x;
    unsigned hidden=0;
    uint64_t epoch=0;
    // Experimental CPU+HTP mode: caller holds resident pointers, no file/pread.
    unsigned cpu_n=0;
    std::array<std::array<const unsigned char*,3>,2> cpu{};
    std::vector<unsigned char> hx52_tiles;
    std::vector<unsigned char> seed_tiles; // owned snapshot, never borrow HTP pointers
    void validate()const{
        require(hidden&&!(hidden%32)&&x.size()%32==0&&
            uint64_t(hidden)*x.size()==1048576,"layout");
        for(int i=0;i<8;i++){
            require(ids[i]>=0&&ids[i]<256,"HX40 id");
            for(int j=0;j<i;j++)require(ids[i]!=ids[j],"duplicate id");
        }
        if(cpu_n){
            require(cpu_n==1||cpu_n==2,"HXCPU cpu count");
            for(unsigned j=0;j<cpu_n;j++)for(int f=0;f<3;f++)
                require(cpu[j][f]!=nullptr,"HXCPU resident pointer");
            return;
        }
        require(!path.empty()&&!htp.empty(),"HX47 path");
        require(pos[0]>=0&&pos[0]<256&&pos[1]>=0&&pos[1]<256&&pos[0]!=pos[1],"positions");
        for(int i=0;i<3;i++){
            require(offset[i]%M==0&&offset[i]<R,"matrix offset");
            for(int j=0;j<i;j++)require(offset[i]!=offset[j],"family collision");
        }
    }
};
// One model/device. LayerFiles binds each layer to an immutable record file.
struct Plan {
    std::array<unsigned,2> slot{capacity,capacity};
    std::array<bool,2> load{};
    unsigned misses=0,evicted=0,cross=0;
};
struct Cache {
    struct Entry { int pos=-1; uint32_t crc=0; bool indexed=false; uint64_t age=0; int layer=-1; uint64_t epoch=0; };
    std::array<Entry,capacity> cells{};
    uint64_t tick=0,replacements=0;
    Plan reserve(const Work&w,bool multi=false) {
        Plan p;
        std::array<bool,capacity> pinned{};
        // Claim both hits before placing any miss, including the second rank.
        for(unsigned i=0;i<2;i++) for(unsigned j=0;j<capacity;j++){
            auto &e=cells[j];
            if(e.layer!=w.layer || e.pos!=w.pos[i])continue;
            require(!pinned[j] && e.indexed==w.indexed &&
                    (!w.indexed||e.crc==w.crc[i]),"manifest changed");
            p.cross+=e.epoch!=w.epoch;
            pinned[j]=true;p.slot[i]=j;break;
        }
        for(unsigned i=0;i<2;i++)if(p.slot[i]==capacity){
            unsigned victim=capacity;
            for(unsigned j=0;j<capacity;j++)if(!pinned[j]){
                if(cells[j].pos<0){victim=j;break;}
                if(victim==capacity||cells[j].age<cells[victim].age)victim=j;
            }
            require(victim<capacity,"no GPU victim");
            p.evicted+=cells[victim].pos>=0;
            pinned[victim]=true;p.slot[i]=victim;p.load[i]=true;++p.misses;
        }
        // Scan-resistant insertion. Preserve a rotating hot set across the
        // 40-layer sweep, leaving room for same-batch pairs on the second row.
        constexpr uint64_t hot=uint64_t(1)<<63;
        constexpr unsigned limit=capacity-std::min(16u,capacity/2);
        for(unsigned i=0;i<2;i++){
            auto &e=cells[p.slot[i]];
            bool protect=false;
            if(multi && capacity>=8){
                if(!p.load[i]) protect=(e.age&hot) || e.epoch!=w.epoch;
                else protect=e.pos<0 ? p.slot[i]<limit : (++replacements%31==0);
            }
            e={w.pos[i],w.crc[i],w.indexed,(protect?hot:0)|++tick,w.layer,w.epoch};
            if(protect){
                unsigned count=0;
                Entry *oldest=nullptr;
                for(auto &x:cells)if(x.age&hot){
                    ++count;
                    if(!oldest || x.age<oldest->age)oldest=&x;
                }
                if(count>limit)oldest->age&=~hot;
            }
        }
        return p;
    }
};
// Distribute whole pairs evenly across layers. Cold fills never evict:
// 32 slots cover 16 layers, 80 cover 40, 160 give each layer two pairs.
inline unsigned seed_pairs(int layer){
    require(layer>=0 && layer<40,"resident layer");
    const unsigned pairs=std::min(80u,capacity/2);
    return ((layer+1)*pairs)/40-(layer*pairs)/40;
}
// Every exclusive resident removed saves one unique HTP request. Shared
// residents only save one when both rows omit them. Break shared ties by
// physical position so permutations of the two top-8s agree.
inline Route choose(const Cache &cache,const Work &w,const Work *other=nullptr){
    std::array<std::pair<int,int>,8> candidates{};
    unsigned count=0;
    for(int r=0;r<8;++r){
        const int pos=w.all_pos[r];
        require(pos>=0 && pos<256,"resident position");
        for(const auto &e:cache.cells){
            if(e.layer!=w.layer || e.pos!=pos)continue;
            require(e.indexed==w.indexed && (!w.indexed || e.crc==w.all_crc[r]),"resident manifest changed");
            const bool shared=other && std::find(other->all_pos.begin(),other->all_pos.end(),pos)!=other->all_pos.end();
            candidates[count++]={shared?256+pos:r,r};
            break;
        }
    }
    if(count<2)return {};
    std::partial_sort(candidates.begin(),candidates.begin()+2,candidates.begin()+count);
    const int a=candidates[0].second,b=candidates[1].second;
    require(w.all_pos[a]!=w.all_pos[b],"resident alias");
    return {std::min(a,b),std::max(a,b),false};
}
inline void select_pair(Work &w,Route route){
    require(route.a>=0 && route.a<route.b && route.b<8,"resident pair");
    w.route=route;
    w.pos={w.all_pos[route.a],w.all_pos[route.b]};
    w.crc={w.all_crc[route.a],w.all_crc[route.b]};
}
inline bool plan_rows(const Cache&cache,std::vector<Work>&batch,bool allow_seed=true){
    require(batch.size()==1 || batch.size()==2,"resident rows");
    const int layer=batch.front().layer;
    unsigned slots=0;
    for(const auto &e:cache.cells)if(e.layer==layer)++slots;
    bool work=false;
    for(auto &w:batch){
        require(w.layer==layer,"mixed resident layers");
        const Work *other=batch.size()==2?(&w==&batch[0]?&batch[1]:&batch[0]):nullptr;
        Route route=choose(cache,w,other);
        if(!slots && allow_seed && seed_pairs(layer)){
            // One cold task per batch. For 160 slots add the second pair
            // below in the same worker, using distinct ranks of this row.
            route={0,1,true};
            slots=2;
        }
        if(route.hit() || route.seed){select_pair(w,route);work=true;}
    }
    return work;
}
// Keep the rectangular row stride for speculative first-row tracking.
// Repeated IDs are coalesced by the slot manager before acquisition.
// A GPU rank in one row may still be a required HTP rank in the other.
struct Demand {
    unsigned mask=0, unique_before=0, unique_after=0;
    bool omitted(size_t i)const{return (mask & (1u<<i))!=0;}
    void verify(int row,const Route &r)const{
        const unsigned expected=r.hit()?((1u<<r.a)|(1u<<r.b)):0u;
        require(((mask>>(8*row))&255u)==expected,"HX47 GPU route changed after demand");
    }
};
inline Demand filter_demand(std::vector<int32_t>& ids,const std::vector<Work>& rows){
    require((rows.size()==1 || rows.size()==2) && ids.size()==8*rows.size(),"resident demand shape");
    Demand plan;
    std::array<bool,256> before{},after{};
    for(size_t row=0;row<rows.size();++row){
        const auto &w=rows[row];
        for(unsigned i=0;i<8;i++){
            int id=ids[row*8+i];
            require(id>=0 && id<256 && id==w.ids[i] &&
                    std::find(w.ids.begin(),w.ids.begin()+i,id)==w.ids.begin()+i,"resident top8");
            if(!before[id]){before[id]=true;++plan.unique_before;}
        }
        const auto r=w.route;
        if(!r.hit())continue;
        require(r.a<r.b && r.b<8,"resident demand ranks");
        const int anchor=r.a!=0?0:(r.b!=1?1:2);
        for(int rank:{r.a,r.b}){
            const size_t index=8*row+rank;
            plan.mask|=1u<<index;
            ids[index]=w.ids[anchor];
        }
    }
    for(int id:ids)if(!after[id]){after[id]=true;++plan.unique_after;}
    return plan;
}
struct Result{
    Route route;
    std::vector<float> pair;
    std::vector<float> intermediate;
    Plan plan{};
    uint64_t bytes=0,kernel_ns=0,hits=0,cross=0,evictions=0;
    uint64_t seed_bytes=0,quant_ns=0,transfer_ns=0;
    int64_t t0=0,submit=0,finish=0;
    float t_gate=0,t_up=0,t_act=0,t_down=0;
};
inline void distinct(const Work&w,int gpu){
    auto id=identify(gpu);
    for(auto h:w.htp)require(!(id==h),"GPU aliases HTP allocation");
}
inline void read_record(int fd,int position,unsigned char*dst){
    require(position>=0&&position<256&&dst,"position");
    size_t done=0;
    while(done<R){
        ssize_t got=pread(fd,dst+done,R-done,off_t(position)*R+done);
        if(got<0&&errno==EINTR)continue;
        require(got>0,"short expert read");
        done+=size_t(got);
    }
}
struct Device;
std::shared_ptr<Device> create();
Result calculate(Device&,const Work&);
bool plan_resident(Device&,std::vector<Work>&);
bool needs_seed(Device&,int);
std::vector<Result> run59(Device&,const std::vector<Work>&);
inline Result run_resident(Device&d,const Work&w){
    if(w.route.hit())return calculate(d,w);
    if(w.route.seed){
        auto r=calculate(d,w);
        if(seed_pairs(w.layer)>1){
            auto second=w;
            select_pair(second,{2,3,true});
            auto extra=calculate(d,second);
            r.bytes+=extra.bytes;
            r.kernel_ns+=extra.kernel_ns;
            r.finish=extra.finish;
        }
        r.pair.clear();
        return r;
    }
    return {}; // No GPU event or timestamps on 8+0.
}
struct Timing {
    int64_t gpu=0,submit=0,finish=0;
};
inline Timing profile_span(const std::vector<Result>&batch,int64_t launch,bool dynamic){
    const Result *first=nullptr,*last=nullptr;
    for(const auto &r:batch){
        if(dynamic && !r.route.hit() && !r.route.seed)continue;
        if(!first)first=&r;
        last=&r;
    }
    if(!first)return {};
    return {last->finish-first->t0,first->submit-launch,last->finish-launch};
}
// Reuse the two-expert OpenCL kernels without changing rank order.
template<class Kernel> Result run_gpu(const Work &w, bool all, Kernel kernel){
    if(!all)return kernel(w);
    Result out;
    Work q=w;
    for(unsigned i=0;i<8;i+=2){
        q.pos={w.all_pos[i],w.all_pos[i+1]};
        q.crc={w.all_crc[i],w.all_crc[i+1]};
        auto p=kernel(q);
        require(p.pair.size()==2*w.x.size(),"GPU pair shape");
        if(!i){out.t0=p.t0;out.submit=p.submit;}
        out.finish=p.finish;
        out.bytes+=p.bytes;
        out.kernel_ns+=p.kernel_ns;
        out.hits+=p.hits;out.cross+=p.cross;out.evictions+=p.evictions;
        out.intermediate.insert(out.intermediate.end(),p.intermediate.begin(),p.intermediate.end());
        out.pair.insert(out.pair.end(),p.pair.begin(),p.pair.end());
    }
    return out;
}
inline uint32_t float_order(float x){
    uint32_t u;
    std::memcpy(&u,&x,sizeof(u));
    return (u>>31)?0x80000000u-(u&0x7fffffffu):0x80000000u+u;
}
struct Diff { uint32_t ulp=0; double peak=1; double max_abs=0,err=0,norm=0; size_t unequal=0; };
inline Diff compare(const float*ref,const float*got,size_t n){
    Diff d;
    for(size_t i=0;i<n;++i){
        require(std::isfinite(ref[i])&&std::isfinite(got[i]),"nonfinite oracle");
        auto a=float_order(ref[i]),b=float_order(got[i]);
        d.ulp=std::max(d.ulp,a>b?a-b:b-a);
        d.peak=std::max(d.peak,std::abs(double(ref[i])));
        double v=double(ref[i])-got[i];
        d.max_abs=std::max(d.max_abs,std::abs(v));
        d.err+=v*v;d.norm+=double(ref[i])*ref[i];
        d.unequal+=std::memcmp(ref+i,got+i,sizeof(float))!=0;
    }
    return d;
}
struct Flight{
    std::mutex lock;
    std::shared_ptr<Device> device;
    IDs expected{};
    uint64_t epoch=0;
    std::future<Result> pending; // destroyed before device, waits for asynchronous task
    template<class F> void start(const Work&w,int policy,F run){
        std::lock_guard<std::mutex> g(lock);
        require(!pending.valid(),"stale GPU task");
        w.validate();require(policy==1||policy==2,"policy");
        expected=w.ids;epoch=w.epoch;
        pending=std::async(policy==2?std::launch::async:std::launch::deferred,std::move(run));
    }
    Result join(const IDs&ids,uint64_t gen){
        std::lock_guard<std::mutex> g(lock);
        require(pending.valid(),"missing GPU task");
        auto r=pending.get();
        require(expected==ids&&epoch==gen,"stale GPU result");
        return r;
    }
};
// One future per graph epoch. Two consecutive GPU pairs share the same slab.
struct BatchFlight {
    unsigned bench_next=0,bench_hits=0;
    uint64_t bench_epoch=0;
    hx52::Router router;
    std::mutex lock;
    std::shared_ptr<Device> device;
    uint64_t epoch=0;
    int expected_layer=-1;
    std::vector<IDs> expected;
    std::future<std::vector<Result>> pending;
    int64_t launch_us=0;
    template<class F>void start(std::vector<Work> batch,int policy,F run){
        start_batch(std::move(batch),policy,[run](const std::vector<Work>&work){
            std::vector<Result> results;
            for(const auto &item:work)results.push_back(run(item));
            return results;
        });
    }
    template<class F>void start_batch(std::vector<Work> batch,int policy,F run){
        std::lock_guard<std::mutex> g(lock);
        require(!pending.valid() && (batch.size()==1||batch.size()==2),"invalid batch flight");
        require(policy==1||policy==2,"policy");
        expected.clear();epoch=batch.front().epoch;
        expected_layer=batch.front().layer;
        for(auto &w:batch){
            w.validate();
            require(w.layer==expected_layer && w.epoch==epoch && w.path==batch[0].path &&
                w.hidden==batch[0].hidden && w.offset==batch[0].offset,"inconsistent rows");
            expected.push_back(w.ids);
        }
        launch_us=us();
        pending=std::async(policy==2?std::launch::async:std::launch::deferred,
           [work=std::move(batch),run]() {return run(work);});
    }
    std::vector<Result> join(const std::vector<IDs>&ids,uint64_t gen,int layer=0){
        std::lock_guard<std::mutex> g(lock);
        require(pending.valid(),"missing GPU task");
        auto r=pending.get();
        require(expected_layer==layer && expected==ids&&epoch==gen&&r.size()==ids.size(),"stale GPU batch");
        return r;
    }
    // Guaranteed cleanup: consume any outstanding future (success or worker error)
    // so the next start() never fails on a stale pending task. Used on error,
    // cancellation, pause/resize and runtime teardown paths before slots are freed.
    std::exception_ptr drain() noexcept {
        std::lock_guard<std::mutex> g(lock);
        std::exception_ptr error;
        if (pending.valid()) {
            if(pending.wait_for(std::chrono::seconds(0))==std::future_status::deferred){
                pending={};
            }else try {
                (void) pending.get();
            } catch (...) {
                error = std::current_exception();
            }
        }
        expected.clear();
        expected_layer=-1;
        epoch = 0;
        return error;
    }
};
inline void merge(float*out,const float*h,const Result&g,size_t width){
    require(width&&out&&h&&g.pair.size()==width*2,"join shape");
    std::memmove(out,h,6*width*sizeof(float));
    std::memcpy(out+6*width,g.pair.data(),2*width*sizeof(float));
}
inline void merge_n(float*out,const float*h,const Result&g,size_t width,unsigned keep){
    require(width&&out&&h&&(keep==6u||keep==7u),"join keep");
    require(g.pair.size()==size_t(8u-keep)*width,"join cpu shape");
    std::memcpy(out,h,keep*width*sizeof(float));
    std::memcpy(out+keep*width,g.pair.data(),(8u-keep)*width*sizeof(float));
}
}
