#pragma once
#include "split.hpp"
#include <thread>
#include <mutex>
#include <condition_variable>
#include <chrono>
#include <exception>
namespace hx {
using ns=long long;
inline ns clock_ns(){return std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();}
struct Times {ns gate=0,up=0,act=0,down=0;};
struct Job {
 Expert weights;
 const float*x;
 float *g,*u,*y;
 Times t{};
 // All buffers preallocated. Never use an I/O scratch pointer.
 void run(){
  auto &w=weights;
  if(!x||!g||!u||!y||!w.gate.rows||!w.gate.cols||w.gate.rows!=w.up.rows||w.gate.cols!=w.up.cols||w.down.rows!=w.gate.cols||w.down.cols!=w.gate.rows)throw std::invalid_argument("shape");
  ns a=clock_ns();
  for(unsigned i=0;i<w.gate.rows;i++)g[i]=w.gate.dot(i,x);
  ns b=clock_ns();
  for(unsigned i=0;i<w.up.rows;i++)u[i]=w.up.dot(i,x);
  ns c=clock_ns();
  for(unsigned i=0;i<w.up.rows;i++)g[i]=(g[i]/(1.f+std::exp(-g[i])))*u[i];
  ns d=clock_ns();
  for(unsigned i=0;i<w.down.rows;i++)y[i]=w.down.dot(i,g);
  t={b-a,c-b,d-c,clock_ns()-d};
 }
};
class Worker {
 std::mutex m; std::condition_variable cv; bool stop=false,active=false;
 Job* jobs=nullptr;unsigned count=0;std::exception_ptr failure;
 std::thread thread;
 void loop(){
  std::unique_lock<std::mutex> l(m);
  for(;;){
   cv.wait(l,[&]{return stop||active;});
   if(stop)return;
   l.unlock();
   try{for(unsigned i=0;i<count;i++)jobs[i].run();}
   catch(...){failure=std::current_exception();}
   l.lock();active=false;cv.notify_all();
  }
 }
public:
 Worker():thread([this]{loop();}){}
 ~Worker(){
  std::unique_lock<std::mutex> l(m);
  cv.wait(l,[&]{return !active;});stop=true;cv.notify_all();l.unlock();thread.join();
 }
 // One orchestration thread. The caller pins all inputs and outputs until return.
 // other() must submit ONLY the complement and await its actual completion.
 template<class F> void measure(Job* j,unsigned n,F other,ns& wall,ns& other_ns,ns& tail){
  if(n>48||(!j&&n))throw std::invalid_argument("batch");
  ns a=clock_ns();
  if(n){std::lock_guard<std::mutex> l(m);jobs=j;count=n;failure=nullptr;active=true;cv.notify_all();}
  ns b=clock_ns();std::exception_ptr error;
  try{other();}catch(...){error=std::current_exception();}
  ns c=clock_ns();
  if(n){std::unique_lock<std::mutex> l(m);cv.wait(l,[&]{return !active;});if(failure)std::rethrow_exception(failure);}
  wall=clock_ns()-a;other_ns=c-b;tail=wall-(c-a);
  if(error)std::rethrow_exception(error);
 }
};
}
