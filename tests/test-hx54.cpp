#include "../common/hx54.h"
#include "../src/hx52.hpp"
#include <cassert>
#include <fstream>
#include <string>
int main(int argc,char **argv) {
    assert(argc==2);
    const std::string base=argv[1];
    setenv("HEXORA_HX54_CASE","T4",1);
    setenv("HEXORA_HX54_TRACE",(base+"/trace").c_str(),1);
    setenv("HEXORA_HX52_TABLE",std::string(169,'0').c_str(),1);
    setenv("HEXORA_HX52_TRACE",(base+"/router").c_str(),1);
    setenv("LLAMA_MOE_PREFILL_PROTECT_DECODE","0",1);
    hx52::Router router;
    assert(router.log && router.mapped);
    for(int e=1;e<=32;e++) for(int l=0;l<40;l++) {
        assert(router.begin(e,l,1,1)==0);
        router.finish(true,2,3);
    }
    std::ifstream in(base+"/router");
    std::string line;
    for(int i=0;i<1280;i++) {
        assert(std::getline(in,line));
        assert(line.find("choice=0 used=0")!=std::string::npos);
    }
    float v[20]={};
    v[15]=v[19]=3;
    hx54::logits(v,20,15,77,15,0);
    std::ifstream trace(base+"/trace");
    assert(std::getline(trace,line));
    assert(line.find("L 15 77 15 0 ")==0 && line.find(" 15:3 19:3 ")!=std::string::npos);
}
