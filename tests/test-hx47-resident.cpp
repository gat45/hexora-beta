// Host-only routing and cache invariants. No timing claims.
#include "hx47.hpp"
#include <cassert>
#include <iostream>
using namespace hx47;

int main(){
    Result hit;
    hit.route={1,7,false};hit.t0=110;hit.submit=120;hit.finish=160;
    for(auto batch:{std::vector<Result>{hit,{}},std::vector<Result>{{},hit}}){
        auto t=profile_span(batch,100,true);
        assert(t.gpu==50 && t.submit==20 && t.finish==60);
    }
    auto none=profile_span({{},{}},100,true);
    assert(!none.gpu && !none.submit && !none.finish);
    Work task;
    task.layer=39;task.epoch=42;task.path="test";task.htp.push_back({1,1});
    task.x.resize(1024);task.hidden=1024;task.offset={0,M,2*M};task.pos={0,1};
    for(int i=0;i<8;i++)task.ids[i]=i;
    BatchFlight f;
    auto run=[](const Work&){return Result{};};
    f.start({task},2,run);
    try{f.join({task.ids},42,38);assert(false);}catch(const std::runtime_error&){}
    f.start({task},2,[](const Work&)->Result{throw std::runtime_error("worker");});
    assert(f.drain());
    f.start({task},1,run);
    assert(f.join({task.ids},42,39).size()==1);
    Cache cache;
    unsigned hits=0, cold=0, fallback=0;
    for(int pass=0;pass<3;++pass)for(int layer=0;layer<40;++layer){
        std::vector<Work> rows(2);
        for(int r=0;r<2;++r){
            auto &w=rows[r];
            w.layer=layer;w.epoch=pass+1;w.indexed=true;
            for(int i=0;i<8;++i){
                int pos=pass==0?i:(pass==1?(i+(r?3:6))%8:32+i);
                w.all_pos[i]=pos;
                w.all_crc[i]=pos+1;
            }
        }
        bool active=plan_rows(cache,rows);
        assert(active==(pass<2 && seed_pairs(layer)>0));
        for(auto &w:rows){
            if(w.route.seed){
                assert(!pass && &w==rows.data());
                for(unsigned j=0;j<seed_pairs(layer);j++){
                    select_pair(w,{int(2*j),int(2*j+1),true});
                    auto p=cache.reserve(w,true);
                    assert(p.misses==2 && !p.evicted);
                    cold+=2;
                }
            }
            if(!w.route.hit()){++fallback;continue;}
            assert(pass==1);
            assert(w.route.a<w.route.b && w.route.b<8);
            for(auto pos:w.pos)assert(unsigned(pos)<2*seed_pairs(layer));
            auto p=cache.reserve(w,true);
            assert(!p.misses && !p.evicted);
            ++hits;
        }
    }
    assert(cold==std::min(capacity,160u));
    assert(hits==std::min(capacity,80u));
    assert(hits+fallback==240);
    Work w;w.layer=39;w.indexed=true;
    for(int i=0;i<8;i++){w.all_pos[i]=i+100;w.all_crc[i]=i;}
    w.all_pos[7]=0;w.all_crc[7]=1;
    assert(!choose(cache,w).hit());
    w.all_pos[3]=1;w.all_crc[3]=2;
    auto r=choose(cache,w);
    assert(r.hit() && r.a==3 && r.b==7);
    w.all_crc[3]++;
    try{choose(cache,w);assert(false);}catch(const std::runtime_error&){}
    std::cout<<"slots="<<capacity<<" cold_records="<<cold<<" hits_62="<<hits
             <<" fallback_80="<<fallback<<" rows=240\n";
}
