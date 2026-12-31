#include "hx45.hpp"
#ifdef HX47_ENABLED
#include "hx47.hpp"
#endif
#define CL_TARGET_OPENCL_VERSION 300
#include <CL/cl_ext.h>
#include <unistd.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <dlfcn.h>
#include <stdexcept>
#include <mutex>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <vector>
#include <algorithm>
#include <cstring>
#include <map>
namespace hx45 {
static thread_local char diagnostic[384]="idle";
const char *status(){return diagnostic;}
static const char* source =
#include "hx45_kernel.inc"
;
static void check(cl_int err){if(err)throw std::runtime_error("OpenCL "+std::to_string(err));}
static bool ext(const std::string& list,const char* s){
    return (" "+list+" ").find(std::string(" ")+s+" ")!=std::string::npos;
}
struct API {
    void *lib=nullptr;
#define HX_SYM(x) decltype(&::x) x=nullptr
    HX_SYM(clGetPlatformIDs);HX_SYM(clGetDeviceIDs);HX_SYM(clGetDeviceInfo);
    HX_SYM(clGetExtensionFunctionAddressForPlatform);
    HX_SYM(clCreateContext);HX_SYM(clCreateCommandQueueWithProperties);
    HX_SYM(clCreateProgramWithSource);HX_SYM(clBuildProgram);HX_SYM(clCreateKernel);
    HX_SYM(clCreateBufferWithProperties);HX_SYM(clCreateBuffer);
    HX_SYM(clEnqueueWriteBuffer);HX_SYM(clEnqueueReadBuffer);
    HX_SYM(clSetKernelArg);HX_SYM(clEnqueueNDRangeKernel);HX_SYM(clFinish);
    HX_SYM(clReleaseMemObject);HX_SYM(clReleaseKernel);HX_SYM(clReleaseProgram);
    HX_SYM(clReleaseContext);HX_SYM(clReleaseCommandQueue);
    HX_SYM(clGetEventProfilingInfo);HX_SYM(clWaitForEvents);HX_SYM(clReleaseEvent);HX_SYM(clGetProgramBuildInfo);
#undef HX_SYM
    clEnqueueAcquireExternalMemObjectsKHR_fn acquire=nullptr;
    clEnqueueReleaseExternalMemObjectsKHR_fn release=nullptr;
    cl_context ctx=nullptr;
    cl_command_queue q=nullptr;
    cl_program prog=nullptr;
    cl_kernel gate=nullptr,down=nullptr;
    cl_device_id dev=nullptr;
    ~API(){
        if(gate)clReleaseKernel(gate);
        if(down)clReleaseKernel(down);
        if(prog)clReleaseProgram(prog);
        if(q)clReleaseCommandQueue(q);
        if(ctx)clReleaseContext(ctx);
        if(lib)dlclose(lib);
    }
    std::string info(cl_device_info field){
        size_t n=0;check(clGetDeviceInfo(dev,field,0,nullptr,&n));
        std::vector<char> v(n+1);check(clGetDeviceInfo(dev,field,n,v.data(),nullptr));
        return v.data();
    }
    void init(bool profile=false){
        lib=dlopen("libOpenCL.so",RTLD_LOCAL|RTLD_NOW);
        if(!lib)throw std::runtime_error("driver");
#define S(x) x=reinterpret_cast<decltype(x)>(dlsym(lib,#x));if(!x)throw std::runtime_error(#x)
        S(clGetPlatformIDs);S(clGetDeviceIDs);S(clGetDeviceInfo);S(clGetExtensionFunctionAddressForPlatform);
        if(profile){S(clGetEventProfilingInfo);}
        S(clCreateContext);S(clCreateCommandQueueWithProperties);S(clCreateProgramWithSource);
        S(clBuildProgram);S(clCreateKernel);S(clCreateBufferWithProperties);S(clCreateBuffer);
        S(clEnqueueWriteBuffer);S(clEnqueueReadBuffer);S(clSetKernelArg);S(clEnqueueNDRangeKernel);
        S(clFinish);S(clReleaseMemObject);S(clReleaseKernel);S(clReleaseProgram);
        S(clReleaseContext);S(clReleaseCommandQueue);S(clWaitForEvents);S(clReleaseEvent);S(clGetProgramBuildInfo);
#undef S
        cl_platform_id platforms[8]{};cl_uint n=0;check(clGetPlatformIDs(8,platforms,&n));
        cl_platform_id platform=nullptr;
        for(unsigned i=0;i<n&&i<8;i++){
            if(clGetDeviceIDs(platforms[i],CL_DEVICE_TYPE_GPU,1,&dev,nullptr))continue;
            if(info(CL_DEVICE_NAME).find("Adreno")!=std::string::npos){platform=platforms[i];break;}
        }
        if(!platform)throw std::runtime_error("no Adreno");
        auto e=info(CL_DEVICE_EXTENSIONS);
        snprintf(diagnostic,sizeof(diagnostic),"khr=%d dma=%d ion=%d ext_host=%d",
            ext(e,"cl_khr_external_memory"),ext(e,"cl_khr_external_memory_dma_buf"),
            ext(e,"cl_qcom_ion_host_ptr"),ext(e,"cl_qcom_ext_host_ptr"));
        fprintf(stderr,"HX45 Adreno khr=%d dma=%d ion=%d ext_host=%d\n",
            ext(e,"cl_khr_external_memory"),ext(e,"cl_khr_external_memory_dma_buf"),
            ext(e,"cl_qcom_ion_host_ptr"),ext(e,"cl_qcom_ext_host_ptr"));
        if(!ext(e,"cl_khr_external_memory")||!ext(e,"cl_khr_external_memory_dma_buf"))
            throw std::runtime_error("no KHR DMA-BUF");
        cl_bool le=0;check(clGetDeviceInfo(dev,CL_DEVICE_ENDIAN_LITTLE,sizeof(le),&le,nullptr));
        if(!le)throw std::runtime_error("endianness");
        size_t size=0;check(clGetDeviceInfo(dev,CL_DEVICE_EXTERNAL_MEMORY_IMPORT_HANDLE_TYPES_KHR,0,nullptr,&size));
        if(!size||size%sizeof(cl_uint))throw std::runtime_error("handle list");
        std::vector<cl_uint> types(size/sizeof(cl_uint));
        check(clGetDeviceInfo(dev,CL_DEVICE_EXTERNAL_MEMORY_IMPORT_HANDLE_TYPES_KHR,size,types.data(),nullptr));
        if(std::find(types.begin(),types.end(),CL_EXTERNAL_MEMORY_HANDLE_DMA_BUF_KHR)==types.end())
            throw std::runtime_error("no import handle");
        acquire=reinterpret_cast<decltype(acquire)>(clGetExtensionFunctionAddressForPlatform(platform,"clEnqueueAcquireExternalMemObjectsKHR"));
        release=reinterpret_cast<decltype(release)>(clGetExtensionFunctionAddressForPlatform(platform,"clEnqueueReleaseExternalMemObjectsKHR"));
        if(!acquire||!release)throw std::runtime_error("missing acquire/release");
        cl_int rc=0;ctx=clCreateContext(nullptr,1,&dev,nullptr,nullptr,&rc);check(rc);
        const cl_queue_properties props[]={CL_QUEUE_PROPERTIES,CL_QUEUE_PROFILING_ENABLE,0};
        q=clCreateCommandQueueWithProperties(ctx,dev,profile?props:nullptr,&rc);check(rc);
        prog=clCreateProgramWithSource(ctx,1,&source,nullptr,&rc);check(rc);
        std::string options="-cl-std=CL1.2";
#ifdef HX47_ENABLED
        if(hx47::hx59()) options+=" -DHX59=1";
        if((profile || hx47::hx59()) && hx47::q8_oracle()) options+=" -DHX47_Q8=1";
        if((profile || hx47::hx59()) && hx47::hvx_gate_probe()) options+=" -DHX47_HVX_GATE=1";
        if((profile || hx47::hx59()) && hx47::hvx_silu_probe()) options+=" -DHX47_HVX_SILU=1";
        if(profile && hx47::stages()) options+=" -DHX47_STAGES=1";
#endif
        rc=clBuildProgram(prog,1,&dev,options.c_str(),nullptr,nullptr);
        if(rc){char log[4096]{};clGetProgramBuildInfo(prog,dev,CL_PROGRAM_BUILD_LOG,sizeof(log)-1,log,nullptr);
            fprintf(stderr,"HX45 build %s\n",log);check(rc);}
        gate=clCreateKernel(prog,"hx_gate",&rc);check(rc);
        down=clCreateKernel(prog,"hx_down",&rc);check(rc);
    }
};
}
namespace hx45 {
// Adreno 840 : clReleaseMemObject sur un cl_mem importe DMA-BUF corrompt le
// processus (SIGSEGV differe apres generation). Pour le shadow HX45 uniquement,
// on importe une fois par identite de buffer et on garde cl_mem + fd duplique
// (le fd empeche la reutilisation de l'inode/du backing) ; les buffers
// temporaires sont liberes a chaque appel. HX47 garde son propre cycle de vie.
struct ImportKey {
    dev_t dev; ino_t ino; off_t size; uint64_t bytes;
    bool operator<(const ImportKey& o) const {
        if(dev!=o.dev)return dev<o.dev;
        if(ino!=o.ino)return ino<o.ino;
        if(size!=o.size)return size<o.size;
        return bytes<o.bytes;
    }
};
struct CachedImport { cl_mem mem=nullptr; int keepfd=-1; };
static std::mutex g_import_mutex;
static std::map<ImportKey,CachedImport> g_imports;
struct Job {
    API &api;
    bool cache_imports=true;
    cl_mem objs[6]{};
    unsigned count=0;
    unsigned imported=0;
    bool held=false;
    bool release_failed=false;
    explicit Job(API& a,bool cache=true):api(a),cache_imports(cache){}
    // Ne jamais tuer le processus hote : un echec est remonte a execute() qui
    // met le shadow en quarantaine (comme les autres erreurs OpenCL).
    bool give_back() noexcept {
        if(!held)return !release_failed;
        cl_event ev=nullptr;
        bool ok=api.release(api.q,imported,objs,0,nullptr,&ev)==CL_SUCCESS;
        if(ok&&!ev)ok=false;
        if(ok)ok=api.clWaitForEvents(1,&ev)==CL_SUCCESS;
        if(ok)ok=api.clFinish(api.q)==CL_SUCCESS;
        if(ev)api.clReleaseEvent(ev);
        held=false;
        if(!ok){release_failed=true;fprintf(stderr,"HX45 release failed; shadow quarantined\n");}
        return ok;
    }
    ~Job(){
        give_back();
        if(cache_imports){
            while(count>imported)api.clReleaseMemObject(objs[--count]);
            return;
        }
        while(count)api.clReleaseMemObject(objs[--count]);
    }
    cl_mem add(Span s){
        struct stat st{};
        if(fstat(s.fd,&st))throw std::runtime_error("fstat import");
        if(st.st_ino==0)throw std::runtime_error("import inode 0");
        if(!cache_imports){
            int fd=fcntl(s.fd,F_DUPFD_CLOEXEC,3);
            if(fd<0)throw std::runtime_error("dup fd");
            const cl_mem_properties props[]={CL_EXTERNAL_MEMORY_HANDLE_DMA_BUF_KHR,cl_mem_properties(fd),0};
            cl_int rc=0;
            auto m=api.clCreateBufferWithProperties(api.ctx,props,CL_MEM_READ_ONLY,s.bytes,nullptr,&rc);
            close(fd);
            if(!m)throw std::runtime_error("import "+std::to_string(rc));
            objs[count++]=m;imported=count;return m;
        }
        const ImportKey key{st.st_dev,st.st_ino,st.st_size,s.bytes};
        std::lock_guard<std::mutex> lock(g_import_mutex);
        auto it=g_imports.find(key);
        if(it!=g_imports.end()){objs[count++]=it->second.mem;imported=count;return it->second.mem;}
        int fd=fcntl(s.fd,F_DUPFD_CLOEXEC,3);
        if(fd<0)throw std::runtime_error("dup fd");
        const cl_mem_properties props[]={CL_EXTERNAL_MEMORY_HANDLE_DMA_BUF_KHR,cl_mem_properties(fd),0};
        cl_int rc=0;
        auto m=api.clCreateBufferWithProperties(api.ctx,props,CL_MEM_READ_ONLY,s.bytes,nullptr,&rc);
        if(!m){close(fd);throw std::runtime_error("import "+std::to_string(rc));}
        // keepfd reste ouvert : il epingle le backing et empeche la reutilisation
        // de l'inode tant que l'entree de cache existe.
        g_imports.emplace(key,CachedImport{m,fd});
        objs[count++]=m;imported=count;return m;
    }
    cl_mem tmp(size_t bytes){
        cl_int rc=0;auto m=api.clCreateBuffer(api.ctx,CL_MEM_READ_WRITE,bytes,nullptr,&rc);
        check(rc);objs[count++]=m;return m;
    }
    template<class... A>void enqueue(cl_event *ev,cl_kernel k,size_t n,A... a){
        unsigned i=0;
        (check(api.clSetKernelArg(k,i++,sizeof(a),&a)),...);
        check(api.clEnqueueNDRangeKernel(api.q,k,1,nullptr,&n,nullptr,0,nullptr,ev));
    }
    template<class... A>void launch(cl_kernel k,size_t n,A... a){
        enqueue(nullptr,k,n,a...);
    }
    void run(Triple t,unsigned width,unsigned hidden,const float*x,float*y){
        if(!width||!hidden||width%32||hidden%32||uint64_t(width)*hidden!=1048576||
           !x||!y||!disjoint(t))throw std::runtime_error("geometry");
        struct stat st[3]{};
        for(int i=0;i<3;i++){
            auto &s=t.w[i];
            if(fstat(s.fd,&st[i]) || st[i].st_size<=0 || uint64_t(st[i].st_size)<s.bytes)
                throw std::runtime_error("fd extent");
            for(int j=0;j<i;j++)if(st[i].st_dev==st[j].st_dev&&st[i].st_ino==st[j].st_ino)
                s.fd=t.w[j].fd;
        }
        if(!disjoint(t))throw std::runtime_error("alias");
        const char* stg=getenv("HEXORA_HX45_STAGE");
        const int stage=stg?atoi(stg):5;
        if(stage==1){memset(y,0,width*4);return;}
        cl_mem w[3]{};
        for(int i=0;i<3;i++){
            for(int j=0;j<i;j++)if(t.w[j].fd==t.w[i].fd)w[i]=w[j];
            if(!w[i])w[i]=add(t.w[i]);
        }
        if(stage==2){memset(y,0,width*4);return;}
        auto in=tmp(width*4),act=tmp(hidden*4),out=tmp(width*4);
        check(api.clEnqueueWriteBuffer(api.q,in,CL_TRUE,0,width*4,x,0,nullptr,nullptr));
        if(stage==3){memset(y,0,width*4);return;}
        check(api.acquire(api.q,imported,objs,0,nullptr,nullptr));
        held=true;
        if(stage==4){give_back();if(release_failed)throw std::runtime_error("external release failed");memset(y,0,width*4);return;}
        launch(api.gate,hidden,w[0],w[1],cl_uint(t.w[0].offset),cl_uint(t.w[1].offset),width,in,act);
        launch(api.down,width,w[2],cl_uint(t.w[2].offset),hidden,act,out);
        give_back();
        if(release_failed)throw std::runtime_error("external release failed");
        if(stage==5)check(api.clEnqueueReadBuffer(api.q,out,CL_TRUE,0,width*4,y,0,nullptr,nullptr));
        else memset(y,0,width*4);
    }
};
bool execute(const Triple&t,unsigned width,unsigned hidden,const float*x,float*y){
    if(!shadow_enabled())return false;
    static std::mutex lock;
    static API a;
    static bool ready=false,disabled=false;
    std::lock_guard<std::mutex> serial(lock);
    if(disabled){snprintf(diagnostic,sizeof(diagnostic),"disabled until process restart");return false;}
    try{
        if(!ready){a.init();ready=true;}
        Job j(a);j.run(t,width,hidden,x,y);
        return true;
    }catch(const std::exception&e){
        size_t used=std::strlen(diagnostic);
        snprintf(diagnostic+used,sizeof(diagnostic)-used," disabled %s",e.what());
        disabled=true;fprintf(stderr,"HX45 disabled %s\n",e.what());return false;
    }
}
}

#ifdef HX47_ENABLED
#include "hx47-files.hpp"
#include <rpcmem.h>
#include "llama-moe-experts.h"
#include <linux/dma-buf.h>
#include <sys/ioctl.h>
#include <cmath>
namespace hx47 {
static void cpu_access(int fd,uint64_t phase){
    dma_buf_sync sync{};sync.flags=DMA_BUF_SYNC_RW|phase;
    int rc;do{rc=ioctl(fd,DMA_BUF_IOCTL_SYNC,&sync);}while(rc<0&&(errno==EINTR||errno==EAGAIN));
    require(rc==0,"DMA_BUF_IOCTL_SYNC");
}
struct Device{
    hx45::API api;
    void* lib=nullptr;
    unsigned char* ptr=nullptr;
    void(*drop)(void*)=nullptr;
    int fd=-1,previous_layer=-1;
    LayerFiles files;
    Cache resident;
    unsigned visits[40]{};
    std::mutex worker;
    unsigned width=0,hidden=0;
    std::unique_ptr<hx45::Job> job;
    cl_mem slab{},in{},act{},out{};
    cl_kernel gate2=nullptr,down2=nullptr,quant=nullptr,proj=nullptr;
    cl_mem codes{},scales{};
    std::vector<float> host_in,host_out;
    bool failed=false;
    ~Device(){
        job.reset();
        if(quant)api.clReleaseKernel(quant);
        if(proj)api.clReleaseKernel(proj);
        if(gate2)api.clReleaseKernel(gate2);
        if(down2)api.clReleaseKernel(down2);
        if(ptr)drop(ptr);
        if(lib)dlclose(lib);
    }
    void init(const Work&w){
        api.init(hx59()?hx59_profile():all_layers());
        lib=dlopen("libcdsprpc.so",RTLD_NOW|RTLD_LOCAL);require(lib,"rpcmem driver");
        using Alloc=decltype(&rpcmem_alloc2);
        auto alloc=reinterpret_cast<Alloc>(dlsym(lib,"rpcmem_alloc2"));
        auto tofd=reinterpret_cast<int(*)(void*)>(dlsym(lib,"rpcmem_to_fd"));
        drop=reinterpret_cast<decltype(drop)>(dlsym(lib,"rpcmem_free"));
        require(alloc&&tofd&&drop,"rpcmem exports");
        // Use SDK constants. Never attach this allocation to HTP.
        ptr=static_cast<unsigned char*>(alloc(RPCMEM_HEAP_ID_SYSTEM,RPCMEM_DEFAULT_FLAGS,N));require(ptr,"GPU slab allocation");
        fd=tofd(ptr);distinct(w,fd);
        struct stat st{};require(!fstat(fd,&st)&&st.st_size>=off_t(N),"DMA extent");
        width=unsigned(w.x.size());hidden=w.hidden;
        job.reset(new hx45::Job(api,false));
        slab=job->add({fd,N,0});
        if(hx59()){
            host_in.resize(2*width);host_out.resize(4*width);
            in=job->tmp(2*width*sizeof(float));act=job->tmp(4*hidden*sizeof(float));
            out=job->tmp(4*width*sizeof(float));
            const unsigned extent=std::max(2*width,4*hidden);
            codes=job->tmp(extent);scales=job->tmp(extent/32*sizeof(float));
            cl_int rc=0;
            quant=api.clCreateKernel(api.prog,"hx59_quant",&rc);hx45::check(rc);
            proj=api.clCreateKernel(api.prog,"hx59_pair",&rc);hx45::check(rc);
            return;
        }
        in=job->tmp(width*4);act=job->tmp(hidden*(stages()?stage_planes()*sizeof(float):8));out=job->tmp(width*8);
        cl_int rc=0;
        gate2=api.clCreateKernel(api.prog,"hx_gate2",&rc);hx45::check(rc);
        down2=api.clCreateKernel(api.prog,"hx_down2",&rc);hx45::check(rc);
    }
};
std::shared_ptr<Device> create(){return std::make_shared<Device>();}
// BatchFlight drains the previous task before planning. No other owner
// mutates this device. Revalidate under worker lock at actual dispatch.
bool plan_resident(Device&d,std::vector<Work>&batch){
    std::lock_guard<std::mutex> guard(d.worker);
    require(!d.failed && !batch.empty(),"resident device unavailable");
    require(batch.front().layer>=0 && batch.front().layer<40,"resident layer");
    // HX59 cold delay: seed on the second visit of each layer so the cached
    // experts come from the stable decode trajectory, not the first prefill.
    const bool allow=!hx59() || d.visits[batch.front().layer]>=2;
    return plan_rows(d.resident,batch,allow);
}
bool needs_seed(Device &d,int layer){
    std::lock_guard<std::mutex> guard(d.worker);
    require(layer>=0 && layer<40,"resident layer");
    for(const auto &e:d.resident.cells)if(e.layer==layer)return false;
    if(d.visits[layer]<2)++d.visits[layer];
    return d.visits[layer]>=2 && seed_pairs(layer)>0;
}

// A batch owns both lanes until the final event. The in-order queue reuses
// the quantized scratch only after Gate and Up have consumed the input.
std::vector<Result> run59(Device &d,const std::vector<Work> &batch){
    using hx45::check;
    std::lock_guard<std::mutex> guard(d.worker);
    require(hx59() && !d.failed && (batch.size()==1 || batch.size()==2),"HX59 state");
    std::vector<Result> out(batch.size());
    const auto &w=batch.front();
    d.failed=true;
    Cache next=d.resident;
    unsigned rows=0, mapping[2]{}, base[4]{};
    for(size_t i=0;i<batch.size();++i){
        const auto &v=batch[i];
        auto &r=out[i];
        r.route=v.route;
        if(!v.route.seed && !v.route.hit())continue;
        r.t0=us();
        v.validate();
        if(!d.job)d.init(v);
        require(d.width==v.x.size() && d.hidden==v.hidden && v.offset==w.offset,"HX59 geometry");
        d.files.bind(v);
        distinct(v,d.fd);
        if(v.route.seed){
            const unsigned pairs=seed_pairs(v.layer);
            require(i==0 && pairs && v.seed_tiles.size()==2*pairs*R,"HX59 seed geometry");
            cpu_access(d.fd,DMA_BUF_SYNC_START);
            try{
                for(unsigned j=0;j<pairs;++j){
                    Work seed;
                    seed.layer=v.layer;seed.epoch=v.epoch;seed.indexed=v.indexed;
                    seed.all_pos=v.all_pos;seed.all_crc=v.all_crc;
                    select_pair(seed,{int(2*j),int(2*j+1),true});
                    auto p=next.reserve(seed,true);
                    require(p.misses==2 && !p.evicted,"HX59 seed collision");
                    for(unsigned k=0;k<2;k++){
                        auto src=v.seed_tiles.data()+(2*j+k)*R;
                        if(seed.indexed)require(llama_moe_expert_crc32(0,src,R)==seed.crc[k],"HX59 seed CRC");
                        std::memcpy(d.ptr+p.slot[k]*R,src,R);
                        r.seed_bytes+=R;
                    }
                }
            }catch(...){cpu_access(d.fd,DMA_BUF_SYNC_END);throw;}
            cpu_access(d.fd,DMA_BUF_SYNC_END);
            r.submit=r.finish=us();
            continue;
        }
        auto p=next.reserve(v,true);
        require(!p.misses && !p.evicted,"HX59 stale pair");
        r.hits=2;r.cross=p.cross;
        mapping[rows]=unsigned(i);
        for(unsigned j=0;j<2;j++)base[2*rows+j]=p.slot[j]*R;
        std::copy(v.x.begin(),v.x.end(),d.host_in.begin()+rows*d.width);
        ++rows;
    }
    if(rows){
        auto &a=d.api;
        auto &job=*d.job;
        const bool prof=hx59_profile();
        struct Events {
            hx45::API &a;
            cl_event e[7]{};
            ~Events(){for(auto v:e)if(v)a.clReleaseEvent(v);}
            uint64_t duration(int i){
                cl_ulong s=0,t=0;
                hx45::check(a.clGetEventProfilingInfo(e[i],CL_PROFILING_COMMAND_START,sizeof(s),&s,nullptr));
                hx45::check(a.clGetEventProfilingInfo(e[i],CL_PROFILING_COMMAND_END,sizeof(t),&t,nullptr));
                require(t>=s,"HX59 event order");
                return t-s;
            }
        } events{a};
        auto ev=events.e;
        const auto start=us();
        try{
            check(a.clEnqueueWriteBuffer(a.q,d.in,CL_FALSE,0,rows*d.width*sizeof(float),d.host_in.data(),0,nullptr,ev));
            check(a.acquire(a.q,1,&d.slab,0,nullptr,nullptr));job.held=true;
            auto stage=[&](unsigned gate,cl_mem input,cl_mem output,unsigned k,unsigned height,unsigned offset,int idx){
                job.enqueue(ev+idx,d.quant,rows*(gate?1:2)*k/32,input,d.codes,d.scales,gate);
                job.enqueue(ev+idx+1,d.proj,2*rows*height,d.slab,d.codes,d.scales,output,
                            k,height,offset,w.offset[1],gate,base[0],base[1],base[2],base[3]);
            };
            stage(1,d.in,d.act,d.width,d.hidden,w.offset[0],1);
            stage(0,d.act,d.out,d.hidden,d.width,w.offset[2],3);
            check(a.release(a.q,1,&d.slab,0,nullptr,ev+5));job.held=false;
            check(a.clEnqueueReadBuffer(a.q,d.out,CL_FALSE,0,rows*2*d.width*sizeof(float),d.host_out.data(),0,nullptr,ev+6));
            // Single fence for the entire batch, including DMA-BUF release.
            check(a.clWaitForEvents(7,ev));
        }catch(...){
            job.give_back();
            a.clFinish(a.q); // error drain only, host storage belongs to the quarantined device
            throw;
        }
        const auto end=us();
        for(unsigned i=0;i<rows;i++){
            auto &r=out[mapping[i]];
            r.submit=start;r.finish=end;
            auto src=d.host_out.begin()+2*i*d.width;
            r.pair.assign(src,src+2*d.width);
            for(float x:r.pair)require(std::isfinite(x),"HX59 nonfinite output");
        }
        if(prof){
            auto &r=out[mapping[0]]; // one charge per dispatch, never per row
            r.quant_ns=events.duration(1)+events.duration(3);
            r.kernel_ns=r.quant_ns+events.duration(2)+events.duration(4);
            r.transfer_ns=events.duration(0)+events.duration(6);
        }
    }
    d.resident=next;
    d.failed=false;
    return out;
}
Result calculate(Device&d,const Work&w){
    using hx45::check;
    std::lock_guard<std::mutex> guard(d.worker);
    w.validate();
    require(!d.failed,"GPU device quarantined");
    // A failed read or kernel can partially overwrite the slab. Never reuse it.
    d.failed=true;
    Result r;r.t0=us();
    if(!d.job)d.init(w);
    const bool multi=persistent();
    const int file=d.files.bind(w);
    if(!multi && d.previous_layer!=w.layer)d.resident=Cache{};
    d.previous_layer=w.layer;
    require(d.width==w.x.size()&&d.hidden==w.hidden,"model changed");
    distinct(w,d.fd);
    auto &j=*d.job;auto &a=d.api;
    Cache next=d.resident; // commit metadata only after successful GPU return
    r.plan=next.reserve(w,multi);
    r.route=w.route;
    if(w.route.hit())require(!r.plan.misses,"GPU residence changed before dispatch");
    if(w.route.seed)require(!r.plan.evicted,"resident seed overflow");
    r.hits=2-r.plan.misses;
    r.cross=r.plan.cross;
    r.evictions=r.plan.evicted;
    const cl_uint base0=R*r.plan.slot[0], base1=R*r.plan.slot[1];
    if(r.plan.misses){
        cpu_access(d.fd,DMA_BUF_SYNC_START);
        try{
            for(unsigned i=0;i<2;i++)if(r.plan.load[i]){
                auto dst=d.ptr+R*r.plan.slot[i];
                read_record(file,w.pos[i],dst);
                if(w.indexed)require(llama_moe_expert_crc32(0,dst,R)==w.crc[i],"CRC");
                r.bytes+=R;
            }
            d.files.bind(w); // verify generation after the last pread
        }catch(...){cpu_access(d.fd,DMA_BUF_SYNC_END);throw;}
        cpu_access(d.fd,DMA_BUF_SYNC_END);

    }
    r.pair.resize(2*d.width);
    check(a.clEnqueueWriteBuffer(a.q,d.in,CL_TRUE,0,d.width*4,w.x.data(),0,nullptr,nullptr));
    struct Events {
        hx45::API &api;
        cl_event ev[2]{};
        ~Events(){for(auto e:ev)if(e)api.clReleaseEvent(e);}
        uint64_t elapsed(){
            uint64_t ns=0;
            for(auto e:ev){
                cl_ulong start=0,end=0;
                require(e!=nullptr,"missing OpenCL event");
                hx45::check(api.clGetEventProfilingInfo(e,CL_PROFILING_COMMAND_START,sizeof(start),&start,nullptr));
                hx45::check(api.clGetEventProfilingInfo(e,CL_PROFILING_COMMAND_END,sizeof(end),&end,nullptr));
                require(end>=start,"invalid GPU clock");
                ns+=end-start;
            }
            return ns;
        }
    } events{a};
    const bool profile=all_layers();
    r.submit=us();
    check(a.acquire(a.q,1,&d.slab,0,nullptr,nullptr));j.held=true;
    try{
        j.enqueue(profile?&events.ev[0]:nullptr,d.gate2,d.hidden*2,d.slab,w.offset[0],w.offset[1],d.width,d.hidden,d.in,d.act,base0,base1);
        j.enqueue(profile?&events.ev[1]:nullptr,d.down2,d.width*2,d.slab,w.offset[2],d.hidden,d.width,d.act,d.out,base0,base1);
    }catch(...){j.give_back();throw;}
    require(j.give_back(),"OpenCL external release");
    check(a.clEnqueueReadBuffer(a.q,d.out,CL_TRUE,0,d.width*8,r.pair.data(),0,nullptr,nullptr));
    r.finish=us();
    if(stages()){
        r.intermediate.resize(stage_planes()*d.hidden);
        check(a.clEnqueueReadBuffer(a.q,d.act,CL_TRUE,0,r.intermediate.size()*sizeof(float),
                                    r.intermediate.data(),0,nullptr,nullptr));
    }
    if(profile)r.kernel_ns=events.elapsed();
    for(float v:r.pair)require(std::isfinite(v),"nonfinite GPU");
    d.resident=next;
    d.failed=false;
    return r;
}
}
#endif
