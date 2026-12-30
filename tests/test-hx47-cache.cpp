#include "hx47-files.hpp"
#include <cassert>
#include <random>
using namespace hx47;

unsigned simulate(bool multi,int pattern){
    Cache c;
    std::array<int,capacity> slab{};
    slab.fill(-1);
    std::mt19937 rng(123);
    unsigned misses=0,cross=0;
    for(int t=0;t<64;t++)for(int l=0;l<40;l++){
        if(!multi)c=Cache{};
        for(int row=0;row<2;row++){
            Work w;w.layer=l;w.epoch=t+1;
            const int a=pattern==0?row*2:pattern==1?int(rng()%255):(row?1:0);
            w.pos={a,a+1};
            auto p=c.reserve(w,multi);
            assert(p.slot[0]!=p.slot[1]);
            for(int i=0;i<2;i++){
                int id=l*256+w.pos[i];
                if(p.load[i])slab[p.slot[i]]=id;
                assert(slab[p.slot[i]]==id);
            }
            misses+=p.misses;cross+=p.cross;
        }
    }
    printf("slots=%u pattern=%d multi=%d misses=%u cross=%u bytes=%llu\n",
           capacity,pattern,multi,misses,cross,(unsigned long long)misses*R);
    return misses;
}

int main(){
    for(int p=0;p<3;p++){
        auto base=simulate(false,p),multi=simulate(true,p);
        if(p==0 && capacity>=8)assert(multi<base);
        if(p==0 && capacity>=160)assert(multi==160);
    }
    Cache c;
    Work w;w.indexed=true;w.pos={1,2};w.crc={4,5};
    assert(c.reserve(w,true).misses==2);
    w.epoch++;
    assert(c.reserve(w,true).cross==2);
    w.crc[0]++;
    bool failed=false;
    try{c.reserve(w,true);}catch(const std::runtime_error&){failed=true;}
    assert(failed);
    w.layer=1;
    assert(c.reserve(w,true).misses==2);
    char path[]="/tmp/hx47-cache-XXXXXX";
    int fd=mkstemp(path);assert(fd>=0);
    assert(!ftruncate(fd,off_t(R)*256));
    w.path=path;
    LayerFiles files;
    const int first=files.bind(w);
    assert(files.bind(w)==first);
    assert(!unlink(path));
    int replacement=open(path,O_CREAT|O_EXCL|O_RDWR,0600);
    assert(replacement>=0 && !ftruncate(replacement,off_t(R)*256));
    failed=false;
    try{files.bind(w);}catch(const std::runtime_error&){failed=true;}
    assert(failed);
    close(fd);close(replacement);unlink(path);
    assert(failed);
}
