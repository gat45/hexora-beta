#include "mix.hpp"
#include <vector>
#include <iostream>
#include <random>
#include <cassert>
#include <algorithm>
using namespace hx;
constexpr unsigned D=2048,H=512;
struct Matrix {
 std::vector<unsigned char> data;
 TileView make(unsigned r,unsigned c,std::mt19937 &rng){
  data.resize(size_t(r)*c/1024*576);
  for(size_t t=0;t<data.size();t+=576){
   for(int i=0;i<512;i++)data[t+i]=rng();
   for(int i=0;i<32;i++){data[t+512+2*i]=rng();data[t+513+2*i]=0x20;}
  }
  return {data.data(),data.size(),r,c};
 }
};
int main(){
 Worker cpu;std::mt19937 rng(71);
 Matrix bank[8][3]; Expert w[8];
 for(int i=0;i<8;i++)w[i]={bank[i][0].make(H,D,rng),bank[i][1].make(H,D,rng),bank[i][2].make(D,H,rng)};
 float x[6][D],g[48][H],u[48][H],y[48][D],ref[48][D];
 for(auto& row:x)for(float &v:row)v=(int(rng()%201)-100)*.01f;
 for(unsigned i=0;i<48;i++)w[i%8].run(x[i/8],g[i],ref[i]);
 std::cout<<"backend,rows,worker_ranks,gate_ns,up_ns,act_ns,down_ns,other_ns,join_ns,wall_ns,max_abs\n";
 for(unsigned rows=1;rows<=6;rows++)for(unsigned n:{1u,0u,2u,8u}){
   Job batch[48]{};unsigned count=0;
   for(unsigned i=0;i<rows*8;i++){
    std::fill_n(y[i],D,NAN);
    if(i%8>=8-n)batch[count++]={w[i%8],x[i/8],g[i],u[i],y[i]};
   }
   ns wall,other,tail;
   cpu.measure(batch,count,[&]{for(unsigned i=0;i<8*rows;i++)if(i%8<8-n)w[i%8].run(x[i/8],g[i],y[i]);},wall,other,tail);
   Times sum;
   for(unsigned i=0;i<count;i++){auto t=batch[i].t;sum.gate+=t.gate;sum.up+=t.up;sum.act+=t.act;sum.down+=t.down;}
   double mx=0;
   for(unsigned i=0;i<rows*8;i++)for(unsigned k=0;k<D;k++){
     double d=std::abs(y[i][k]-ref[i][k]);if(!std::isfinite(d)||d>1e-5)return 2;mx=std::max(mx,d);
   }
   std::cout<<"CPU_CPU_SYNTHETIC,"<<rows<<','<<n<<','<<sum.gate<<','<<sum.up<<','<<sum.act<<','<<sum.down<<','<<other<<','<<tail<<','<<wall<<','<<mx<<'\n';
 }
}
