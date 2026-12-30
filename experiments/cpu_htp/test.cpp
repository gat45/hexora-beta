#include "split.hpp"
#include <vector>
#include <random>
#include <chrono>
#include <iostream>
#include <algorithm>
#include <cassert>
using namespace hx;
using Clock=std::chrono::steady_clock;
constexpr int D=64;
using Vec=std::array<float,D>;
struct Mat {
 std::array<unsigned char,2304> w{};
 float ref[D][D];
 void init(std::mt19937&g){
   w.fill(0);
   for(int r=0;r<D;r++)for(int t=0;t<2;t++){
     int pos=(2*(r/32)+t)*576;
     int sign=g()%2,ex=g()%4+7;
     w[pos+512+2*(r%32)+1]=sign*128+ex*4;
     for(int i=0;i<32;i++){
       int v=g()%16;
       w[pos+32*(i/2)+r%32]|=v<<(4*(i%2));
       ref[r][t*32+i]=std::ldexp(float((sign?-1:1)*(v-8)),ex-15);
     }
   }
 }
 TileView view(){return {w.data(),w.size(),D,D};}
 double dot(int r,const Vec&x){double s=0;for(int i=0;i<D;i++)s+=ref[r][i]*double(x[i]);return s;}
};
struct Bank{
 Mat g,u,d;
 void oracle(const Vec&x,Vec&y){
   Vec h;
   for(int i=0;i<D;i++){double v=g.dot(i,x);h[i]=float(v/(1+std::exp(-v))*u.dot(i,x));}
   for(int i=0;i<D;i++)y[i]=float(d.dot(i,h));
 }
};
int main(){
 std::mt19937 rng(45);
 std::vector<Bank>w(8);
 IDs a{0,1,2,3,4,5,6,7},b; b.fill(-1);
 for(unsigned ready=0;ready<256;ready++)for(unsigned n=0;n<3;n++){
   IDs aa=a,bb=b;for(int j=0;j<8;j++)if(!(ready>>j&1)){aa[j]=-1;bb[j]=j;}
   auto p=plan(aa,bb,ready,n,8);assert(valid(p,8,bb));
   assert(!(p.mask&~ready));assert(unsigned(__builtin_popcount(p.mask))==(unsigned(__builtin_popcount(ready))>=n?n:0u));
 }
 assert(plan(a,b,1,2,0).mask==0);
 // Negative/contract checks (issue #14): invalid ids, mask bits outside 0..7,
 // duplicate ownership, CPU rank remapped in final_b, stale epoch.
 {
   IDs aa{0,1,2,3,4,5,6,-1};
   auto p=plan(aa,b,127,1,1);
   IDs fb=b; fb[7]=7;
   assert(valid(p,1,fb));
   fb[6]=6; assert(!valid(p,1,fb)); // CPU rank must stay unmapped in B
   fb[6]=-1; fb[7]=9999; assert(!valid(p,1,fb));
   fb[7]=-2; assert(!valid(p,1,fb));
   fb[7]=7; auto bad=p; bad.mask|=256u; assert(!valid(bad,1,fb));
   bad=p; bad.a[0]=-2; assert(!valid(bad,1,fb));
   bad=p; bad.a[0]=0; bad.mask|=1u; assert(!valid(bad,1,fb));
   assert(!valid(p,2,fb));
 }
 auto z=plan(a,b,255,1,3);
 assert(!valid(z,4,b));b[7]=7;assert(!valid(z,3,b));b.fill(-1);
 std::cout<<"layer,rows,cpu_ranks,host_cpu_ns,host_mock_ns,relative_l2,max_abs\n";
 for(int l=0;l<40;l++){
   for(auto&v:w){v.g.init(rng);v.u.init(rng);v.d.init(rng);}
   Vec x[6],expected[6][8],out[6][8],tmp;
   IDs route[6];
   for(int r=0;r<6;r++){
     route[r]=a;std::shuffle(route[r].begin(),route[r].end(),rng);
     for(auto&v:x[r])v=(int(rng()%201)-100)/100.f;
     for(int j=0;j<8;j++)w[route[r][j]].oracle(x[r],expected[r][j]);
   }
   for(int rows=1;rows<=6;rows++)for(unsigned n=0;n<=2;n++){
     Plan p[6];IDs fb[6];
     for(int r=0;r<rows;r++){
       IDs hit=route[r];fb[r]=b;int miss=(l+r)%8;
       fb[r][miss]=hit[miss];hit[miss]=-1;
       p[r]=plan(hit,fb[r],255u^(1u<<miss),n,l+1);
       assert(valid(p[r],l+1,fb[r])&&__builtin_popcount(p[r].mask)==int(n));
     }
     auto begin=Clock::now();
     for(int r=0;r<rows;r++)for(int j=0;j<8;j++)if(p[r].mask>>j&1){
       auto&v=w[route[r][j]];
       Expert{v.g.view(),v.u.view(),v.d.view()}.run(x[r].data(),tmp.data(),out[r][j].data());
     }
     auto mid=Clock::now();
     for(int r=0;r<rows;r++)for(int j=0;j<8;j++){
       int slot=std::max(p[r].a[j],fb[r][j]);
       if(slot>=0)w[slot].oracle(x[r],out[r][j]);
     }
     auto end=Clock::now();
     double err=0,base=0,mx=0;
     for(int r=0;r<rows;r++)for(int j=0;j<8;j++)for(int i=0;i<D;i++){
       double y=expected[r][j][i],d=out[r][j][i]-y;
       err+=d*d;base+=y*y;mx=std::max(mx,std::abs(d));
     }
     double rel=std::sqrt(err/base);assert(rel<1e-5&&mx<1e-5);
     auto ns=[](auto t){return std::chrono::duration_cast<std::chrono::nanoseconds>(t).count();};
     std::cout<<l<<','<<rows<<','<<n<<','<<ns(mid-begin)<<','<<ns(end-mid)<<','<<rel<<','<<mx<<'\n';
   }
 }
}
