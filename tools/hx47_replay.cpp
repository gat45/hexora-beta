// Input is validated by hx47_replay.py. Each line is a layer of one target batch.
#include "hx47.hpp"
#include <iostream>

int main(int argc,char **argv){
    if(argc!=3)return 2;
    const bool full=std::string(argv[1])=="full";
    const bool multi=std::string(argv[2])=="multi";
    hx47::Cache cache;
    hx47::Work w;
    int rows;
    while(std::cin>>w.epoch>>w.layer>>rows){
        if(!multi)cache=hx47::Cache{};
        unsigned hits=0,misses=0,cross=0,evictions=0;
        for(int r=0;r<rows;r++){
            int pos[8];
            for(int &v:pos)if(!(std::cin>>v)||v<0||v>255)return 3;
            for(int k=full?0:6;k<8;k+=2){
                w.pos={pos[k],pos[k+1]};
                const auto p=cache.reserve(w,multi);
                hits+=2-p.misses;
                misses+=p.misses;
                cross+=p.cross;
                evictions+=p.evicted;
            }
        }
        std::cout<<hits<<" "<<cross<<" "<<evictions<<" "<<uint64_t(misses)*hx47::R<<"\n";
    }
    return std::cin.eof()?0:4;
}
