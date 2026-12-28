#pragma once
#include <cstdint>
#include <cstddef>
#include <cstdlib>
#include <cstring>
namespace hx45 {
inline bool shadow_enabled(){
    const auto flag=std::getenv("HEXORA_OPENCL");
    const auto mode=std::getenv("HEXORA_HX45");
    return flag && std::strcmp(flag,"1")==0 && mode && std::strcmp(mode,"shadow")==0;
}
struct Span { int fd; size_t bytes; size_t offset; };
struct Triple { Span w[3]; };
constexpr size_t matrix=589824;
inline bool valid(Span s){
    return s.fd>=0 && s.bytes>=matrix && s.offset<=s.bytes-matrix &&
           !(s.offset%2) && s.offset<=UINT32_MAX-matrix;
}
inline bool disjoint(const Triple &t){
    for(int i=0;i<3;i++){
        auto a=t.w[i]; if(!valid(a))return false;
        for(int j=0;j<i;j++){
            auto b=t.w[j];if(a.fd!=b.fd)continue;
            if(a.bytes!=b.bytes || (a.offset<b.offset+matrix && b.offset<a.offset+matrix))return false;
        }
    }
    return true;
}
const char *status();
bool execute(const Triple&,unsigned width,unsigned hidden,const float*x,float*y);
}
