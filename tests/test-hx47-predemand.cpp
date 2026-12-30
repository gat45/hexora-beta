// Real slot_manager, synthetic top-8. No Android I/O or timings.
#include "hx47.hpp"
#include "llama-moe-slot-manager.h"
#include <cassert>
#include <set>
#include <iostream>

using namespace hx47;

static unsigned loads(const std::vector<int32_t>& ids,const std::set<int>& wanted){
    std::mutex mutex;
    llama_moe::slot_manager m(mutex,256,int(wanted.size()),int(wanted.size()),true);
    std::lock_guard<std::mutex> lock(mutex);
    m.begin_step(int(ids.size()/8));
    m.pin_selected(ids.data(),ids.size());
    unsigned owners=0;
    for(int id:ids){
        auto r=m.acquire(id,{42,0});
        assert(r.request);
        if(r.owner){ ++owners;assert(m.complete(r.request)); }
    }
    for(int id=0;id<256;++id)assert((m.resident_slot(id)>=0)==bool(wanted.count(id)));
    m.release_selected();
    return owners;
}

int main(){
    unsigned baseline=0,actual=0,hits=0;
    Cache cache;
    for(int step=0;step<3;++step)for(int layer=0;layer<40;++layer){
        std::vector<Work> rows(2);
        std::vector<int32_t> ids;
        for(int row=0;row<2;++row){
            auto &w=rows[row];w.epoch=step+1;w.layer=layer;
            for(int i=0;i<8;i++){
                // Cold, then one GPU row plus a fallback sharing expert 0,
                // finally two hits with identical experts at different ranks.
                int id=step==1 && row ? (i?i+20:0) : (i+3*row)%8;
                w.ids[i]=w.all_pos[i]=id;
                ids.push_back(id);
            }
        }
        plan_rows(cache,rows);
        const auto original=ids;
        auto d=filter_demand(ids,rows);
        std::set<int> wanted,all(original.begin(),original.end());
        for(int row=0;row<2;++row){
            auto w=rows[row];
            d.verify(row,w.route);
            if(w.route.hit()){
                ++hits;
                assert(cache.reserve(w,true).misses==0);
                try{d.verify(row,{});assert(false);}catch(const std::runtime_error&){}
            }
            if(w.route.seed)for(unsigned j=0;j<seed_pairs(layer);j++){
                select_pair(w,{int(2*j),int(2*j+1),true});
                assert(cache.reserve(w,true).misses==2);
            }
            for(int i=0;i<8;i++){
                bool on_gpu=w.route.hit() && (i==w.route.a || i==w.route.b);
                assert(d.omitted(8*row+i)==on_gpu);
                if(!on_gpu)wanted.insert(w.ids[i]);
            }
        }
        if(step==1)assert(wanted.count(0));
        // With two seeded experts only one is exclusive in step 1.
        // Four seeded experts allow two exclusive picks. In step 2
        // both rows can always agree on the same pair.
        const auto pairs=seed_pairs(layer);
        unsigned saved=0;
        if(pairs && step==1)saved=pairs==1?1:2;
        if(pairs && step==2)saved=2;
        assert(all.size()-wanted.size()==saved);
        assert(all.size()==d.unique_before && wanted.size()==d.unique_after);
        baseline+=loads(original,all);
        actual+=loads(ids,wanted);
    }
    // Identical sets in different rank order must omit the same two IDs.
    assert(baseline-actual==3*std::min(40u,capacity/2)+std::min(80u,capacity/2)-std::min(40u,capacity/2));
    Work u,v;
    for(int i=0;i<8;i++){u.all_pos[i]=i;v.all_pos[i]=i<2?i:100+i;}
    Cache probe;
    for(int i=0;i<4;i++){probe.cells[i].layer=0;probe.cells[i].pos=i;}
    auto picked=choose(probe,u,&v);
    assert(picked.a==2 && picked.b==3);
    for(int a=0;a<8;++a)for(int b=a+1;b<8;++b){
        Work w;w.route={a,b,false};
        std::vector<int32_t> ids;
        for(int i=0;i<8;i++)ids.push_back(w.ids[i]=i);
        auto d=filter_demand(ids,{w});
        assert(d.unique_after==6 && d.unique_before==8);
        d.verify(0,w.route);
        for(int i:ids)assert(i!=a && i!=b);
    }
    std::cout<<"slots="<<capacity<<" hits="<<hits<<" cold_baseline="<<baseline
             <<" filtered="<<actual<<" avoided="<<baseline-actual<<"\n";
}
