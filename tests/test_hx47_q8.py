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
using std::isfinite;
using std::rint;
using std::fmin;
using std::ldexp;
float as_float(unsigned x){float y; std::memcpy(&y,&x,4); return y;}
unsigned as_uint(float x){unsigned y; std::memcpy(&y,&x,4); return y;}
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
float ref(const uchar *w,int r,const float *x,bool nr=false){
    float y=0;
    for(int t=0;t<K;t+=32){
        float peak=0;
        for(int i=t;i<t+32;i++) peak=std::max(peak,std::abs(x[i]));
        if(!peak) continue;
        float d=peak*(1.f/127);
        float inv=1.f/d;
#ifdef HX47_HVX_GATE
        if(nr){
            float seed=as_float(0x7eeeebb3u-as_uint(d));
            for(int j=0;j<3;j++){
                volatile float product=seed*d;
                seed*=2.f-product;
            }
            inv=seed;
        }
#endif
        const auto *tile=w+576*(2*(r/32)+t/32);
        half scale;
        std::memcpy(&scale,tile+512+2*(r%32),2);
        int dot=0, sum=0;
        for(int i=0;i<32;i++){
            int q=int(std::lrint(x[t+i]*inv));
            int nibble=(tile[(i/2)*32+r%32]>>(4*(i%2)))&15;
            dot+=q*nibble; sum+=q;
        }
        y+=float(scale)*float(half(d))*(dot-8*sum);
    }
    return y;
}
int main(){
#ifdef HX47_HVX_SILU
    // Independent double evaluation of HVX's polynomial and exact reciprocal.
    double baseline=0, candidate=0;
    for(int j=-8192;j<=8192;++j){
        float x=j/1024.f;
        double z=-double(x)/std::log(2.), n=std::nearbyint(z), t=z-n;
        double p=1+.693121016*t+.240223497*t*t+.055921976*t*t*t+.009666368*t*t*t*t;
        double target=x/(1+std::ldexp(p,int(n)));
        baseline+=std::abs(x/(1.f+exp(-x))-target);
        candidate+=std::abs(x*hx_sigmoid(x)-target);
    }
    assert(candidate<baseline);
    assert(hx_sigmoid(18.f)==hx_sigmoid(90.f));
#endif
#ifdef HX47_HVX_GATE
    assert(hx_gate_inverse(0.f)==0.f && hx_gate_inverse(0x1p-101f)==0.f);
    float d=0x1.d7dbf4p-1f*(1.f/127);
    assert(convert_int_rte(0x1.293bfp-6f*(1.f/d))==2);
    assert(convert_int_rte(0x1.293bfp-6f*hx_gate_inverse(d))==3);
    int changed=0;
#endif
    std::mt19937 rng(42);
    alignas(4) uchar w[6*M];
    float x[K], a[12*K], y[2*K], prod[K];
    for(int layer=0;layer<40;layer++) for(int row=0;row<2;row++)
    for(int pair=0;pair<4;pair++){
        for(auto &b:w)b=rng();
        for(int t=0;t<24;t++)for(int i=0;i<32;i++){
            half d=half((int(rng()%33)-16)/512.f);
            std::memcpy(w+t*576+512+i*2,&d,2);
        }
        for(auto &v:x)v=layer?float(int(rng()%2001)-1000)/1000:0;
        if(layer==1){x[0]=127;x[1]=0.5f;x[2]=-1.5f;}
#ifdef HX47_HVX_GATE
        if(layer==11 && row==1){
            std::fill(x,x+K,0.f);
            x[0]=0x1.d7dbf4p-1f; x[1]=0x1.293bfp-6f;
        }
#endif
        for(gid=0;gid<2*K;gid++)hx_gate2(w,0,M,K,K,x,a,0,3*M);
        for(gid=0;gid<2*K;gid++)hx_down2(w,2*M,K,K,a,y,0,3*M);
        for(int rank=0;rank<2;rank++){
            auto *base=w+rank*3*M;
            for(int r=0;r<K;r++){
                float g=ref(base,r,x),u=ref(base+M,r,x);
#ifdef HX47_HVX_GATE
                assert(a[8*K+rank*K+r]==g && a[10*K+rank*K+r]==u);
                float gn=ref(base,r,x,true),un=ref(base+M,r,x,true);
                if(layer==11 && row==1) changed+=(gn!=g && un!=u);
                g=gn; u=un;
#endif
#ifdef HX47_HVX_SILU
                float sig=hx_sigmoid(g);
                float s=g<=-85.f ? 0.f : g*sig;
                prod[r]=g<=-85.f ? 0.f : (g*u)*sig;
#else
                float s=g/(1.f+exp(-g));
                prod[r]=s*u;
#endif
                int i=rank*K+r;
                assert(a[i+2*K]==g && a[i+4*K]==u);
                assert(a[i+6*K]==s && a[i]==prod[r]);
            }
            for(int r=0;r<K;r++)assert(y[rank*K+r]==ref(base+2*M,r,prod));
        }
    }
#ifdef HX47_HVX_GATE
    assert(changed>0);
#endif
}
"""

class CompactTest(unittest.TestCase):
    def test_kernel(self):
        self.run_kernel('')
    def test_hvx_probe(self):
        self.run_kernel('#define HX47_HVX_SILU 1\n')
    def test_paired_gate(self):
        for silu in ('', '#define HX47_HVX_SILU 1\n'):
            self.run_kernel('#define HX47_HVX_GATE 1\n'+silu)
    def run_kernel(self, flags):
        src = SOURCE.read_text().split('R"hx45(', 1)[1].split(')hx45"', 1)[0]
        with tempfile.TemporaryDirectory() as tmp:
            exe = Path(tmp) / 'check'
            subprocess.run(['g++', '-std=c++17', '-O2', '-ffp-contract=off',
                            '-x', 'c++', '-', '-o', exe], check=True,
                           input=PREFIX + flags + src + CHECK, text=True)
            subprocess.run([exe], check=True)

if __name__ == '__main__':
    unittest.main()
