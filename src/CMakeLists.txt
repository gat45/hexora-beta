llama_add_compile_flags()

#
# libraries
#

# llama

file(GLOB LLAMA_MODELS_SOURCES "models/*.cpp")

add_library(llama
            ../include/llama.h
            llama.cpp
            llama-adapter.cpp
            llama-arch.cpp
            llama-batch.cpp
            llama-chat.cpp
            llama-context.cpp
            llama-cparams.cpp
            llama-grammar.cpp
            llama-graph.cpp
            llama-hparams.cpp
            llama-impl.cpp
            llama-io.cpp
            llama-kv-cache.cpp
            llama-kv-cache-iswa.cpp
            llama-kv-cache-dsa.cpp
            llama-kv-snapshot-store.cpp
            llama-kv-snapshot-store.h
            llama-memory.cpp
            llama-memory-hybrid.cpp
            llama-memory-hybrid-iswa.cpp
            llama-memory-hybrid-idx.cpp
            llama-memory-recurrent.cpp
            llama-mmap.cpp
            llama-moe-bindings.h
            llama-moe-compute.h
            llama-moe-env.cpp
            llama-moe-env.h
            llama-moe-expert-roles.inc
            llama-moe-experts.cpp
            llama-moe-experts.h
            llama-moe-layout.h
            llama-moe-model-spec.h
            llama-moe-plan.h
            llama-moe-route.h
            llama-moe-step.h
            llama-moe-chunk-pager.cpp
            llama-moe-chunk-pager.h
            llama-moe-slot.cpp
            llama-moe-slot.h
            llama-moe-slot-impl.h
            llama-moe-slot-io.cpp
            llama-moe-slot-arena.cpp
            llama-moe-slot-pool.cpp
            llama-moe-slot-pressure.cpp
            llama-moe-slot-prefill.cpp
            llama-model-loader.cpp
            llama-model-saver.cpp
            llama-model.cpp
            llama-quant.cpp
            llama-qwen4-kv-streamer.cpp
            llama-qwen4-kv-streamer.h
            llama-residual-proj.cpp
            llama-residual-proj.h
            llama-sampler.cpp
            llama-thread-affinity.h
            llama-vocab.cpp
            unicode-data.cpp
            unicode.cpp
            unicode.h
            ${LLAMA_MODELS_SOURCES}
            )

set_target_properties(llama PROPERTIES
    VERSION ${LLAMA_INSTALL_VERSION}
    SOVERSION 0
    MACHO_CURRENT_VERSION 0 # keep macOS linker from seeing oversized version number
)

target_include_directories(llama PRIVATE .)
target_include_directories(llama PRIVATE ../vendor)
target_include_directories(llama PUBLIC ../include)
target_compile_features   (llama PRIVATE cxx_std_17) # don't bump

target_link_libraries(llama PUBLIC ggml)

if (BUILD_SHARED_LIBS)
    set_target_properties(llama PROPERTIES POSITION_INDEPENDENT_CODE ON)
    target_compile_definitions(llama PRIVATE LLAMA_BUILD)
    target_compile_definitions(llama PUBLIC  LLAMA_SHARED)
endif()

option(HEXORA_HX45 "Experimental single-row Q4_0 DMA-BUF graph shadow" OFF)
if(HEXORA_HX45)
    find_path(HX45_HEADERS CL/cl_ext.h HINTS ${OpenCL_INCLUDE_DIR} REQUIRED)
    target_sources(llama PRIVATE hx45.cpp)
    target_include_directories(llama PRIVATE ${HX45_HEADERS})
    target_compile_definitions(llama PRIVATE HX45_ENABLED=1)
    target_link_libraries(llama PRIVATE ${CMAKE_DL_LIBS})
endif()

option(HEXORA_HX47 "Experimental layer-0 6+2 (after HX39 + HX45)" OFF)
if(HEXORA_HX47)
    if(NOT HEXORA_HX45)
        message(FATAL_ERROR "HX47 needs -DHEXORA_HX45=ON")
    endif()
    find_path(HX47_RPC_HEADERS rpcmem.h REQUIRED)
    target_include_directories(llama PRIVATE ${HX47_RPC_HEADERS})
    set(HX47_CACHE_SLOTS "32" CACHE STRING "Layer 0 GPU experts, 2 or 32")
    if(NOT HX47_CACHE_SLOTS MATCHES "^[0-9]+$" OR HX47_CACHE_SLOTS LESS 2 OR HX47_CACHE_SLOTS GREATER 320)
        message(FATAL_ERROR "HX47_CACHE_SLOTS must be an integer in [2, 320]")
    endif()
    target_compile_definitions(llama PRIVATE HX47_ENABLED=1 HX47_CACHE_SLOTS=${HX47_CACHE_SLOTS})
endif()
