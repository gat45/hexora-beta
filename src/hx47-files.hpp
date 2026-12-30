#pragma once
#include "hx47.hpp"
#include <fcntl.h>

namespace hx47 {
// Device lifetime is the model boundary. Reject a changed file instead of
// letting the HTP and OpenCL paths silently use different generations.
class LayerFiles {
    struct File {
        std::string path;
        struct stat stamp{};
        int fd=-1;
        ~File(){if(fd>=0)close(fd);}
    };
    std::array<File,40> files;
    static bool same(const struct stat &a,const struct stat &b){
        return a.st_dev==b.st_dev && a.st_ino==b.st_ino && a.st_size==b.st_size &&
               a.st_mtim.tv_sec==b.st_mtim.tv_sec && a.st_mtim.tv_nsec==b.st_mtim.tv_nsec &&
               a.st_ctim.tv_sec==b.st_ctim.tv_sec && a.st_ctim.tv_nsec==b.st_ctim.tv_nsec;
    }
public:
    LayerFiles()=default;
    LayerFiles(const LayerFiles&)=delete;
    LayerFiles& operator=(const LayerFiles&)=delete;
    int bind(const Work &w){
        require(w.layer>=0 && size_t(w.layer)<files.size(),"GPU layer range");
        auto &f=files[w.layer];
        if(f.fd<0){
            f.path=w.path;
            f.fd=open(f.path.c_str(),O_RDONLY|O_CLOEXEC|O_NOFOLLOW);
            require(f.fd>=0 && !fstat(f.fd,&f.stamp) && S_ISREG(f.stamp.st_mode)
                    && f.stamp.st_size==off_t(R)*256,"GPU layer extent");
        }
        struct stat now{};
        require(w.path==f.path && !lstat(f.path.c_str(),&now) && same(now,f.stamp),
                "GPU layer file changed");
        return f.fd;
    }
};
}
