# Add one file to whisper-server without patching the pinned whisper.cpp source.
set(OPENSKY_PARENT "${CMAKE_CURRENT_LIST_DIR}/parent.cpp")
cmake_language(DEFER DIRECTORY "${CMAKE_SOURCE_DIR}" CALL target_sources
  whisper-server PRIVATE "${OPENSKY_PARENT}")
