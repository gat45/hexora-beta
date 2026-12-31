"""Host arithmetic and queue layout checks, independent of the Android driver."""
import subprocess
import tempfile
import unittest
from pathlib import Path
from test_hx47_q8 import PREFIX, SOURCE

CHECK = r"""
int main(){
    constexpr unsigned K=128,H=64,M=576*(K/32)*(H/32),R=3*M;
    alignas(4) uchar w[4*R];
    float x[2*K], a[4*H], y[4*K], ref[12*H], z[2*K], scales[2*K/32];
    char q[2*K];
    std::mt19937 rnd(59);
    for(int layer=0;layer<40;++layer){
        for(auto &b:w)b=rnd();
        for(unsigned t=0;t<sizeof(w);t+=576)for(int j=0;j<32;j++){
            half d=half((int(rnd()%33)-16)/512.f);
            std::memcpy(w+t+512+2*j,&d,2);
        }
        for(auto &v:x)v=layer?float(int(rnd()%2001)-1000)/1000:0;
        if(layer==11){x[0]=127;x[1]=0.5f;x[2]=-1.5f;}
        unsigned n=layer%2+1;
        for(gid=0;gid<n*K/32;gid++)hx59_quant(x,q,scales,1);
        for(gid=0;gid<n*2*H;gid++)hx59_pair(w,q,scales,a,K,H,0,M,1,3*R,R,2*R,0);
        for(gid=0;gid<n*2*H/32;gid++)hx59_quant(a,q,scales,0);
        for(gid=0;gid<n*2*K;gid++)hx59_pair(w,q,scales,y,H,K,2*M,M,0,3*R,R,2*R,0);
        for(unsigned r=0;r<n;r++){
            unsigned b0=r?2*R:3*R,b1=r?0:R;
            for(gid=0;gid<2*H;gid++)hx_gate2(w,0,M,K,H,x+r*K,ref,b0,b1);
            assert(!std::memcmp(ref,a+2*r*H,2*H*sizeof(float)));
#ifdef HX47_HVX_GATE
            // HTP uses the Newton reciprocal for Down input quantization too.
            for(unsigned i=0;i<2*K;i++){
                unsigned rank=i/K, c=i%K;
                const uchar *base=w+(rank?b1:b0);
                z[i]=hx_dot_impl(base+2*M,H,c,ref+rank*H,1);
            }
#else
            for(gid=0;gid<2*K;gid++)hx_down2(w,2*M,H,K,ref,z,b0,b1);
#endif
            assert(!std::memcmp(z,y+2*r*K,2*K*sizeof(float)));
        }
    }
}
"""


class Batch(unittest.TestCase):
    def test_all_variants(self):
        src = SOURCE.read_text().split('R"hx45(', 1)[1].split(')hx45"', 1)[0]
        with tempfile.TemporaryDirectory() as tmp:
            exe = Path(tmp) / 'dispatch'
            for gate in (False, True):
                for silu in (False, True):
                    flags = ['-DHX59']
                    if gate:
                        flags.append('-DHX47_HVX_GATE')
                    if silu:
                        flags.append('-DHX47_HVX_SILU')
                    subprocess.run(['g++','-std=c++17','-O2','-ffp-contract=off',*flags,
                                    '-x','c++','-','-o',exe], input=PREFIX+src+CHECK,
                                   text=True,check=True)
                    subprocess.run([exe],check=True)
