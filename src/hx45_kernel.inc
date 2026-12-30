R"hx45(
// Q4_0 HTP 32x32, little-endian. One work item per output row.
// The caller supplies three validated byte offsets relative to the record.
inline float hx_dot(__global const uchar *w, uint k, uint row,
                    __global const float *x) {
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
// Both GPU ranks share one dispatch per projection stage.
__kernel void hx_gate2(__global const uchar *w,uint gate,uint up,uint k,uint hidden,
                       __global const float *x,__global float *a,uint base0,uint base1) {
    uint i=get_global_id(0), r=i%hidden, base=(i/hidden)?base1:base0;
    float g=hx_dot(w+base+gate,k,r,x);
    float u=hx_dot(w+base+up,k,r,x);
    float silu=g/(1.0f+exp(-g));
    a[i]=silu*u;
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
)hx45"
