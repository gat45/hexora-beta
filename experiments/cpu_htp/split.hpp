#pragma once
#include <array>
#include <cmath>
#include <cstdint>
#include <stdexcept>
#include <cstddef>
namespace hx {
struct TileView {
 const unsigned char* p;
 size_t bytes;
 unsigned rows,cols;
 float dot(unsigned r,const float* x)const {
   if(!p||!x||!cols||cols>65536||rows>65536||r>=rows||rows%32||cols%32||
      bytes!=size_t(rows/32)*(cols/32)*576) throw std::invalid_argument("shape");
   float s=0;
   for(unsigned t=0;t<cols/32;t++){
     const auto* b=p+576*(size_t(r/32)*(cols/32)+t);
     auto d=b+512+2*(r%32);
     unsigned h=d[0]+256u*d[1], e=(h>>10)&31, m=h&1023;
     if(e==31) throw std::domain_error("fp16");
     float scale=std::ldexp(float(m+(e?1024:0)),e?int(e)-25:-24);
     float acc=0;
     for(unsigned j=0;j<16;j++){
       int z=b[32*j+r%32];
       acc+=((z&15)-8)*x[32*t+2*j];
       acc+=((z>>4)-8)*x[32*t+2*j+1];
     }
     s+=(h&32768?-scale:scale)*acc;
   }
   return s;
 }
};
struct Expert {
 TileView gate,up,down;
 // Caller holds validated read leases for all three projections until join.
 void run(const float*x,float*tmp,float*out)const {
   if(gate.rows!=up.rows||gate.cols!=up.cols||down.cols!=gate.rows||
      down.rows!=gate.cols||!gate.rows||!gate.cols||!tmp||!out)throw std::invalid_argument("ffn");
   for(unsigned i=0;i<gate.rows;i++){
     float g=gate.dot(i,x);
     tmp[i]=g/(1.f+std::exp(-g))*up.dot(i,x);
   }
   for(unsigned i=0;i<down.rows;i++)out[i]=down.dot(i,tmp);
 }
};
using IDs=std::array<int,8>;
struct Plan {IDs a,b;unsigned mask;uint64_t epoch;};
inline Plan plan(IDs a,IDs b,unsigned ready,unsigned n,uint64_t epoch){
 if(n>2)throw std::invalid_argument("split");
 Plan p{a,b,0,epoch};
 for(int i=7;i>=0&&n;i--)if((ready>>i&1)&&a[i]>=0&&b[i]==-1){
   p.mask|=1u<<i;p.a[i]=-1;--n;
 }
 if(n)return {a,b,0,epoch};
 return p;
}
inline bool valid(const Plan&p,uint64_t current,const IDs&final_b){
 if(p.epoch!=current)return false;
 for(int i=0;i<8;i++){
   if((p.a[i]>=0)+(final_b[i]>=0)+int(p.mask>>i&1)!=1)return false;
 }
 return true;
}
}
