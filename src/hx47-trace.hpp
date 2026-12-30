#pragma once
#include "hx47.hpp"
#include <fcntl.h>

namespace hx47 {
inline bool capture_enabled(){
    const char *path=std::getenv("HEXORA_HX47_TOP8");
    return path && *path && all_layers();
}

// Owned by one slot runtime. The graph serializes collect callbacks through
// their dependency on the previous layer. Never append to an existing trial.
class RouteTrace {
    int fd=-1, next=0, rows=0;
    uint64_t epoch=0;
    bool started=false, failed=false;
    std::string buffer;
    void flush(){
        size_t used=0;
        while(used<buffer.size()){
            const auto n=write(fd,buffer.data()+used,buffer.size()-used);
            if(n<0 && errno==EINTR)continue;
            if(n<=0){failed=true;throw std::runtime_error("HX47 trace write");}
            used+=size_t(n);
        }
        buffer.clear();
    }
public:
    RouteTrace()=default;
    RouteTrace(const RouteTrace&)=delete;
    RouteTrace& operator=(const RouteTrace&)=delete;
    ~RouteTrace(){if(fd>=0)close(fd);}
    void format(const char *literal){buffer.append(literal);}
    template<class... A> void format(const char *fmt,A...args){
        char b[768];
        int n=std::snprintf(b,sizeof(b),fmt,args...);
        require(n>=0 && size_t(n)<sizeof(b),"HX47 trace format");
        buffer.append(b,size_t(n));
    }
    void begin(uint64_t e,int layer,int n){
        require(!failed && layer==next && layer<40 && (n==1||n==2),"HX47 trace layer order");
        if(fd<0){
            const char *path=std::getenv("HEXORA_HX47_TOP8");
            require(path && path[0]=='/',"HX47 trace requires absolute path");
            fd=open(path,O_WRONLY|O_CREAT|O_EXCL|O_CLOEXEC|O_NOFOLLOW,0600);
            require(fd>=0,"HX47 trace create (use a new path)");
            format("HX47T1 %d %u %d\n",int(arm()),capacity,int(persistent()));
            flush();
        }
        if(!layer){
            require(!started || e>epoch,"HX47 trace epoch order");
            started=true;epoch=e;rows=n;
            format("BEGIN %llu %d\n",(unsigned long long)e,n);
            flush(); // leaves an observable incomplete frame if evaluation stops
        }
        require(e==epoch && n==rows,"HX47 trace inconsistent batch");
    }
    void row(int r,const IDs &ids,const IDs &pos,const std::array<float,8> &weights){
        format("ROUTE %d %d",next,r);
        for(int i=0;i<8;i++){
            require(ids[i]>=0 && ids[i]<256 && pos[i]>=0 && pos[i]<256 &&
                    std::isfinite(weights[i]),"HX47 invalid route");
            uint32_t bits;
            std::memcpy(&bits,&weights[i],sizeof(bits));
            format(" %d:%d:%08x",ids[i],pos[i],unsigned(bits));
        }
        buffer.push_back('\n');
    }
    void finish_layer(){
        if(++next==40){
            format("END %llu\n",(unsigned long long)epoch);
            flush();next=0;
        }
    }
};
}
