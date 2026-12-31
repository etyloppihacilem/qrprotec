// Rendu natif d'un .qr par label_api, pour le test « natif = WASM » (test/render_test.mjs) :
//   qrprotec-label-render <fichier.qr> [titre] [url publique] [code d'antenne]
// Ecrit sur la sortie : largeur, hauteur, puis les pixels en hexadecimal (une ligne). Les polices viennent de
// QRPROTEC_FONT_DIR (third_party/fonts), les images du dossier du modele.
#include "label_api.hpp"

#include "core/paths.hpp"

#include <cstdio>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <string>

int main(int argc, char **argv) {
  if (argc < 2) {
    std::fprintf(stderr, "usage : %s modele.qr [titre] [url publique] [code d'antenne]\n", argv[0]);
    return 2;
  }
  std::ifstream input(argv[1]);
  if (!input) {
    std::fprintf(stderr, "impossible d'ouvrir %s\n", argv[1]);
    return 2;
  }
  const std::string text((std::istreambuf_iterator< char >(input)), std::istreambuf_iterator< char >());
  qrprotec::set_templates_dir(std::filesystem::absolute(argv[1]).parent_path().string());
  qrprotec::label_api::configure(argc > 3 ? argv[3] : "", argc > 4 ? argv[4] : "");
  const qrprotec::label_api::Rendered rendered = qrprotec::label_api::render(text, "", argc > 2 ? argv[2] : "");
  if (!rendered.ok) {
    std::fprintf(stderr, "%s\n", rendered.error.c_str());
    return 1;
  }
  std::printf("%d %d\n", rendered.image.width, rendered.image.height);
  for (const unsigned char pixel : rendered.image.pixels)
    std::printf("%02x", pixel);
  std::printf("\n");
  return 0;
}
