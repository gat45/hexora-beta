R"hx45(
// Q4_0 HTP 32x32, little-endian. One work item per output row.
// The caller supplies three validated byte offsets relative to the record.
inline float hx_dot(__global const uchar *w, uint k, uint row,
                    __global const float *x) {
    float sum=0;
    for(uint t=0;t<k/32;t++){
        __global const uchar *p=w+576*((row/32)*(k/32)+t);
        float d=vload_half(row%32,(__global const half *)(p+512));
        float a=0;
        for(uint j=0;j<16;j++){
            int b=p[32*j+row%32];
            a+=((b&15)-8)*x[32*t+2*j];
            a+=((b>>4)-8)*x[32*t+2*j+1];
        }
        sum+=d*a;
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
    a[i]=(g/(1.0f+exp(-g)))*u;
}
__kernel void hx_down2(__global const uchar *w,uint down,uint hidden,uint width,
                       __global const float *a,__global float *y,uint base0,uint base1) {
    uint i=get_global_id(0), rank=i/width;
    y[i]=hx_dot(w+(rank?base1:base0)+down,hidden,i%width,a+rank*hidden);
}
)hx45"
