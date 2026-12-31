# Moteur de rendu des etiquettes seul (core/ + render/ du poste, sans ImGui ni reseau), pour le web « bureau » :
#
#   emcmake cmake -S app/wasm -B build-wasm && cmake --build build-wasm   -> label-render.js / .wasm / .data
#   cmake -S app/wasm -B build-native && cmake --build build-native       -> qrprotec-label-render (test natif = WASM)
#
# `make label-wasm` (Makefile a la racine) fait le premier et copie le module dans database/inventory/web/bureau/wasm/.
# Voir docs/technique/web-bureau-editeur.md.
cmake_minimum_required(VERSION 3.16)
project(QRProtecLabelRender LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

set(APP_DIR ${CMAKE_CURRENT_SOURCE_DIR}/..)

# Exactement les fichiers du poste qui lisent et rendent un modele (meme code, rien de copie)
set(LABEL_RENDER_SOURCES
    ${APP_DIR}/src/core/code128.cpp
    ${APP_DIR}/src/core/codes.cpp
    ${APP_DIR}/src/core/fonts.cpp
    ${APP_DIR}/src/core/glob_utils.cpp
    ${APP_DIR}/src/core/json.cpp
    ${APP_DIR}/src/core/paths.cpp
    ${APP_DIR}/src/core/placeholders.cpp
    ${APP_DIR}/src/core/system.cpp
    ${APP_DIR}/src/core/template.cpp
    ${APP_DIR}/src/core/template_io.cpp
    ${APP_DIR}/src/printer/logging.cpp
    ${APP_DIR}/src/render/image_loader.cpp
    ${APP_DIR}/src/render/label_types.cpp
    ${APP_DIR}/src/render/raster.cpp
    ${APP_DIR}/src/render/pixel_font.cpp
    ${APP_DIR}/third_party/qrcodegen/qrcodegen.cpp
    ${CMAKE_CURRENT_SOURCE_DIR}/label_api.cpp
    # apercu avant impression du bureau : etiquettes d'une demande, comme le poste les fait (request_api.hpp)
    ${APP_DIR}/src/app/label_jobs.cpp
    ${APP_DIR}/src/app/labels.cpp
    ${CMAKE_CURRENT_SOURCE_DIR}/request_api.cpp
)

if(EMSCRIPTEN)
    add_executable(label-render ${LABEL_RENDER_SOURCES} ${CMAKE_CURRENT_SOURCE_DIR}/bindings.cpp
        ${CMAKE_CURRENT_SOURCE_DIR}/request_bindings.cpp)
    # FreeType et libpng d'Emscripten (ports) : raster.cpp se compile tel quel
    set(PORTS -sUSE_FREETYPE=1 -sUSE_LIBPNG=1)
    target_compile_options(label-render PRIVATE ${PORTS} -O2)
    # Polices dans /fonts du systeme de fichiers du module (fonts.cpp cherche dans QRPROTEC_FONT_DIR)
    target_compile_definitions(label-render PRIVATE QRPROTEC_FONT_DIR="/fonts" QRPROTEC_TEMPLATES_DIR="/templates")
    target_link_options(label-render PRIVATE ${PORTS} -O2 -lembind
        -sMODULARIZE=1 -sEXPORT_NAME=QRProtecLabelRender -sENVIRONMENT=web,worker,node
        -sALLOW_MEMORY_GROWTH=1 -sEXPORTED_RUNTIME_METHODS=FS -sFORCE_FILESYSTEM=1
        "--preload-file=${APP_DIR}/third_party/fonts/DejaVuSans.ttf@/fonts/DejaVuSans.ttf"
        "--preload-file=${APP_DIR}/third_party/fonts/DejaVuSans-Bold.ttf@/fonts/DejaVuSans-Bold.ttf"
        "--preload-file=${APP_DIR}/third_party/fonts/DejaVuSansMono.ttf@/fonts/DejaVuSansMono.ttf")
    target_include_directories(label-render PRIVATE ${APP_DIR}/src ${APP_DIR}/third_party/qrcodegen
        ${APP_DIR}/third_party/stb)
else()
    find_package(PNG REQUIRED)
    find_package(Freetype REQUIRED)
    add_executable(qrprotec-label-render ${LABEL_RENDER_SOURCES} ${CMAKE_CURRENT_SOURCE_DIR}/native_render.cpp)
    target_include_directories(qrprotec-label-render PRIVATE ${APP_DIR}/src ${APP_DIR}/third_party/qrcodegen
        ${APP_DIR}/third_party/stb)
    target_compile_definitions(qrprotec-label-render PRIVATE
        QRPROTEC_FONT_DIR="${APP_DIR}/third_party/fonts" QRPROTEC_TEMPLATES_DIR="${APP_DIR}/templates")
    target_link_libraries(qrprotec-label-render PRIVATE PNG::PNG Freetype::Freetype)
endif()
