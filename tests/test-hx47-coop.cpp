// Host-only contract tests. No OpenCL driver or fake performance numbers.
#include "hx47.hpp"
#include <cassert>
#include <atomic>
using namespace hx47;

int main() {
    float a[]={-0.f,-2.f}, b[]={0.f,std::nextafter(-2.f,0.f)};
    auto metric=hx47::compare(a,b,2);
    assert(metric.ulp==1 && metric.peak==2 && metric.unequal==2);
    unsigned cases = 0;
    for (int rows : {1,2}) for (int common : {0,4,8}) for (int layer=0;layer<40;layer++) {
        std::vector<Work> work(rows);
        std::vector<IDs> ids;
        for(int r=0;r<rows;r++){
            Work &w=work[r];
            w.path="layer"+std::to_string(layer);
            w.htp.push_back({1,1});
            w.hidden=1024;
            w.x.resize(1024);
            w.epoch=42;
            w.offset={0,M,2*M};
            for(int i=0;i<8;i++){
                w.ids[i]=r*(8-common)+i;
                w.all_pos[i]=255-w.ids[i];
            }
            w.pos={w.all_pos[6],w.all_pos[7]};
            ids.push_back(w.ids);
        }
        auto kernel=[layer](const Work&w){
            w.validate();
            Result r;
            for(int pos:w.pos)r.pair.insert(r.pair.end(),1024,float(256*layer+255-pos));
            return r;
        };
        BatchFlight f;
        for(int policy:{1,2})for(bool full:{false,true}){
            std::atomic<int> calls{0};
            auto run=[&](const Work&w){ ++calls; return run_gpu(w,full,kernel); };
            f.start(work,policy,run);
            if(policy==1)assert(calls==0);
            else f.pending.wait();
            auto out=f.join(ids,42);
            assert(calls==rows);
            for(int r=0;r<rows;r++){
                std::vector<float> h,merged(8192);
                for(int id:ids[r])h.insert(h.end(),1024,float(256*layer+id));
                if(full)merged=out[r].pair;
                else merge(merged.data(),h.data(),out[r],1024);
                assert(merged.size()==h.size());
                assert(!compare(h.data(),merged.data(),8192).unequal);
                merged[8191]+=1;
                assert(compare(h.data(),merged.data(),8192).unequal==1);
            }
            f.start(work,policy,run);
            assert(!f.drain() && !f.pending.valid() && !f.drain());
            assert(calls==(policy==1?rows:rows*2));
            f.start(work,policy,[](const Work&)->Result{throw std::runtime_error("injected");});
            assert(bool(f.drain())==(policy==2) && !f.pending.valid());
            ++cases;
        }
    }
    std::printf("%u synthetic cases OK\n",cases);
}
