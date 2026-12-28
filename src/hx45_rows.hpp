#pragma once
#include "ggml.h"
#include <cstring>
namespace hx45 {
inline bool rows_ok(const ggml_tensor*r,const ggml_tensor*x,const ggml_tensor*l,const ggml_tensor*p){
    auto n=r->ne[2];
    auto ids=[n](const ggml_tensor*t){
        return t->type==GGML_TYPE_I32 && t->ne[0]==8 && t->ne[1]==n &&
            t->ne[2]==1 && t->ne[3]==1 && t->nb[0]==4 && (n==1||t->nb[1]>=32);
    };
    return (n==1||n==2)&&r->type==GGML_TYPE_F32&&x->type==GGML_TYPE_F32&&
        r->ne[0]>0&&r->ne[0]<=32768&&x->ne[0]==r->ne[0]&&r->ne[1]==8&&
        x->ne[1]==1&&x->ne[2]==n&&x->ne[3]==1&&r->ne[3]==1&&
        ggml_is_contiguous(r)&&ggml_is_contiguous(x)&&ids(l)&&ids(p);
}
inline int32_t row_id(const ggml_tensor*t,int row,int rank){
    int32_t v;
    std::memcpy(&v,(const char*)t->data+row*t->nb[1]+rank*t->nb[0],4);
    return v;
}
inline const float* activation(const ggml_tensor*x,int row){
    return (const float*)((const char*)x->data+row*x->nb[2]);
}
inline const float* reference(const ggml_tensor*r,int row){
    return (const float*)((const char*)r->data+row*r->nb[2]+7*r->nb[1]);
}
}
