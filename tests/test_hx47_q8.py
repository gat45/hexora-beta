"""Host arithmetic check, not a DSP or OpenCL driver test."""
from pathlib import Path
import tempfile
import subprocess
import unittest

SOURCE = Path(__file__).resolve().parents[1] / "src/hx45_kernel.inc"
PREFIX = r"""
#include <cmath>
#include <cassert>
#include <cstring>
#include <random>
#include <algorithm>
using std::exp;
using std::fabs;
using std::fmax;
using uchar=unsigned char;
using half=_Float16;
using ushort=unsigned short;
using uint=unsigned;
#define __kernel
#define __global
#define __private
#define HX47_Q8
#define HX47_STAGES
unsigned gid;
unsigned get_global_id(int){return gid;}
int convert_int_rte(float v){return int(std::nearbyint(v));}
float vload_half(unsigned i,const half *p){
    half v; std::memcpy(&v,p+i,2); return float(v);
}
void vstore_half_rte(float x,unsigned i,half *p){
    half v=half(x); std::memcpy(p+i,&v,2);
}
"""
CHECK = r"""
constexpr int K=64, M=576*4;
float ref(const uchar *w,int r,const float *x){
    float y=0;
    for(int t=0;t<K;t+=32){
        float peak=0;
        for(int i=t;i<t+32;i++) peak=std::max(peak,std::abs(x[i]));
        if(!peak) continue;
        float d=peak*(1.f/127);
        const auto *tile=w+576*(2*(r/32)+t/32);
        half scale;
        std::memcpy(&scale,tile+512+2*(r%32),2);
        int dot=0, sum=0;
        for(int i=0;i<32;i++){
            int q=int(std::lrint(x[t+i]*(1.f/d)));
            int nibble=(tile[(i/2)*32+r%32]>>(4*(i%2)))&15;
            dot+=q*nibble; sum+=q;
        }
        y+=float(scale)*float(half(d))*(dot-8*sum);
    }
    return y;
}
int main(){
    std::mt19937 rng(42);
    alignas(4) uchar w[6*M];
    float x[K], a[8*K], y[2*K], prod[K];
    for(int layer=0;layer<40;layer++) for(int row=0;row<2;row++)
    for(int pair=0;pair<4;pair++){
        for(auto &b:w)b=rng();
        for(int t=0;t<24;t++)for(int i=0;i<32;i++){
            half d=half((int(rng()%33)-16)/512.f);
            std::memcpy(w+t*576+512+i*2,&d,2);
        }
        for(auto &v:x)v=layer?float(int(rng()%2001)-1000)/1000:0;
        if(layer==1){x[0]=127;x[1]=0.5f;x[2]=-1.5f;}
        for(gid=0;gid<2*K;gid++)hx_gate2(w,0,M,K,K,x,a,0,3*M);
        for(gid=0;gid<2*K;gid++)hx_down2(w,2*M,K,K,a,y,0,3*M);
        for(int rank=0;rank<2;rank++){
            auto *base=w+rank*3*M;
            for(int r=0;r<K;r++){
                float g=ref(base,r,x),u=ref(base+M,r,x);
                float s=g/(1.f+exp(-g));
                prod[r]=s*u;
                int i=rank*K+r;
                assert(a[i+2*K]==g && a[i+4*K]==u);
                assert(a[i+6*K]==s && a[i]==prod[r]);
            }
            for(int r=0;r<K;r++)assert(y[rank*K+r]==ref(base+2*M,r,prod));
        }
    }
}
"""

class CompactTest(unittest.TestCase):
    def test_kernel(self):
        src = SOURCE.read_text().split('R"hx45(', 1)[1].split(')hx45"', 1)[0]
        with tempfile.TemporaryDirectory() as tmp:
            exe = Path(tmp) / 'check'
            subprocess.run(['g++', '-std=c++17', '-O2', '-ffp-contract=off',
                            '-x', 'c++', '-', '-o', exe], check=True,
                           input=PREFIX + src + CHECK, text=True)
            subprocess.run([exe], check=True)

if __name__ == '__main__':
    unittest.main()
