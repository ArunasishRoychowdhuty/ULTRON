cmake_minimum_required(VERSION 3.20)
project(ultron_win_agent LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

add_compile_definitions(UNICODE _UNICODE WIN32_LEAN_AND_MEAN NOMINMAX)

set(ULTRON_WIN_SOURCES
  src/win_manager.cpp
  src/input_engine.cpp
  src/uia_engine.cpp
  src/dxgi_capture.cpp
  src/os_perception.cpp
  src/hardware_engine.cpp
)

set(ULTRON_WIN_LIBS
  user32
  gdi32
  ole32
  oleaut32
  uuid
  dxgi
  d3d11
  psapi
  advapi32
  setupapi
  cfgmgr32
  mfplat
  mf
  mfreadwrite
  mfuuid
)

add_executable(ultron_win_agent src/main.cpp ${ULTRON_WIN_SOURCES})
target_link_libraries(ultron_win_agent PRIVATE ${ULTRON_WIN_LIBS})

add_executable(ultron_privileged_broker src/privileged_broker.cpp)
target_link_libraries(ultron_privileged_broker PRIVATE advapi32)

add_executable(ultron_gguf_streamer src/gguf_streamer.cpp)
target_include_directories(ultron_gguf_streamer PRIVATE src)

add_executable(ultron_win_test tests/native_test.cpp ${ULTRON_WIN_SOURCES})
target_link_libraries(ultron_win_test PRIVATE ${ULTRON_WIN_LIBS})
target_include_directories(ultron_win_test PRIVATE src)

if(MINGW)
  target_link_options(ultron_win_agent PRIVATE -static -static-libgcc -static-libstdc++)
  target_link_options(ultron_privileged_broker PRIVATE -static -static-libgcc -static-libstdc++)
  target_link_options(ultron_gguf_streamer PRIVATE -static -static-libgcc -static-libstdc++)
  target_link_options(ultron_win_test PRIVATE -static -static-libgcc -static-libstdc++)
endif()

enable_testing()
add_test(NAME ultron_win_native_tests COMMAND ultron_win_test)
