// Host I/O oracle. Sparse synthetic files, never a production model.
#include "hx47-files.hpp"
#include <cassert>
#include <cstring>
using namespace hx47;

int main(){
    char dir[]="/tmp/hx47-records-XXXXXX";
    assert(mkdtemp(dir));
    auto path=[&](int l){return std::string(dir)+"/"+std::to_string(l);};
    for(int l=0;l<40;l++){
        int fd=open(path(l).c_str(),O_CREAT|O_EXCL|O_RDWR,0600);
        assert(fd>=0 && !ftruncate(fd,off_t(R)*256));
        for(unsigned pos=0;pos<4;pos++){
            const unsigned id=4*l+pos+1;
            for(unsigned k=0;k<3;k++){
                off_t off=off_t(pos)*R+k*M+(id*73)%1000;
                assert(pwrite(fd,&id,sizeof(id),off)==sizeof(id));
            }
        }
        close(fd);
    }
    std::vector<unsigned char> slab(N),expected(R);
    for(bool multi:{false,true}){
        LayerFiles files;
        Cache resident;
        unsigned reads=0;
        for(int epoch=1;epoch<=3;epoch++)for(int l=0;l<40;l++){
            if(!multi)resident=Cache{};
            for(int row=0;row<2;row++){
                Work w;w.layer=l;w.epoch=epoch;w.path=path(l);
                w.pos={2*row,2*row+1};
                const int fd=files.bind(w);
                Cache next=resident;
                const auto plan=next.reserve(w,multi);
                for(int rank=0;rank<2;rank++){
                    auto dst=slab.data()+plan.slot[rank]*R;
                    if(plan.load[rank]){read_record(fd,w.pos[rank],dst);reads++;}
                    std::fill(expected.begin(),expected.end(),0);
                    const unsigned id=4*l+w.pos[rank]+1;
                    for(unsigned k=0;k<3;k++)
                        std::memcpy(expected.data()+k*M+(id*73)%1000,&id,sizeof(id));
                    assert(!std::memcmp(expected.data(),dst,R));
                }
                files.bind(w);
                resident=next;
            }
        }
        printf("multi=%d reads=%u checked=480 mismatches=0\n",multi,reads);
    }
    for(int l=0;l<40;l++)assert(!unlink(path(l).c_str()));
    assert(!rmdir(dir));
}
