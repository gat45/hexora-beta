#include "hx47.hpp"
#include <cassert>
#include <limits>
#include <iostream>

int main(int argc,char **argv) {
    assert(argc==3);
    setenv("HEXORA_HX52_TABLE",argv[1],1);
    setenv("HEXORA_HX52_TRACE",argv[2],1);
    setenv("LLAMA_MOE_PREFILL_PROTECT_DECODE","1",1);
    { hx52::Router blocked; assert(!blocked.log); }
    setenv("LLAMA_MOE_PREFILL_PROTECT_DECODE","0",1);
    hx47::BatchFlight flight;
    auto &r=flight.router;
    assert(r.log);
    std::vector<hx47::Result> batch(2);
    for(auto &a:batch) a.pair.assign(8,1.f);
    float out[64];
    std::fill_n(out,64,1.f);
    assert(hx52::commit(out,4,2,batch));
    batch[1].pair[7]=std::nextafter(1.f,2.f);
    assert(!hx52::commit(out,4,2,batch) && out[63]==1.f);
    batch[1].pair[7]=std::numeric_limits<float>::quiet_NaN();
    assert(!hx52::commit(out,4,2,batch));
    batch[1].pair.clear();
    assert(!hx52::commit(out,4,2,batch));
    for(int rows=1;rows<=2;rows++) for(int step=0;step<4;step++) for(int l=0;l<40;l++){
        const int e=step+4*(rows-1)+1;
        int choice=r.begin(e,l,rows,100);
        assert(r.matches(e,l,rows) && !r.matches(e,l+1,rows) && !r.matches(e+1,l,rows));
        assert(choice==(step<3?step:(l%2?2:1)));
        r.finish(!(step==1 && l%2),110,choice==1?150:choice==2?175:200);
        assert(!r.matches(e,l,rows));
    }
    hx47::Work w;
    w.layer=7; w.epoch=44; w.x.resize(2048); w.hidden=512;
    w.ids={0,1,2,3,4,5,6,7}; w.cpu_n=2;
    w.hx52_tiles.assign(6*hx47::M,42);
    for(int i=0;i<6;i++) w.cpu[i/3][i%3]=w.hx52_tiles.data()+i*hx47::M;
    std::vector<hx47::Work> work;
    work.push_back(std::move(w));
    flight.start(std::move(work),2,[](const hx47::Work &item){
        assert(item.cpu[1][2]==item.hx52_tiles.data()+5*hx47::M);
        assert(item.cpu[1][2][0]==42);
        return hx47::Result{};
    });
    bool stale=false;
    try{ flight.join({},45,7); }catch(const std::runtime_error&){ stale=true; }
    assert(stale);
    std::cout<<"HX52 host checks passed\n";
}
