R"hx45(
// Q4_0 HTP 32x32, little-endian. One work item per output row.
// The caller supplies three validated byte offsets relative to the record.
#ifdef HX47_HVX_GATE
#if !defined(HX47_Q8) || (!defined(HX47_STAGES) && !defined(HX59))
#error paired gate requires staged Q8
#endif
// hvx-inverse.h:89. Round each product before subtraction. FP32 remains
// an approximation of the final two QF32 refinements.
inline float hx_gate_inverse(float scale) {
#pragma OPENCL FP_CONTRACT OFF
    if (scale<0x1p-100f) return 0.0f;
    float r=as_float(0x7eeeebb3u-as_uint(scale));
    for(int j=0;j<3;j++) r=r*(2.0f-r*scale);
    return isfinite(r) ? r : 0.0f;
}
#endif
inline float hx_dot_impl(__global const uchar *w, uint k, uint row,
                    __global const float *x, int gate_nr) {
    float sum=0;
    for(uint t=0;t<k/32;t++){
        __global const uchar *p=w+576*((row/32)*(k/32)+t);
        float d=vload_half(row%32,(__global const half *)(p+512));
#ifdef HX47_Q8
        // Diagnostic mirror of compact HVX. Quantize with the unrounded
        // scale, then widen the stored half scale for the dot product.
        float peak=0.0f;
        for(uint j=0;j<32;j++) peak=fmax(peak,fabs(x[32*t+j]));
        float scale=fmax(peak*(1.0f/127.0f),0x1p-100f);
        float inv=1.0f/scale;
#ifdef HX47_HVX_GATE
        if(gate_nr) {
            if(peak*(1.0f/127.0f)<0x1p-100f) scale=0.0f;
            inv=hx_gate_inverse(scale);
        }
#endif
        ushort bits;
        vstore_half_rte(scale,0,(__private half *)&bits);
        float da=vload_half(0,(const __private half *)&bits);
        int dot=0;
        for(uint j=0;j<16;j++){
            int b=p[32*j+row%32];
            dot+=((b&15)-8)*convert_int_rte(x[32*t+2*j]*inv);
            dot+=((b>>4)-8)*convert_int_rte(x[32*t+2*j+1]*inv);
        }
        sum+=(d*da)*dot;
#else
        float a=0;
        for(uint j=0;j<16;j++){
            int b=p[32*j+row%32];
            a+=((b&15)-8)*x[32*t+2*j];
            a+=((b>>4)-8)*x[32*t+2*j+1];
        }
        sum+=d*a;
#endif
    }
    return sum;
}
inline float hx_dot(__global const uchar *w,uint k,uint row,__global const float *x) {
    return hx_dot_impl(w,k,row,x,0);
}
__kernel void hx_gate(__global const uchar *w,__global const uchar *wu,uint gate,uint up,uint k,
                      __global const float *x,__global float *a) {
    uint r=get_global_id(0);
    float g=hx_dot(w+gate,k,r,x);
    float u=hx_dot(wu+up,k,r,x);
    a[r]=(g/(1.0f+exp(-g)))*u;
}
__kernel void hx_down(__global const uchar *w,uint down,uint hidden,
                      __global const float *a,__global float *y) {
    uint r=get_global_id(0);
    y[r]=hx_dot(w+down,hidden,r,a);
}
#ifdef HX47_HVX_SILU
#if !defined(HX47_Q8) || (!defined(HX47_STAGES) && !defined(HX59))
#error HVX SiLU requires staged Q8 oracle
#endif
// hvx-sigmoid.h: hvx_vec_sigmoid_f32x4. FP32 approximates, but does
// not emulate, Hexagon's intermediate QF32 rounding. Keep dots unchanged.
inline float hx_sigmoid(float x) {
#pragma OPENCL FP_CONTRACT OFF
    if (!isfinite(x)) return x;
    float z=fmin(fmax(x,-85.0f),18.0f)*-1.4426950408889634f;
    float n=rint(z), f=z-n;
    float p=0.009666368f*f+0.055921976f;
    p=p*f+0.240223497f;
    p=p*f+0.693121016f;
    p=p*f+1.0f;
    float d=1.0f+ldexp(p,(int)n);
    float r=as_float(0x7eeeeBB3u-as_uint(d));
    for(int it=0;it<3;++it) r=r*(2.0f-r*d);
    return r;
}
#endif
// Both GPU ranks share one dispatch per projection stage.
__kernel void hx_gate2(__global const uchar *w,uint gate,uint up,uint k,uint hidden,
                       __global const float *x,__global float *a,uint base0,uint base1) {
    uint i=get_global_id(0), r=i%hidden, base=(i/hidden)?base1:base0;
    float g=hx_dot(w+base+gate,k,r,x);
    float u=hx_dot(w+base+up,k,r,x);
#ifdef HX47_HVX_GATE
    // Same pair, input, and weights for the division control.
    a[i+8*hidden]=g;
    a[i+10*hidden]=u;
    g=hx_dot_impl(w+base+gate,k,r,x,1);
    u=hx_dot_impl(w+base+up,k,r,x,1);
#endif
#ifdef HX47_HVX_SILU
    float sig=hx_sigmoid(g);
    // unary-ops.c probes SiLU separately. glu-ops.c multiplies gate by up first.
    float silu=g<=-85.0f ? 0.0f : g*sig;
    a[i]=g<=-85.0f ? 0.0f : (g*u)*sig;
#else
    float silu=g/(1.0f+exp(-g));
    a[i]=silu*u;
#endif
#ifdef HX47_STAGES
    a[i+2*hidden]=g;
    a[i+4*hidden]=u;
    a[i+6*hidden]=silu;
#endif
}
__kernel void hx_down2(__global const uchar *w,uint down,uint hidden,uint width,
                       __global const float *a,__global float *y,uint base0,uint base1) {
    uint i=get_global_id(0), rank=i/width;
    y[i]=hx_dot(w+(rank?base1:base0)+down,hidden,i%width,a+rank*hidden);
}
#ifdef HX59
// One quantization per 32 activations, shared by every output channel.
// Input rows and intermediate expert vectors are contiguous multiples of 32.
__kernel void hx59_quant(__global const float *x,__global char *q,
                         __global float *scales,uint gate) {
    uint t=get_global_id(0), off=32*t;
    float peak=0.0f;
    for(uint i=0;i<32;i++) peak=fmax(peak,fabs(x[off+i]));
    float d=peak*(1.0f/127.0f);
    if(d<0x1p-100f) d=0.0f;
    float inv=d==0.0f?0.0f:1.0f/d;
#ifdef HX47_HVX_GATE
    // HTP quantize_4x32_f32_to_i8_fp32 uses hvx_vec_inverse_f32_guard for
    // every activation block: Gate/Up input and SwiGLU input of Down alike.
    inv=hx_gate_inverse(d);
#endif
    ushort bits;
    vstore_half_rte(d,0,(__private half *)&bits);
    scales[t]=vload_half(0,(const __private half *)&bits);
    for(uint i=0;i<32;i++) q[off+i]=(char)convert_int_rte(x[off+i]*inv);
}
inline float hx59_dot(__global const uchar *w,uint k,uint row,
                      __global const char *q,__global const float *scales) {
    float sum=0.0f;
    for(uint t=0;t<k/32;t++){
        __global const uchar *p=w+576*((row/32)*(k/32)+t);
        float d=vload_half(row%32,(__global const half *)(p+512));
        int dot=0;
        for(uint j=0;j<16;j++){
            int b=p[32*j+row%32];
            dot+=((b&15)-8)*q[32*t+2*j]+((b>>4)-8)*q[32*t+2*j+1];
        }
        sum+=(d*scales[t])*dot;
    }
    return sum;
}
__kernel void hx59_pair(__global const uchar *w,__global const char *q,
                        __global const float *scales,__global float *dst,
                        uint k,uint height,uint offset,uint up,uint gate,
                        uint b0,uint b1,uint b2,uint b3) {
    uint i=get_global_id(0), lane=i/height, row=i%height;
    uint base=lane==0?b0:lane==1?b1:lane==2?b2:b3;
    uint start=(gate?lane/2:lane)*k;
    float g=hx59_dot(w+base+offset,k,row,q+start,scales+start/32);
    if(!gate){dst[i]=g;return;}
    float u=hx59_dot(w+base+up,k,row,q+start,scales+start/32);
#ifdef HX47_HVX_SILU
    dst[i]=g<=-85.0f?0.0f:(g*u)*hx_sigmoid(g);
#else
    dst[i]=(g/(1.0f+exp(-g)))*u;
#endif
}
#endif
)hx45"
