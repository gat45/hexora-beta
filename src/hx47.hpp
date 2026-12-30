#pragma once
#include <array>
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
static_assert(capacity==2 || capacity==32, "cache capacity");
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
struct Work{
    IDs ids{};
    std::array<int,2> pos{};
    std::array<unsigned,3> offset{};
    std::array<uint32_t,2> crc{};
    bool indexed=false;
    std::string path;
    std::vector<Object> htp;
    std::vector<float> x;
    unsigned hidden=0;
    uint64_t epoch=0;
    // Experimental CPU+HTP mode: caller holds resident pointers, no file/pread.
    unsigned cpu_n=0;
    std::array<std::array<const unsigned char*,3>,2> cpu{};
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
// Single layer, single model, one in-flight pair. Metadata only, no weight storage.
struct Plan {
    std::array<unsigned,2> slot{capacity,capacity};
    std::array<bool,2> load{};
    unsigned misses=0,evicted=0;
};
struct Cache {
    struct Entry { int pos=-1; uint32_t crc=0; bool indexed=false; uint64_t age=0; };
    std::array<Entry,capacity> cells{};
    uint64_t tick=0;
    Plan reserve(const Work&w) {
        Plan p;
        std::array<bool,capacity> pinned{};
        // Claim both hits before placing any miss, including the second rank.
        for(unsigned i=0;i<2;i++) for(unsigned j=0;j<capacity;j++){
            auto &e=cells[j];
            if(e.pos!=w.pos[i])continue;
            require(!pinned[j] && e.indexed==w.indexed &&
                    (!w.indexed||e.crc==w.crc[i]),"manifest changed");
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
        for(unsigned i=0;i<2;i++)cells[p.slot[i]]={w.pos[i],w.crc[i],w.indexed,++tick};
        return p;
    }
};
struct Result{
    std::vector<float> pair;
    Plan plan{};
    uint64_t bytes=0;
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
    std::mutex lock;
    std::shared_ptr<Device> device;
    uint64_t epoch=0;
    std::vector<IDs> expected;
    std::future<std::vector<Result>> pending;
    template<class F> void start(std::vector<Work> batch,int policy,F run){
        std::lock_guard<std::mutex> g(lock);
        require(!pending.valid() && (batch.size()==1||batch.size()==2),"invalid batch flight");
        require(policy==1||policy==2,"policy");
        expected.clear();epoch=batch.front().epoch;
        for(auto &w:batch){
            w.validate();
            require(w.epoch==epoch && w.path==batch[0].path &&
                w.hidden==batch[0].hidden && w.offset==batch[0].offset,"inconsistent rows");
            expected.push_back(w.ids);
        }
        pending=std::async(policy==2?std::launch::async:std::launch::deferred,
           [work=std::move(batch),run]() {
                std::vector<Result> results;
                for(const auto &item:work)results.push_back(run(item));
                return results;
           });
    }
    std::vector<Result> join(const std::vector<IDs>&ids,uint64_t gen){
        std::lock_guard<std::mutex> g(lock);
        require(pending.valid(),"missing GPU task");
        auto r=pending.get();
        require(expected==ids&&epoch==gen&&r.size()==ids.size(),"stale GPU batch");
        return r;
    }
    // Guaranteed cleanup: consume any outstanding future (success or worker error)
    // so the next start() never fails on a stale pending task. Used on error,
    // cancellation, pause/resize and runtime teardown paths before slots are freed.
    std::exception_ptr drain() noexcept {
        std::lock_guard<std::mutex> g(lock);
        std::exception_ptr error;
        if (pending.valid()) {
            try {
                (void) pending.get();
            } catch (...) {
                error = std::current_exception();
            }
        }
        expected.clear();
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
