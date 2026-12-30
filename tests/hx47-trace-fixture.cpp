// Feed the production writer, profiler accounting and cache with synthetic routes.
#include "hx47-trace.hpp"
using namespace hx47;

int main(int argc,char **argv){
    if(argc!=3)return 1;
    setenv("HEXORA_HX47_TOP8",argv[1],1);
    setenv("HEXORA_OPENCL","1",1);
    setenv("HEXORA_HX45","mix62",1);
    setenv("HEXORA_HX47_CACHE","multi",1);
    setenv("HEXORA_HX47_BENCH",argv[2],1);
    unsetenv("HEXORA_CPU_MOE");
    RouteTrace t;
    Cache c;
    try{
        // A projected prefill must not start a trace at layer 39. A 2->1
        // gather must not open a partial frame on layers 0..38 either.
        struct Shape { int batch, outputs; bool gather, eligible; };
        const Shape shapes[]={{24,1,true,false},{128,1,true,false},{512,2,true,false},
            {1,1,true,true},{2,1,true,false},{2,2,true,true},{2,1,false,true},
            {24,2,true,false},{2,2,true,true}};
        int epoch=0;
        for(auto shape:shapes){
            ++epoch;
            int n=shape.batch;
            for(int layer=0;layer<40;layer++){
                const int local=(shape.gather && layer==39)?shape.outputs:n;
                const bool enabled=full_batch_rows(n,local,shape.outputs,shape.gather);
                require(enabled==shape.eligible,"wrong HX47 admission");
                if(!enabled)continue;
                t.begin(epoch,layer,n);
                IDs ids[2],pos[2];
                unsigned hits=0,misses=0,cross=0,evictions=0;
                for(int r=0;r<n;r++){
                    for(int i=0;i<8;i++){
                        ids[r][i]=(layer+3*r+i)%256;
                        pos[r][i]=255-ids[r][i];
                    }
                    Work w;w.epoch=epoch;w.layer=layer;
                    for(int k=full_gpu(arm())?0:6;k<8;k+=2){
                        w.pos={pos[r][k],pos[r][k+1]};
                        auto p=c.reserve(w,true);
                        misses+=p.misses;hits+=2-p.misses;cross+=p.cross;evictions+=p.evicted;
                    }
                }
                t.format("HX47P arm=%d epoch=%d layer=%d rows=%d window_us=3 wait_us=1 gpu_us=2 bytes=%u kernel_ns=1 cache=1 slots=%u hits=%u cross=%u evictions=%u\n",
                         int(arm()),epoch,layer,n,misses*R,capacity,hits,cross,evictions);
                if(arm()==Arm::oracle)for(int r=0;r<n;r++)
                    t.format("HX47O epoch=%d layer=%d row=%d unequal=0 max_abs=0 rel_l2=0\n",epoch,layer,r);
                std::array<float,8> weights;weights.fill(.125f);
                for(int r=0;r<n;r++)t.row(r,ids[r],pos[r],weights);
                t.finish_layer();
            }
        }
    }catch(const std::exception&e){std::fprintf(stderr,"%s\n",e.what());return 2;}
}
